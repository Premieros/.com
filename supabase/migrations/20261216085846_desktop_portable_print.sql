-- Local Windows printing uses the active authorized branch. No device enrollment
-- or printer name is stored in the database. Existing mobile queues are unchanged.
CREATE TABLE premier_native_print.portable_jobs (
  branch_id uuid NOT NULL REFERENCES public.branches(id),
  job_key text NOT NULL CHECK (length(job_key) BETWEEN 1 AND 256),
  station text NOT NULL CHECK (station IN ('cashier','kitchen','bar')),
  owner_id uuid NOT NULL REFERENCES public.users(id),
  attempt_id uuid NOT NULL DEFAULT gen_random_uuid(),
  state text NOT NULL CHECK (state IN ('reserved','started','accepted','manual_started')),
  sale_id uuid REFERENCES public.sales(id),
  print_number integer,
  approval_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(branch_id,job_key,station)
);
CREATE UNIQUE INDEX portable_receipt_once ON premier_native_print.portable_jobs(sale_id,print_number) WHERE sale_id IS NOT NULL;
ALTER TABLE premier_native_print.portable_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON premier_native_print.portable_jobs FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.desktop_portable_print_context(p_branch_id uuid,p_station text,p_manage boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
BEGIN
  IF p_manage IS NULL OR p_station NOT IN ('cashier','kitchen','bar') OR p_station IS NULL
     OR NOT coalesce(premier_native_print.may_use_branch(p_branch_id),false)
     OR (p_manage AND NOT coalesce(public.can_permission('settings.manage'),false))
     OR (NOT p_manage AND NOT coalesce(premier_native_print.station_permission(p_station),false))
  THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('authorized',true,'branchId',p_branch_id);
END $f$;

CREATE FUNCTION public.desktop_portable_print_reserve(
  p_branch_id uuid,p_station text,p_key text,p_sale_id uuid DEFAULT NULL,
  p_print_number integer DEFAULT NULL,p_approval_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE v_job premier_native_print.portable_jobs%ROWTYPE; v_auth jsonb;
BEGIN
  PERFORM public.desktop_portable_print_context(p_branch_id,p_station,false);
  IF p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 256
    THEN RAISE EXCEPTION 'INVALID_PRINT_KEY' USING ERRCODE='22023'; END IF;
  IF p_sale_id IS NOT NULL THEN
    IF p_station<>'cashier' OR p_print_number IS NULL OR p_print_number<1 OR p_key IS DISTINCT FROM 'receipt:'||p_sale_id::text||':'||p_print_number::text
      THEN RAISE EXCEPTION 'INVALID_RECEIPT' USING ERRCODE='22023'; END IF;
    PERFORM 1 FROM public.sales s WHERE s.id=p_sale_id AND s.branch_id=p_branch_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
    v_auth:=public.authorize_sale_print(p_sale_id,p_approval_id);
    IF NOT coalesce((v_auth->>'success')::boolean,false)
       OR (v_auth->>'print_number')::integer IS DISTINCT FROM p_print_number
      THEN RAISE EXCEPTION 'RECEIPT_AUTHORIZATION_CHANGED' USING ERRCODE='42501'; END IF;
  END IF;
  INSERT INTO premier_native_print.portable_jobs(branch_id,job_key,station,owner_id,state,sale_id,print_number,approval_id)
  VALUES(p_branch_id,p_key,p_station,auth.uid(),'reserved',p_sale_id,p_print_number,p_approval_id)
  ON CONFLICT DO NOTHING RETURNING * INTO v_job;
  IF FOUND THEN RETURN jsonb_build_object('success',true,'state','reserved','attemptId',v_job.attempt_id); END IF;
  SELECT * INTO v_job FROM premier_native_print.portable_jobs
    WHERE branch_id=p_branch_id AND job_key=p_key AND station=p_station;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','PRINT_ALREADY_STARTED','state','unknown'); END IF;
  IF v_job.owner_id=auth.uid() AND v_job.state='reserved' AND v_job.sale_id IS NOT DISTINCT FROM p_sale_id
    THEN RETURN jsonb_build_object('success',true,'state','reserved','attemptId',v_job.attempt_id); END IF;
  RETURN jsonb_build_object('success',false,'state',v_job.state,'error','PRINT_ALREADY_STARTED');
END $f$;

CREATE FUNCTION public.desktop_portable_print_transition(p_branch_id uuid,p_station text,p_key text,p_attempt uuid,p_next text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE v_job premier_native_print.portable_jobs%ROWTYPE; v_result jsonb;
BEGIN
  PERFORM public.desktop_portable_print_context(p_branch_id,p_station,false);
  SELECT * INTO v_job FROM premier_native_print.portable_jobs
    WHERE branch_id=p_branch_id AND job_key=p_key AND station=p_station
      AND owner_id=auth.uid() AND attempt_id=p_attempt FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF NOT ((v_job.state='reserved' AND p_next IN ('started','manual_started'))
       OR (v_job.state='started' AND p_next IN ('accepted','reserved'))) THEN
    RAISE EXCEPTION 'PRINT_OUTCOME_UNKNOWN' USING ERRCODE='55000';
  END IF;
  -- A started -> reserved transition is only requested for a confirmed
  -- pre-submission rejection from the local renderer.
  IF p_next IN ('accepted','manual_started') AND v_job.sale_id IS NOT NULL THEN
    v_result:=public.record_sale_print(v_job.sale_id,v_job.approval_id);
    IF NOT coalesce((v_result->>'success')::boolean,false)
      THEN RAISE EXCEPTION 'PRINT_RECORD_FAILED' USING ERRCODE='55000'; END IF;
  END IF;
  UPDATE premier_native_print.portable_jobs SET state=p_next
    WHERE branch_id=p_branch_id AND job_key=p_key AND station=p_station;
  RETURN jsonb_build_object('success',true,'state',p_next);
END $f$;

-- The Windows caller uses the canonical send operation without enqueueing a
-- cloud print job. Phones and tablets continue to call the existing wrapper.
CREATE FUNCTION public.send_to_kitchen_portable(p_order_id uuid,p_branch_id uuid,p_sent_by uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.can_permission('pos.send_kitchen'),false)
    THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF NOT coalesce(premier_native_print.may_use_branch(p_branch_id),false)
     OR NOT EXISTS (SELECT FROM public.orders o WHERE o.id=p_order_id AND o.branch_id=p_branch_id)
    THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN public.send_to_kitchen(p_order_id,p_sent_by);
END $f$;

REVOKE ALL ON FUNCTION public.desktop_portable_print_context(uuid,text,boolean),
 public.desktop_portable_print_reserve(uuid,text,text,uuid,integer,uuid),
 public.desktop_portable_print_transition(uuid,text,text,uuid,text),
 public.send_to_kitchen_portable(uuid,uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.desktop_portable_print_context(uuid,text,boolean),
 public.desktop_portable_print_reserve(uuid,text,text,uuid,integer,uuid),
 public.desktop_portable_print_transition(uuid,text,text,uuid,text),
 public.send_to_kitchen_portable(uuid,uuid,uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
