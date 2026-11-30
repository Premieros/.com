-- For fixed-time branches that opt in, manual day rollover also closes the current shift.
-- Preserve the live report window, cash normalization, authorization and legacy opt-out.
-- This migration changes code only; it never closes an existing historical shift on deploy.
CREATE OR REPLACE FUNCTION public.rollover_business_day(p_branch_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid:=auth.uid();
  v_state public.business_day_state%ROWTYPE;
  v_shift public.shifts%ROWTYPE;
  v_report jsonb;
  v_close_id uuid;
  v_next_date date;
  v_now timestamptz:=now();
  v_auto boolean:=false;
  v_cutoff timestamptz;
  v_expected numeric(14,2);
  v_shift_preserved boolean:=true;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success',false,'error','AUTH_REQUIRED');
  END IF;
  IF NOT public.is_pos_admin() AND NOT public.can_permission('shifts.day_close') THEN
    RETURN jsonb_build_object('success',false,'error','PERMISSION_DENIED','permission','shifts.day_close');
  END IF;
  IF NOT public.is_pos_admin() AND NOT public.user_may_access_branch(p_branch_id) THEN
    RETURN jsonb_build_object('success',false,'error','BRANCH_MISMATCH');
  END IF;

  -- Serialize against the scheduled day-close runner before taking the state lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('auto_business_day_close:'||p_branch_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('business_day_state:'||p_branch_id::text,0));
  PERFORM public._ensure_business_day_state(p_branch_id);

  SELECT * INTO v_state
  FROM public.business_day_state
  WHERE branch_id=p_branch_id
  FOR UPDATE;

  SELECT COALESCE(bs.business_day_mode='fixed_time' AND bs.auto_close_shift_at_day_end,false)
  INTO v_auto FROM public.branch_settings bs WHERE bs.branch_id=p_branch_id;
  IF COALESCE(v_auto,false) THEN
    PERFORM pg_advisory_xact_lock(hashtext(p_branch_id::text)::bigint);
  END IF;

  SELECT * INTO v_shift
  FROM public.shifts s
  WHERE s.branch_id=p_branch_id AND s.status='open'
  ORDER BY s.opened_at DESC,s.id DESC
  LIMIT 1 FOR UPDATE;

  IF v_shift.id IS NULL THEN
    RETURN jsonb_build_object('success',false,'error','NO_OPEN_SHIFT_FOR_ROLLOVER');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.daily_closes dc
    WHERE dc.branch_id=p_branch_id AND dc.business_date=v_state.business_date
  ) THEN
    RETURN jsonb_build_object('success',false,'error','CURRENT_BUSINESS_DAY_ALREADY_CLOSED');
  END IF;

  IF COALESCE(v_auto,false) THEN
    -- Before the scheduled cutoff an explicit authorized manual close is allowed.
    -- A due or historic cutoff belongs to the scheduled/reconciliation path;
    -- never substitute the current timestamp for a past cutoff.
    v_cutoff:=private.business_day_fixed_cutoff(p_branch_id,v_state.business_date);
    IF v_cutoff IS NULL OR v_cutoff < v_now-interval '24 hours' THEN
      RETURN jsonb_build_object('success',false,'error','HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW');
    END IF;
    IF v_cutoff<=v_now THEN
      RETURN jsonb_build_object('success',false,'error','SCHEDULED_DAY_CLOSE_DUE');
    END IF;
    IF NOT public.is_pos_admin() AND (NOT public.can_permission('shifts.close')
      OR (v_shift.cashier_id<>v_uid AND NOT public.can_permission('shifts.manage'))) THEN
      RETURN jsonb_build_object('success',false,'error','SHIFT_CLOSE_DENIED','permission','shifts.close');
    END IF;
    IF v_shift.opened_at<v_state.started_at OR v_shift.opened_at>v_now OR v_state.started_at IS NULL
      OR (SELECT count(*) FROM public.shifts WHERE branch_id=p_branch_id AND status='open')<>1 THEN
      RETURN jsonb_build_object('success',false,'error','SHIFT_DAY_BOUNDARY_REVIEW_REQUIRED');
    END IF;
  END IF;

  -- Normalize exactly once at sealing, not on each read of a closed date.
  -- Build while the shift is open so the live reporting window is retained.
  v_report:=private.normalize_day_close_cash(
    public._build_day_closing_report(p_branch_id,v_state.business_date),
    p_branch_id
  );

  IF COALESCE(v_auto,false) THEN
    IF NOT COALESCE((v_report->>'success')::boolean,false) OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(v_report->'shifts','[]'::jsonb)) s
      WHERE s->>'shift_id'=v_shift.id::text
    ) THEN RAISE EXCEPTION 'SHIFT_DAY_REPORT_MISSING'; END IF;
    v_expected:=public._compute_shift_expected_cash(v_shift.id);
    IF v_expected IS NULL THEN RAISE EXCEPTION 'SHIFT_EXPECTED_CASH_MISSING'; END IF;
    UPDATE public.shifts SET status='closed',closed_at=v_now,expected_amount=v_expected,
      actual_amount=NULL,difference=NULL,
      notes=concat_ws(E'\\n',NULLIF(notes,''),'AUTO_CLOSED_WITH_MANUAL_DAY_ROLLOVER')
    WHERE id=v_shift.id AND branch_id=p_branch_id AND status='open';
    IF NOT FOUND THEN RAISE EXCEPTION 'SHIFT_CONCURRENT_CLOSE'; END IF;
    -- Refresh the sealed shift row only; keep the original report time range and totals.
    v_report:=jsonb_set(v_report,'{shifts}',(
      SELECT jsonb_agg(CASE WHEN x.value->>'shift_id'=v_shift.id::text THEN
        x.value||jsonb_build_object('status','closed','closed_at',v_now,'expected_amount',v_expected,
          'actual_amount',NULL,'difference',NULL) ELSE x.value END ORDER BY x.ordinality)
      FROM jsonb_array_elements(v_report->'shifts') WITH ORDINALITY AS x(value,ordinality)
    ));
    v_shift_preserved:=false;
  END IF;

  INSERT INTO public.daily_closes(branch_id,business_date,closed_by,report_snapshot)
  VALUES(p_branch_id,v_state.business_date,v_uid,v_report)
  RETURNING id INTO v_close_id;

  v_next_date:=public._next_unclosed_business_date(p_branch_id,v_state.business_date+1);

  UPDATE public.business_day_state
  SET business_date=v_next_date,
      started_at=v_now,
      updated_at=v_now
  WHERE branch_id=p_branch_id;

  PERFORM public.log_audit_action(
    p_branch_id,
    'business_day_rollover',
    'daily_close',
    v_close_id,
    jsonb_build_object(
      'closed_business_date',v_state.business_date,
      'next_business_date',v_next_date,
      'shift_id',v_shift.id,
      'shift_preserved',v_shift_preserved,
      'boundary_at',v_now
    )
  );

  RETURN jsonb_build_object(
    'success',true,
    'rolled_over',true,
    'daily_close_id',v_close_id,
    'closed_business_date',v_state.business_date,
    'next_business_date',v_next_date,
    'shift_id',v_shift.id,
    'shift_preserved',v_shift_preserved,
    'boundary_at',v_now,
    'report',v_report
  );
END;
$function$
;
