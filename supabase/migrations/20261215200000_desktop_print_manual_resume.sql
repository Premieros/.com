-- Resume the same manual print transfer when its preview was closed before printing.
-- Include cashier queue receipts, and record the point at which a print dialog is launched.
ALTER TABLE premier_native_print.manual_handoffs
  DROP CONSTRAINT manual_handoffs_station_check;
ALTER TABLE premier_native_print.manual_handoffs
  ADD CONSTRAINT manual_handoffs_station_check CHECK (station IN ('cashier','kitchen','bar'));
ALTER TABLE premier_native_print.manual_handoffs
  ADD COLUMN printer_name text NOT NULL DEFAULT '',
  ADD COLUMN paper_width_mm smallint NOT NULL DEFAULT 80 CHECK (paper_width_mm IN (58,80)),
  ADD COLUMN payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload)='object'),
  ADD COLUMN print_started_at timestamptz;

CREATE OR REPLACE FUNCTION public.desktop_print_handoff_manual(p_branch_id uuid, p_ticket_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ticket premier_native_print.tickets%ROWTYPE;
  v_job public.cloud_print_jobs%ROWTYPE;
  v_route premier_native_print.routes%ROWTYPE;
  v_handoff premier_native_print.manual_handoffs%ROWTYPE;
  v_station text;
  v_device_id uuid;
  v_payload jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_ticket_id IS NULL
    OR NOT COALESCE(premier_native_print.may_use_branch(p_branch_id),false)
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;

  -- Read the immutable route key without locking the ticket, then take the
  -- same device advisory lock as F2 claim before any ticket row lock.
  SELECT j.* INTO v_job FROM public.cloud_print_jobs j
    WHERE j.id=p_ticket_id AND j.branch_id=p_branch_id;
  IF NOT FOUND OR v_job.kind NOT IN ('kitchen','receipt') THEN
    RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000';
  END IF;
  IF v_job.kind='kitchen' THEN
    SELECT t.station,t.device_id INTO v_station,v_device_id FROM premier_native_print.tickets t
      WHERE t.job_id=p_ticket_id AND t.branch_id=p_branch_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('native-print:'||p_branch_id::text||':'||v_device_id::text,0));
  END IF;

  PERFORM 1 FROM public.branches b WHERE b.id=p_branch_id FOR UPDATE;
  SELECT j.* INTO v_job FROM public.cloud_print_jobs j
    WHERE j.id=p_ticket_id AND j.branch_id=p_branch_id FOR UPDATE;
  IF NOT FOUND OR v_job.kind NOT IN ('kitchen','receipt') THEN
    RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000';
  END IF;

  -- An unstarted manual handoff can be reopened from its history row. Return the
  -- original route and document snapshot; never enqueue or create a second handoff.
  IF v_job.status='manual' THEN
    SELECT h.* INTO v_handoff FROM premier_native_print.manual_handoffs h
      WHERE h.job_id=p_ticket_id AND h.branch_id=p_branch_id FOR UPDATE;
    IF NOT FOUND OR v_handoff.print_started_at IS NOT NULL
       OR v_job.last_error='MANUAL_PRINT_STARTED'
       OR NOT premier_native_print.station_permission(v_handoff.station)
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
    RETURN jsonb_build_object('success',true,'ticketId',p_ticket_id,'station',v_handoff.station,
      'printerName',v_handoff.printer_name,'paperWidthMm',v_handoff.paper_width_mm,'payload',v_handoff.payload,
      'resumed',true);
  END IF;

  IF v_job.status NOT IN ('pending','failed') OR v_job.claimed_agent_id IS NOT NULL
     OR v_job.claimed_by_user IS NOT NULL OR v_job.claimed_at IS NOT NULL
     OR v_job.submitted_at IS NOT NULL OR v_job.printed_at IS NOT NULL
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;

  IF v_job.kind='kitchen' THEN
    SELECT t.* INTO v_ticket FROM premier_native_print.tickets t
      WHERE t.job_id=p_ticket_id AND t.branch_id=p_branch_id FOR UPDATE;
    IF NOT FOUND
      OR (v_ticket.outcome IS NULL AND v_ticket.claim_id IS NOT NULL)
      OR (v_ticket.outcome IS NOT NULL AND v_ticket.outcome<>'failed')
      OR (v_ticket.outcome='failed' AND coalesce(v_ticket.error,'') NOT IN
        ('PRINTER_NOT_FOUND','PRINTER_MISMATCH','PRINTER_NOT_CONFIGURED','INVALID_PRINTER_SETTINGS',
         'NO_CONTENT_TO_PRINT','NATIVE_STATION_TEST_FAILED'))
      OR NOT premier_native_print.station_permission(v_ticket.station)
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
    v_station:=v_ticket.station;
    v_device_id:=v_ticket.device_id;
    SELECT r.* INTO v_route FROM premier_native_print.routes r
      WHERE r.branch_id=p_branch_id AND r.station=v_ticket.station
        AND r.device_id=v_ticket.device_id AND r.staff_id=v_ticket.owner_staff_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;
    v_station:=v_ticket.station;
  ELSE
    IF v_job.station_code NOT IN ('cashier','receipt')
       OR NOT premier_native_print.station_permission('cashier')
       OR NOT (v_job.payload ? 'template' OR coalesce(v_job.payload->>'html',v_job.payload->>'text','')<>'')
       OR (v_job.status='failed' AND coalesce(v_job.last_error,'') NOT IN
         ('PRINTER_NOT_FOUND','PRINTER_MISMATCH','PRINTER_NOT_CONFIGURED','INVALID_PRINTER_SETTINGS','NO_CONTENT_TO_PRINT'))
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
    SELECT r.* INTO v_route FROM premier_native_print.routes r
      WHERE r.branch_id=p_branch_id AND r.station='cashier' AND r.staff_id=auth.uid()
      FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;
    v_station:='cashier';
    v_device_id:=v_route.device_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('native-print:'||p_branch_id::text||':'||v_device_id::text,0));
    -- Lock the job again after taking the station lock; a competing cloud worker
    -- that claimed it first changes status and causes this transaction to abort.
    SELECT j.* INTO v_job FROM public.cloud_print_jobs j
      WHERE j.id=p_ticket_id AND j.branch_id=p_branch_id FOR UPDATE;
    IF NOT FOUND OR v_job.status NOT IN ('pending','failed')
       OR v_job.claimed_agent_id IS NOT NULL OR v_job.claimed_by_user IS NOT NULL
       OR v_job.claimed_at IS NOT NULL OR v_job.submitted_at IS NOT NULL OR v_job.printed_at IS NOT NULL
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
  END IF;

  IF NOT premier_native_print.station_permission(v_station)
     OR coalesce(v_route.printer_name,'')='' OR v_route.paper_width_mm NOT IN (58,80)
     OR NOT (v_job.payload ? 'template' OR coalesce(v_job.payload->>'html',v_job.payload->>'text','')<>'')
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;

  v_payload:=v_job.payload || jsonb_build_object('paperWidthMm',v_route.paper_width_mm,'copies',1);
  IF jsonb_typeof(v_job.payload->'template')='object' THEN
    v_payload:=v_payload || jsonb_build_object('template',
      (v_job.payload->'template') || jsonb_build_object('station',v_station,'paperWidthMm',v_route.paper_width_mm));
  END IF;

  IF v_job.kind='kitchen' THEN
    UPDATE premier_native_print.tickets SET outcome='manual',error='MANUAL_HANDOFF',ack_at=now()
      WHERE job_id=p_ticket_id;
  END IF;
  UPDATE public.cloud_print_jobs SET status='manual',last_error='MANUAL_HANDOFF',updated_at=now()
    WHERE id=p_ticket_id;
  INSERT INTO premier_native_print.manual_handoffs(job_id,branch_id,station,staff_id,device_id,
    printer_name,paper_width_mm,payload)
    VALUES(p_ticket_id,p_branch_id,v_station,auth.uid(),v_device_id,
      v_route.printer_name,v_route.paper_width_mm,v_payload);

  RETURN jsonb_build_object('success',true,'ticketId',p_ticket_id,'station',v_station,
    'printerName',v_route.printer_name,'paperWidthMm',v_route.paper_width_mm,'payload',v_payload,'resumed',false);
