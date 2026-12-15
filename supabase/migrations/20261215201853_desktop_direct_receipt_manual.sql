-- Direct F2 and manual fallback share the canonical (sale, print number) reservation.
-- A manual reservation has no F2 device; the configured cashier route is snapshotted
-- on the existing manual handoff and is never eligible for legacy or native claims.
ALTER TABLE premier_native_print.receipt_attempts
  ALTER COLUMN device_id DROP NOT NULL,
  ADD COLUMN manual_job_id uuid UNIQUE REFERENCES premier_native_print.manual_handoffs(job_id),
  ADD CONSTRAINT receipt_attempt_one_print_path CHECK ((device_id IS NULL) = (manual_job_id IS NOT NULL));

CREATE FUNCTION public.desktop_print_reserve_manual_receipt(
  p_branch_id uuid,p_sale_id uuid,p_print_number integer,p_approval_request_id uuid,p_template jsonb,p_text text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE
  v_attempt premier_native_print.receipt_attempts%ROWTYPE;
  v_route premier_native_print.routes%ROWTYPE;
  v_handoff premier_native_print.manual_handoffs%ROWTYPE;
  v_auth jsonb;
  v_job uuid;
  v_payload jsonb;
BEGIN
  IF NOT coalesce(premier_native_print.may_use_branch(p_branch_id),false)
     OR NOT coalesce(premier_native_print.station_permission('cashier'),false)
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF p_print_number IS NULL OR p_print_number<1
     OR pg_catalog.jsonb_typeof(p_template) IS DISTINCT FROM 'object'
     OR p_template->>'kind' IS DISTINCT FROM 'customer'
     OR pg_catalog.octet_length(p_template::text)>131072
     OR coalesce(pg_catalog.btrim(p_text),'')='' OR pg_catalog.octet_length(p_text)>65536
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_INVALID_RECEIPT_REQUEST' USING ERRCODE='22023'; END IF;
  PERFORM 1 FROM public.sales s WHERE s.id=p_sale_id AND s.branch_id=p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_INVALID_SALE_SCOPE' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_attempt FROM premier_native_print.receipt_attempts a
    WHERE a.sale_id=p_sale_id AND a.print_number=p_print_number;
  IF FOUND THEN
    IF v_attempt.manual_job_id IS NULL OR v_attempt.recorded_at IS NOT NULL
       OR v_attempt.staff_id IS DISTINCT FROM auth.uid()
       OR v_attempt.approval_request_id IS DISTINCT FROM p_approval_request_id
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
  END IF;
  v_auth:=public.authorize_sale_print(p_sale_id,p_approval_request_id);
  IF NOT coalesce((v_auth->>'success')::boolean,false)
     OR (v_auth->>'print_number')::integer IS DISTINCT FROM p_print_number
  THEN RAISE EXCEPTION 'DESKTOP_RECEIPT_AUTHORIZATION_CHANGED' USING ERRCODE='42501'; END IF;
  IF v_attempt.manual_job_id IS NOT NULL THEN
    SELECT * INTO v_handoff FROM premier_native_print.manual_handoffs h WHERE h.job_id=v_attempt.manual_job_id;
    IF NOT FOUND OR v_handoff.print_started_at IS NOT NULL
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
  ELSE
    IF EXISTS(SELECT FROM public.cloud_print_jobs j WHERE j.sale_id=p_sale_id
      AND j.kind='receipt' AND j.expected_print_number=p_print_number)
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
    SELECT * INTO v_route FROM premier_native_print.routes r
      WHERE r.branch_id=p_branch_id AND r.station='cashier' AND r.staff_id=auth.uid() FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CASHIER_PRINTER_NOT_CONFIGURED' USING ERRCODE='42501'; END IF;
    v_payload:=pg_catalog.jsonb_build_object('copies',1,'text',p_text,'paperWidthMm',v_route.paper_width_mm,
      'template',p_template || pg_catalog.jsonb_build_object('station','cashier','paperWidthMm',v_route.paper_width_mm));
    INSERT INTO public.cloud_print_jobs(branch_id,requested_by,kind,station_code,payload,sale_id,
      approval_request_id,expected_print_number,idempotency_key,status,last_error)
      VALUES(p_branch_id,auth.uid(),'receipt','cashier',v_payload,p_sale_id,p_approval_request_id,
        p_print_number,'direct-manual-receipt:'||p_sale_id::text||':'||p_print_number::text,'manual','MANUAL_HANDOFF')
      RETURNING id INTO v_job;
    INSERT INTO premier_native_print.manual_handoffs(job_id,branch_id,station,staff_id,device_id,
      printer_name,paper_width_mm,payload)
      VALUES(v_job,p_branch_id,'cashier',auth.uid(),v_route.device_id,v_route.printer_name,v_route.paper_width_mm,v_payload)
      RETURNING * INTO v_handoff;
    INSERT INTO premier_native_print.receipt_attempts(sale_id,print_number,branch_id,staff_id,device_id,
      approval_request_id,manual_job_id)
      VALUES(p_sale_id,p_print_number,p_branch_id,auth.uid(),NULL,p_approval_request_id,v_job);
  END IF;
  RETURN pg_catalog.jsonb_build_object('success',true,'ticketId',v_handoff.job_id,'printerName',v_handoff.printer_name,
    'paperWidthMm',v_handoff.paper_width_mm,'payload',v_handoff.payload);
END
$f$;
REVOKE ALL ON FUNCTION public.desktop_print_reserve_manual_receipt(uuid,uuid,integer,uuid,jsonb,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.desktop_print_reserve_manual_receipt(uuid,uuid,integer,uuid,jsonb,text) TO authenticated;

-- Retain the deployed functions and add narrow guards at their known boundaries.
DO $m$
DECLARE f text; a text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef('public.desktop_print_authorize_receipt(uuid,uuid,uuid,integer,uuid,boolean)'::regprocedure) INTO f;
  a:=' IF FOUND AND (';
  IF pg_catalog.array_length(pg_catalog.string_to_array(f,a),1) IS DISTINCT FROM 2
  THEN RAISE EXCEPTION 'DESKTOP_DIRECT_MANUAL_RESERVATION_ANCHOR_DRIFT'; END IF;
  EXECUTE pg_catalog.replace(f,a,$body$ IF FOUND AND v_attempt.manual_job_id IS NOT NULL
   AND v_attempt.branch_id=p_branch_id AND v_attempt.staff_id=auth.uid()
   AND v_attempt.approval_request_id IS NOT DISTINCT FROM p_approval_request_id
 THEN
   IF NOT p_record AND v_attempt.recorded_at IS NULL
   THEN RAISE EXCEPTION 'DESKTOP_MANUAL_RECEIPT_RESERVED' USING ERRCODE='55000'; END IF;
   RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000';
 END IF;
$body$||a);

  SELECT pg_catalog.pg_get_functiondef('public.enqueue_cloud_receipt_print(uuid,uuid,jsonb,text)'::regprocedure) INTO f;
  a := 'SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id;';
  IF pg_catalog.array_length(pg_catalog.string_to_array(f,a),1) IS DISTINCT FROM 2
  THEN RAISE EXCEPTION 'DESKTOP_RECEIPT_QUEUE_LOCK_ANCHOR_DRIFT'; END IF;
  f:=pg_catalog.replace(f,a,'SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;');
  a:='  v_key := COALESCE(';
  IF pg_catalog.array_length(pg_catalog.string_to_array(f,a),1) IS DISTINCT FROM 2
  THEN RAISE EXCEPTION 'DESKTOP_RECEIPT_QUEUE_RESERVATION_ANCHOR_DRIFT'; END IF;
  EXECUTE pg_catalog.replace(f,a,$body$  IF EXISTS(SELECT FROM premier_native_print.receipt_attempts r
    WHERE r.sale_id=p_sale_id AND r.print_number=(v_auth->>'print_number')::integer AND r.manual_job_id IS NOT NULL)
  THEN RETURN jsonb_build_object('success',false,'error','DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN'); END IF;

$body$||a);

  SELECT pg_catalog.pg_get_functiondef('public.desktop_print_manual_started(uuid,uuid)'::regprocedure) INTO f;
  a:='DECLARE v_handoff premier_native_print.manual_handoffs%ROWTYPE;';
  IF pg_catalog.array_length(pg_catalog.string_to_array(f,a),1) IS DISTINCT FROM 2
  THEN RAISE EXCEPTION 'DESKTOP_MANUAL_START_DECLARATION_DRIFT'; END IF;
  f:=pg_catalog.replace(f,a,a||' v_attempt premier_native_print.receipt_attempts%ROWTYPE; v_auth jsonb;');
  a:='  -- Lock the queue job before its handoff row, matching the resume transaction.';
  IF pg_catalog.array_length(pg_catalog.string_to_array(f,a),1) IS DISTINCT FROM 2
  THEN RAISE EXCEPTION 'DESKTOP_MANUAL_START_LOCK_ANCHOR_DRIFT'; END IF;
  f:=pg_catalog.replace(f,a,$body$  SELECT * INTO v_attempt FROM premier_native_print.receipt_attempts a
    WHERE a.manual_job_id=p_ticket_id AND a.branch_id=p_branch_id;
  IF FOUND THEN
    IF v_attempt.staff_id IS DISTINCT FROM auth.uid()
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
    PERFORM 1 FROM public.sales s WHERE s.id=v_attempt.sale_id AND s.branch_id=p_branch_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  END IF;
$body$||a);
  a:='  UPDATE premier_native_print.manual_handoffs SET print_started_at=now() WHERE job_id=p_ticket_id;';
  IF pg_catalog.array_length(pg_catalog.string_to_array(f,a),1) IS DISTINCT FROM 2
  THEN RAISE EXCEPTION 'DESKTOP_MANUAL_START_RECORD_ANCHOR_DRIFT'; END IF;
  EXECUTE pg_catalog.replace(f,a,$body$  IF v_attempt.manual_job_id IS NOT NULL THEN
    v_auth:=public.authorize_sale_print(v_attempt.sale_id,v_attempt.approval_request_id);
    IF NOT coalesce((v_auth->>'success')::boolean,false)
       OR (v_auth->>'print_number')::integer IS DISTINCT FROM v_attempt.print_number
    THEN RAISE EXCEPTION 'DESKTOP_RECEIPT_AUTHORIZATION_CHANGED' USING ERRCODE='42501'; END IF;
    v_auth:=public.record_sale_print(v_attempt.sale_id,v_attempt.approval_request_id);
    IF NOT coalesce((v_auth->>'success')::boolean,false)
    THEN RAISE EXCEPTION 'PRINT_SUBMITTED_RECORD_FAILED'; END IF;
    UPDATE premier_native_print.receipt_attempts SET recorded_at=now() WHERE manual_job_id=p_ticket_id;
  END IF;
$body$||a);
END
$m$;
NOTIFY pgrst, 'reload schema';
