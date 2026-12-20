-- Draft only: durable native outbox may retry a lost acknowledgement.
CREATE OR REPLACE FUNCTION public.desktop_portable_print_transition(p_branch_id uuid,p_station text,p_key text,p_attempt uuid,p_next text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE v_job premier_native_print.portable_jobs%ROWTYPE; v_result jsonb;
BEGIN
  PERFORM public.desktop_portable_print_context(p_branch_id,p_station,false);
  SELECT * INTO v_job FROM premier_native_print.portable_jobs
    WHERE branch_id=p_branch_id AND job_key=p_key AND station=p_station
      AND owner_id=auth.uid() AND attempt_id=p_attempt FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  -- The original owner may replay only the exact accepted acknowledgement.
  -- Do not record a second sale print or reset the reservation.
  IF v_job.state='accepted' AND p_next='accepted' THEN
    RETURN jsonb_build_object('success',true,'state','accepted');
  END IF;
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