END
$function$;

CREATE OR REPLACE FUNCTION public.desktop_print_manual_started(p_branch_id uuid,p_ticket_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE v_handoff premier_native_print.manual_handoffs%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR p_ticket_id IS NULL
    OR NOT COALESCE(premier_native_print.may_use_branch(p_branch_id),false)
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  -- Lock the queue job before its handoff row, matching the resume transaction.
  PERFORM 1 FROM public.cloud_print_jobs j
    WHERE j.id=p_ticket_id AND j.branch_id=p_branch_id AND j.status='manual' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;
  SELECT h.* INTO v_handoff FROM premier_native_print.manual_handoffs h
    WHERE h.job_id=p_ticket_id AND h.branch_id=p_branch_id FOR UPDATE;
  IF NOT FOUND OR NOT premier_native_print.station_permission(v_handoff.station)
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;
  IF v_handoff.print_started_at IS NOT NULL THEN
    RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000';
  END IF;
  UPDATE premier_native_print.manual_handoffs SET print_started_at=now() WHERE job_id=p_ticket_id;
  UPDATE public.cloud_print_jobs SET last_error='MANUAL_PRINT_STARTED',updated_at=now()
    WHERE id=p_ticket_id AND branch_id=p_branch_id AND status='manual';
  IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;
  RETURN jsonb_build_object('success',true);
END
$function$;

REVOKE ALL ON FUNCTION public.desktop_print_handoff_manual(uuid,uuid),
  public.desktop_print_manual_started(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.desktop_print_handoff_manual(uuid,uuid),
  public.desktop_print_manual_started(uuid,uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
