-- F2 1.1.2: exact named, authenticated branch/staff/device station protocol.
-- No enrollment or opt-in is created by this migration.
CREATE SCHEMA IF NOT EXISTS premier_native_print;
REVOKE ALL ON SCHEMA premier_native_print FROM PUBLIC, anon, authenticated;

CREATE TABLE premier_native_print.routes (
  branch_id uuid NOT NULL REFERENCES public.branches(id),
  station text NOT NULL CHECK (station IN ('cashier','kitchen','bar')),
  device_id uuid NOT NULL,
  staff_id uuid NOT NULL REFERENCES public.users(id),
  printer_name text NOT NULL CHECK (length(btrim(printer_name)) > 0 AND length(printer_name) <= 500 AND printer_name !~ '[[:cntrl:]]'),
  paper_width_mm smallint NOT NULL CHECK (paper_width_mm IN (58,80)),
  kitchen_station_id uuid REFERENCES public.kitchen_stations(id),
  PRIMARY KEY (branch_id, station),
  UNIQUE (branch_id, kitchen_station_id),
  CHECK ((station='cashier') = (kitchen_station_id IS NULL))
);
CREATE INDEX native_desktop_routes_device ON premier_native_print.routes(branch_id,device_id,staff_id);

CREATE TABLE premier_native_print.tickets (
  job_id uuid PRIMARY KEY REFERENCES public.cloud_print_jobs(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL REFERENCES public.branches(id),
  device_id uuid NOT NULL,
  owner_staff_id uuid NOT NULL REFERENCES public.users(id),
  station text NOT NULL CHECK (station IN ('kitchen','bar')),
  claim_id uuid UNIQUE,
  body jsonb NOT NULL CHECK (jsonb_typeof(body)='object'),
  outcome text CHECK (outcome IN ('accepted','failed','unknown')),
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  ack_at timestamptz
);
CREATE INDEX native_desktop_tickets_pending ON premier_native_print.tickets(branch_id,device_id,owner_staff_id,created_at,job_id)
  WHERE outcome IS NULL;
ALTER TABLE premier_native_print.routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE premier_native_print.tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA premier_native_print FROM PUBLIC, anon, authenticated;

-- Purpose-specific authorization in addition to staff RLS. Enrollment is tied to
-- an actual staff account and exact branch; knowing another device UUID is not enough.
CREATE FUNCTION premier_native_print.may_use_branch(p_branch_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $f$
 SELECT auth.uid() IS NOT NULL AND public.user_may_access_branch(p_branch_id)
  AND EXISTS (SELECT FROM public.branches b WHERE b.id=p_branch_id AND b.is_active)
  AND EXISTS (SELECT FROM public.users u WHERE u.id=auth.uid() AND u.is_active)
  AND public.can_permission('pos.view');
$f$;

CREATE FUNCTION premier_native_print.station_permission(p_station text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $f$
 SELECT CASE WHEN p_station='cashier' THEN public.can_permission('pos.receipt.print')
             WHEN p_station IN ('kitchen','bar') THEN public.can_permission('pos.print_kitchen')
             ELSE false END;
$f$;

-- Only active users attached to this organization and explicitly in this
-- branch (home or branch grant) are eligible. JWT permission is still checked
-- as that exact staff user every time context/claim/ack is called.
CREATE FUNCTION premier_native_print.staff_can_bind(p_branch uuid,p_staff uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $f$
 SELECT EXISTS (SELECT 1 FROM public.users u JOIN public.branches home ON home.id=u.branch_id
   JOIN public.branches requested ON requested.id=p_branch
   WHERE u.id=p_staff AND u.is_active AND home.organization_id=requested.organization_id
     AND (u.branch_id=p_branch OR EXISTS (SELECT FROM public.user_branch_access a
       WHERE a.branch_id=p_branch AND a.user_id=u.id)));
$f$;
CREATE FUNCTION public.desktop_print_enrollable_staff(p_branch_id uuid)
RETURNS TABLE(id uuid,display_name text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
BEGIN
 IF NOT COALESCE(premier_native_print.may_use_branch(p_branch_id),false)
    OR NOT COALESCE(public.can_permission('settings.manage'),false)
 THEN RAISE EXCEPTION 'DESKTOP_PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT u.id,u.full_name::text FROM public.users u
 WHERE premier_native_print.staff_can_bind(p_branch_id,u.id)
 ORDER BY u.full_name,u.id;
END $f$;

-- Manager explicitly enrolls a named active staff operator and a physical device. Changing
-- ownership with outstanding tickets is intentionally denied; reconcile manually.
CREATE FUNCTION public.bind_desktop_print_station(
  p_branch_id uuid, p_device_id uuid, p_station text, p_printer_name text,
  p_paper_width_mm integer, p_kitchen_station_id uuid DEFAULT NULL, p_staff_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_old premier_native_print.routes%ROWTYPE; v_staff uuid:=coalesce(p_staff_id,auth.uid());
BEGIN
 IF NOT COALESCE(premier_native_print.may_use_branch(p_branch_id),false)
    OR NOT COALESCE(public.can_permission('settings.manage'),false)
    OR NOT COALESCE(premier_native_print.staff_can_bind(p_branch_id,v_staff),false)
 THEN RAISE EXCEPTION 'DESKTOP_PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
 IF p_device_id IS NULL OR p_station IS NULL OR p_station NOT IN ('cashier','kitchen','bar')
    OR p_printer_name IS NULL OR length(btrim(p_printer_name))=0 OR length(p_printer_name)>500 OR p_printer_name~'[[:cntrl:]]'
    OR p_paper_width_mm IS NULL OR p_paper_width_mm NOT IN (58,80)
    OR ((p_station='cashier') IS DISTINCT FROM (p_kitchen_station_id IS NULL))
 THEN RAISE EXCEPTION 'DESKTOP_PRINT_INVALID_ROUTE' USING ERRCODE='22023'; END IF;
 IF p_station <> 'cashier' AND NOT EXISTS (
    SELECT FROM public.kitchen_stations s WHERE s.id=p_kitchen_station_id AND s.branch_id=p_branch_id
      AND s.is_active AND lower(btrim(s.code))<>'cashier'
 ) THEN RAISE EXCEPTION 'DESKTOP_PRINT_INVALID_ROUTE' USING ERRCODE='22023'; END IF;
 -- Serialize all enrollment changes in one branch including first writer.
 PERFORM 1 FROM public.branches WHERE id=p_branch_id FOR UPDATE;
 SELECT * INTO v_old FROM premier_native_print.routes WHERE branch_id=p_branch_id AND station=p_station FOR UPDATE;
 IF v_old.device_id IS NOT NULL AND (
    v_old.device_id<>p_device_id OR v_old.staff_id<>v_staff
    OR v_old.kitchen_station_id IS DISTINCT FROM p_kitchen_station_id OR v_old.printer_name<>p_printer_name
    OR v_old.paper_width_mm<>p_paper_width_mm
 ) AND EXISTS (
    SELECT FROM premier_native_print.tickets t WHERE t.branch_id=p_branch_id
       AND t.station=p_station AND t.outcome IS NULL
 ) THEN RAISE EXCEPTION 'DESKTOP_PRINT_OUTSTANDING_JOBS' USING ERRCODE='55000'; END IF;
 INSERT INTO premier_native_print.routes(branch_id,station,device_id,staff_id,printer_name,paper_width_mm,kitchen_station_id)
 VALUES(p_branch_id,p_station,p_device_id,v_staff,p_printer_name,p_paper_width_mm,p_kitchen_station_id)
 ON CONFLICT(branch_id,station) DO UPDATE SET device_id=excluded.device_id,staff_id=excluded.staff_id,
   printer_name=excluded.printer_name,paper_width_mm=excluded.paper_width_mm,kitchen_station_id=excluded.kitchen_station_id;
 RETURN jsonb_build_object('success',true);
END $f$;

CREATE FUNCTION public.desktop_print_context(p_branch_id uuid,p_device_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_printers jsonb;
BEGIN
 IF NOT COALESCE(premier_native_print.may_use_branch(p_branch_id),false)
 THEN RAISE EXCEPTION 'DESKTOP_PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
 SELECT jsonb_object_agg(r.station,jsonb_build_object('printerName',r.printer_name,'paperWidthMm',r.paper_width_mm))
 INTO v_printers FROM premier_native_print.routes r WHERE r.branch_id=p_branch_id AND r.device_id=p_device_id
 AND r.staff_id=auth.uid() AND premier_native_print.station_permission(r.station);
 IF v_printers IS NULL THEN RAISE EXCEPTION 'DESKTOP_PRINT_DEVICE_NOT_ENROLLED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('authorized',true,'branchId',p_branch_id,'deviceId',p_device_id,'printers',v_printers);
END $f$;

-- Only the real same-transaction kitchen dispatcher can create native tickets.
-- Ordinary client-enqueued jobs never gain native trust from their supplied payload.
CREATE FUNCTION premier_native_print.bind_committed_ticket(p_job_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_job public.cloud_print_jobs%ROWTYPE; v_route premier_native_print.routes%ROWTYPE;
        v_items jsonb; v_template jsonb;
BEGIN
 SELECT * INTO v_job FROM public.cloud_print_jobs WHERE id=p_job_id AND kind='kitchen';
 IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_INVALID_COMMITTED_JOB'; END IF;
 SELECT r.* INTO v_route FROM premier_native_print.routes r JOIN public.kitchen_stations s ON s.id=r.kitchen_station_id
  WHERE r.branch_id=v_job.branch_id AND s.branch_id=v_job.branch_id AND s.is_active
    AND lower(btrim(s.code))=v_job.station_code AND r.station IN ('kitchen','bar') FOR SHARE OF r;
 IF NOT FOUND THEN RETURN; END IF;
 v_template := v_job.payload->'template';
 SELECT jsonb_agg(jsonb_build_object('name',i.value->>'name','quantity',(i.value->>'qty')::numeric,
   'station',v_route.station,'requiresPreparation',true,'note',
   nullif(concat_ws(' — ',nullif(i.value->>'notes',''),
     (SELECT string_agg(n.value,', ') FROM jsonb_array_elements_text(coalesce(i.value->'modifiers','[]'::jsonb)) n)),'')) ORDER BY i.ordinality)
 INTO v_items FROM jsonb_array_elements(v_template->'items') WITH ORDINALITY i(value,ordinality);
 IF v_items IS NULL OR jsonb_array_length(v_items)>500 THEN RAISE EXCEPTION 'DESKTOP_PRINT_PREP_ITEM_LIMIT'; END IF;
 INSERT INTO premier_native_print.tickets(job_id,branch_id,device_id,owner_staff_id,station,body)
 VALUES(v_job.id,v_job.branch_id,v_route.device_id,v_route.staff_id,v_route.station,
   jsonb_build_object('source','pos','approved',true,'orderNumber',v_template->'meta'->0->>'value','items',v_items))
 ON CONFLICT (job_id) DO NOTHING;
END $f$;

CREATE FUNCTION public.desktop_print_claim(p_branch_id uuid,p_device_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_ticket premier_native_print.tickets%ROWTYPE;
BEGIN
 PERFORM public.desktop_print_context(p_branch_id,p_device_id);
 -- One simultaneous worker per enrolled device; reconnect returns the same claim.
 PERFORM pg_advisory_xact_lock(hashtextextended('native-print:'||p_branch_id::text||':'||p_device_id::text,0));
 SELECT t.* INTO v_ticket FROM premier_native_print.tickets t
 JOIN premier_native_print.routes r ON r.branch_id=t.branch_id AND r.station=t.station
 WHERE t.branch_id=p_branch_id AND t.device_id=p_device_id AND t.owner_staff_id=auth.uid()
   AND r.device_id=p_device_id AND r.staff_id=auth.uid()
   AND t.outcome IS NULL AND premier_native_print.station_permission(t.station)
 ORDER BY (t.claim_id IS NOT NULL) DESC,t.created_at,t.job_id LIMIT 1 FOR UPDATE OF t;
 IF NOT FOUND THEN RETURN jsonb_build_object('job',null); END IF;
 IF v_ticket.claim_id IS NULL THEN
   UPDATE premier_native_print.tickets SET claim_id=gen_random_uuid() WHERE job_id=v_ticket.job_id RETURNING * INTO v_ticket;
 END IF;
 RETURN jsonb_build_object('job',v_ticket.body || jsonb_build_object(
   'branchId',v_ticket.branch_id,'deviceId',v_ticket.device_id,'ticketId',v_ticket.job_id,
   'claimId',v_ticket.claim_id,'station',v_ticket.station));
END $f$;

CREATE FUNCTION public.desktop_print_ack(p_branch_id uuid,p_device_id uuid,p_ticket_id uuid,
  p_claim_id uuid,p_state text,p_error text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_ticket premier_native_print.tickets%ROWTYPE; v_error text;
BEGIN
 PERFORM public.desktop_print_context(p_branch_id,p_device_id);
 IF p_state IS NULL OR p_state NOT IN ('accepted','failed','unknown') OR p_claim_id IS NULL
 THEN RAISE EXCEPTION 'DESKTOP_PRINT_INVALID_ACK' USING ERRCODE='22023'; END IF;
 SELECT * INTO v_ticket FROM premier_native_print.tickets t
 WHERE t.job_id=p_ticket_id AND t.branch_id=p_branch_id AND t.device_id=p_device_id
   AND t.owner_staff_id=auth.uid() AND t.claim_id=p_claim_id
   AND premier_native_print.station_permission(t.station) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_CLAIM_MISMATCH' USING ERRCODE='42501'; END IF;
 IF v_ticket.outcome IS NOT NULL THEN
   IF v_ticket.outcome=p_state THEN RETURN '{}'::jsonb; END IF;
   RAISE EXCEPTION 'DESKTOP_PRINT_OUTCOME_CONFLICT' USING ERRCODE='55000';
 END IF;
 v_error := CASE WHEN p_state='unknown' THEN 'PRINT_OUTCOME_UNKNOWN'
   WHEN p_state='failed' THEN left(coalesce(nullif(btrim(p_error),''),'PRINT_FAILED'),500) ELSE NULL END;
 UPDATE premier_native_print.tickets SET outcome=p_state,error=v_error,ack_at=now() WHERE job_id=p_ticket_id;
 UPDATE public.cloud_print_jobs SET status=CASE WHEN p_state='accepted' THEN 'submitted' ELSE 'failed' END,
  attempts=CASE WHEN p_state='accepted' THEN attempts ELSE greatest(attempts,5) END,
  submitted_at=CASE WHEN p_state='accepted' THEN now() ELSE NULL END,last_error=v_error,updated_at=now()
 WHERE id=p_ticket_id;
 RETURN '{}'::jsonb;
END $f$;

-- Paid direct receipts are separately scoped and pinned before sending to F2.
-- Accepted physical submission is recorded at most once, even if the pane or
-- network dropped the response. Do not move a reserved receipt to a new device.
CREATE TABLE premier_native_print.receipt_attempts (
  sale_id uuid NOT NULL REFERENCES public.sales(id),
  print_number integer NOT NULL CHECK (print_number>0),
  branch_id uuid NOT NULL REFERENCES public.branches(id),
  staff_id uuid NOT NULL REFERENCES public.users(id),
  device_id uuid NOT NULL,
  approval_request_id uuid,
  recorded_at timestamptz,
  PRIMARY KEY(sale_id,print_number)
);
ALTER TABLE premier_native_print.receipt_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON premier_native_print.receipt_attempts FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.desktop_print_authorize_receipt(p_branch_id uuid,p_device_id uuid,p_sale_id uuid,
  p_print_number integer,p_approval_request_id uuid,p_record boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
DECLARE v_context jsonb; v_auth jsonb; v_attempt premier_native_print.receipt_attempts%ROWTYPE;
BEGIN
 v_context:=public.desktop_print_context(p_branch_id,p_device_id);
 IF NOT (v_context->'printers' ? 'cashier') THEN
   RAISE EXCEPTION 'CASHIER_PRINTER_NOT_CONFIGURED' USING ERRCODE='42501';
 END IF;
 PERFORM 1 FROM public.sales s WHERE s.id=p_sale_id AND s.branch_id=p_branch_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_INVALID_SALE_SCOPE' USING ERRCODE='42501'; END IF;
 IF p_print_number IS NULL OR p_print_number<1 OR p_record IS NULL THEN
   RAISE EXCEPTION 'DESKTOP_PRINT_INVALID_RECEIPT_REQUEST' USING ERRCODE='22023'; END IF;
 SELECT * INTO v_attempt FROM premier_native_print.receipt_attempts a WHERE a.sale_id=p_sale_id AND a.print_number=p_print_number;
 IF FOUND AND (
   v_attempt.staff_id IS DISTINCT FROM auth.uid() OR v_attempt.device_id IS DISTINCT FROM p_device_id
   OR v_attempt.branch_id IS DISTINCT FROM p_branch_id OR v_attempt.approval_request_id IS DISTINCT FROM p_approval_request_id
 ) THEN RAISE EXCEPTION 'DESKTOP_RECEIPT_OWNER_MISMATCH' USING ERRCODE='42501'; END IF;
 IF v_attempt.recorded_at IS NOT NULL THEN RETURN jsonb_build_object('success',true,'recorded',true); END IF;
 IF p_record AND v_attempt.sale_id IS NULL THEN RAISE EXCEPTION 'DESKTOP_RECEIPT_RESERVATION_REQUIRED' USING ERRCODE='42501'; END IF;
 v_auth:=public.authorize_sale_print(p_sale_id,p_approval_request_id);
 IF NOT coalesce((v_auth->>'success')::boolean,false) OR (v_auth->>'print_number')::integer IS DISTINCT FROM p_print_number THEN
   RAISE EXCEPTION 'DESKTOP_RECEIPT_AUTHORIZATION_CHANGED' USING ERRCODE='42501';
 END IF;
 IF p_record THEN
   v_auth:=public.record_sale_print(p_sale_id,p_approval_request_id);
   IF NOT coalesce((v_auth->>'success')::boolean,false) THEN RAISE EXCEPTION 'PRINT_SUBMITTED_RECORD_FAILED'; END IF;
   UPDATE premier_native_print.receipt_attempts SET recorded_at=now() WHERE sale_id=p_sale_id AND print_number=p_print_number;
   RETURN jsonb_build_object('success',true,'recorded',true);
 END IF;
 INSERT INTO premier_native_print.receipt_attempts(sale_id,print_number,branch_id,staff_id,device_id,approval_request_id)
 VALUES(p_sale_id,p_print_number,p_branch_id,auth.uid(),p_device_id,p_approval_request_id)
 ON CONFLICT (sale_id,print_number) DO NOTHING;
 RETURN jsonb_build_object('success',true,'recorded',false);
END $f$;
REVOKE ALL ON FUNCTION public.desktop_print_authorize_receipt(uuid,uuid,uuid,integer,uuid,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.desktop_print_authorize_receipt(uuid,uuid,uuid,integer,uuid,boolean) TO authenticated;

-- Patch pinned canonical boundaries rather than expose direct table writes or
-- duplicate the existing authorized send / inventory / cloud consumer contracts.
DO $m$
DECLARE v_send text; v_claim text; v_target text;
BEGIN
 SELECT pg_get_functiondef('public.send_to_kitchen_with_branch_print(uuid,uuid,boolean)'::regprocedure) INTO v_send;
 v_target := '    v_stations := v_stations || jsonb_build_array(jsonb_build_object(';
 IF array_length(string_to_array(v_send,v_target),1)<>2 THEN RAISE EXCEPTION 'DESKTOP_PRINT_SEND_ANCHOR_DRIFT'; END IF;
 EXECUTE replace(v_send,v_target,
   '    PERFORM premier_native_print.bind_committed_ticket((v_reply->>''job_id'')::uuid);'||chr(10)||v_target);
 SELECT pg_get_functiondef('public.claim_cloud_print_jobs(uuid,uuid,integer)'::regprocedure) INTO v_claim;
 v_target := '      AND status IN (''pending'', ''failed'')';
 IF array_length(string_to_array(v_claim,v_target),1)<>2 THEN RAISE EXCEPTION 'DESKTOP_PRINT_CLAIM_ANCHOR_DRIFT'; END IF;
 EXECUTE replace(v_claim,v_target,
   v_target ||chr(10)||'      AND NOT EXISTS (SELECT FROM premier_native_print.tickets d WHERE d.job_id=cloud_print_jobs.id)');
END $m$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA premier_native_print FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bind_desktop_print_station(uuid,uuid,text,text,integer,uuid,uuid), public.desktop_print_enrollable_staff(uuid),
 public.desktop_print_context(uuid,uuid), public.desktop_print_claim(uuid,uuid),
 public.desktop_print_ack(uuid,uuid,uuid,uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bind_desktop_print_station(uuid,uuid,text,text,integer,uuid,uuid), public.desktop_print_enrollable_staff(uuid),
 public.desktop_print_context(uuid,uuid), public.desktop_print_claim(uuid,uuid),
 public.desktop_print_ack(uuid,uuid,uuid,uuid,text,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
