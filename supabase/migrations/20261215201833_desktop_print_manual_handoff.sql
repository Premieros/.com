-- Move one unclaimed F2 kitchen ticket to an explicit browser print path.
-- The same advisory lock as desktop_print_claim makes handoff and F2 claim mutually exclusive.
ALTER TABLE premier_native_print.tickets
  DROP CONSTRAINT tickets_outcome_check;
ALTER TABLE premier_native_print.tickets
  ADD CONSTRAINT tickets_outcome_check CHECK (outcome IN ('accepted','failed','unknown','manual'));

ALTER TABLE public.cloud_print_jobs
  DROP CONSTRAINT cloud_print_jobs_status_check;
ALTER TABLE public.cloud_print_jobs
  ADD CONSTRAINT cloud_print_jobs_status_check
    CHECK (status IN ('pending','claimed','printing','submitted','printed','failed','manual'));

CREATE TABLE premier_native_print.manual_handoffs (
  job_id uuid PRIMARY KEY REFERENCES public.cloud_print_jobs(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL REFERENCES public.branches(id),
  station text NOT NULL CHECK (station IN ('kitchen','bar')),
  staff_id uuid NOT NULL REFERENCES public.users(id),
  device_id uuid NOT NULL,
  handed_off_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE premier_native_print.manual_handoffs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON premier_native_print.manual_handoffs FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.desktop_print_handoff_manual(p_branch_id uuid, p_ticket_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_device_id uuid;
  v_ticket premier_native_print.tickets%ROWTYPE;
  v_job public.cloud_print_jobs%ROWTYPE;
  v_route premier_native_print.routes%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL
    OR NOT COALESCE(premier_native_print.may_use_branch(p_branch_id),false)
    OR p_ticket_id IS NULL
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;

  -- The branch lock serializes device route changes. The advisory lock is shared
  -- with desktop_print_claim so exactly one path can win before either prints.
  PERFORM 1 FROM public.branches b WHERE b.id=p_branch_id FOR UPDATE;
  SELECT t.device_id INTO v_device_id
  FROM premier_native_print.tickets t
  WHERE t.job_id=p_ticket_id AND t.branch_id=p_branch_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('native-print:'||p_branch_id::text||':'||v_device_id::text,0));
  SELECT t.* INTO v_ticket
  FROM premier_native_print.tickets t
  WHERE t.job_id=p_ticket_id AND t.branch_id=p_branch_id
  FOR UPDATE;
  IF NOT FOUND OR (v_ticket.outcome IS NULL AND v_ticket.claim_id IS NOT NULL)
     OR (v_ticket.outcome IS NOT NULL AND v_ticket.outcome<>'failed')
     OR NOT premier_native_print.station_permission(v_ticket.station)
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;

  SELECT j.* INTO v_job
  FROM public.cloud_print_jobs j
  WHERE j.id=p_ticket_id AND j.branch_id=p_branch_id AND j.kind='kitchen'
  FOR UPDATE;
  IF NOT FOUND OR v_job.status NOT IN ('pending','failed') OR v_job.claimed_agent_id IS NOT NULL
     OR v_job.claimed_by_user IS NOT NULL OR v_job.claimed_at IS NOT NULL
     OR v_job.submitted_at IS NOT NULL OR v_job.printed_at IS NOT NULL
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
  IF jsonb_typeof(v_job.payload->'template') IS DISTINCT FROM 'object'
     OR v_job.payload->'template'->>'kind' IS DISTINCT FROM 'kitchen'
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;

  SELECT r.* INTO v_route FROM premier_native_print.routes r
  WHERE r.branch_id=p_branch_id AND r.station=v_ticket.station
    AND r.device_id=v_ticket.device_id AND r.staff_id=v_ticket.owner_staff_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;

  UPDATE premier_native_print.tickets
    SET outcome='manual',error='MANUAL_HANDOFF',ack_at=now()
    WHERE job_id=p_ticket_id;
  UPDATE public.cloud_print_jobs
    SET status='manual',last_error='MANUAL_HANDOFF',updated_at=now()
    WHERE id=p_ticket_id;
  INSERT INTO premier_native_print.manual_handoffs(job_id,branch_id,station,staff_id,device_id)
    VALUES(p_ticket_id,p_branch_id,v_ticket.station,auth.uid(),v_ticket.device_id);

  RETURN jsonb_build_object(
    'success',true,'ticketId',p_ticket_id,'station',v_ticket.station,
    'printerName',v_route.printer_name,'paperWidthMm',v_route.paper_width_mm,
    'payload',v_job.payload || jsonb_build_object(
      'paperWidthMm',v_route.paper_width_mm,'copies',1,
      'template',(v_job.payload->'template') || jsonb_build_object('station',v_ticket.station,'paperWidthMm',v_route.paper_width_mm)
    )
  );
END
$function$;

REVOKE ALL ON FUNCTION public.desktop_print_handoff_manual(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.desktop_print_handoff_manual(uuid,uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
