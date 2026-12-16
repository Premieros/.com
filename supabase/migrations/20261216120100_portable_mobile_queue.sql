-- Mobile and tablet sends retain the cloud queue. The open Windows session
-- claims only kitchen jobs for its active branch and never recycles an
-- uncertain submission. Existing native claims remain protected.
-- Do not consume the pre-existing queue when a portable client first opens.
-- This boundary is recorded once at installation, not reset by device restarts.
CREATE TABLE premier_native_print.portable_mobile_cutover (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  eligible_from timestamptz NOT NULL
);
ALTER TABLE premier_native_print.portable_mobile_cutover ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON premier_native_print.portable_mobile_cutover FROM PUBLIC,anon,authenticated;
INSERT INTO premier_native_print.portable_mobile_cutover(eligible_from) VALUES(clock_timestamp());

CREATE TABLE premier_native_print.portable_mobile_claims (
  job_id uuid PRIMARY KEY REFERENCES public.cloud_print_jobs(id),
  branch_id uuid NOT NULL REFERENCES public.branches(id),
  staff_id uuid NOT NULL REFERENCES public.users(id),
  station text NOT NULL CHECK (station IN ('kitchen','bar')),
  claim_id uuid NOT NULL UNIQUE,
  outcome text CHECK (outcome IN ('accepted','unknown','failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE premier_native_print.portable_mobile_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON premier_native_print.portable_mobile_claims FROM PUBLIC,anon,authenticated;
ALTER TABLE premier_native_print.tickets DROP CONSTRAINT tickets_outcome_check;
ALTER TABLE premier_native_print.tickets ADD CONSTRAINT tickets_outcome_check
  CHECK (outcome IN ('accepted','failed','unknown','manual','portable'));

CREATE FUNCTION premier_native_print.portable_station(p_code text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $f$
  SELECT CASE
    WHEN lower(btrim(p_code)) ~ '(bar|drink|beverage|barista|بار|قهوة|مشروب)' THEN 'bar'
    WHEN lower(btrim(p_code)) ~ '^(kit|kitchen|main|grill|salad|dessert|fryer)$|مطبخ|قلي|سلطة|حلويات' THEN 'kitchen'
    ELSE NULL END;
$f$;

CREATE FUNCTION public.desktop_portable_mobile_claim(p_branch_id uuid,p_station text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE v_id uuid; v_claim uuid:=gen_random_uuid(); v_job public.cloud_print_jobs%ROWTYPE; v_cutover timestamptz;
BEGIN
  IF p_station NOT IN ('kitchen','bar') OR p_station IS NULL
    THEN RAISE EXCEPTION 'INVALID_STATION' USING ERRCODE='22023'; END IF;
  PERFORM public.desktop_portable_print_context(p_branch_id,p_station,false);
  SELECT eligible_from INTO STRICT v_cutover FROM premier_native_print.portable_mobile_cutover WHERE singleton;
  -- Serialize with manual handoff and branch route changes.
  PERFORM 1 FROM public.branches WHERE id=p_branch_id FOR UPDATE;
  -- Take the native ticket lock first, as the existing F2 claim does.
  SELECT t.job_id INTO v_id FROM premier_native_print.tickets t
    JOIN public.cloud_print_jobs j ON j.id=t.job_id
    WHERE t.branch_id=p_branch_id AND t.outcome IS NULL AND t.claim_id IS NULL
      AND j.kind='kitchen' AND j.status='pending' AND j.created_at >= v_cutover
      AND premier_native_print.portable_station(j.station_code)=p_station
    ORDER BY j.created_at,j.id LIMIT 1 FOR UPDATE OF t SKIP LOCKED;
  IF FOUND THEN
    SELECT * INTO v_job FROM public.cloud_print_jobs WHERE id=v_id AND status='pending' FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',true,'job',null); END IF;
    UPDATE premier_native_print.tickets SET outcome='portable',error='PORTABLE_CLAIMED' WHERE job_id=v_id;
  ELSE
    SELECT j.id INTO v_id FROM public.cloud_print_jobs j
      WHERE j.branch_id=p_branch_id AND j.kind='kitchen' AND j.status='pending' AND j.created_at >= v_cutover
        AND premier_native_print.portable_station(j.station_code)=p_station
        AND NOT EXISTS (SELECT FROM premier_native_print.tickets t WHERE t.job_id=j.id)
      ORDER BY j.created_at,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',true,'job',null); END IF;
    SELECT * INTO v_job FROM public.cloud_print_jobs WHERE id=v_id;
  END IF;
  IF jsonb_typeof(v_job.payload->'template') IS DISTINCT FROM 'object'
     OR v_job.payload->'template'->>'kind' IS DISTINCT FROM 'kitchen'
    THEN RAISE EXCEPTION 'INVALID_PRINT_CONTENT' USING ERRCODE='22023'; END IF;
  INSERT INTO premier_native_print.portable_mobile_claims(job_id,branch_id,staff_id,station,claim_id)
    VALUES(v_id,p_branch_id,auth.uid(),p_station,v_claim);
  UPDATE public.cloud_print_jobs SET status='printing',claimed_agent_id=v_claim,claimed_by_user=auth.uid(),
    claimed_at=now(),lease_expires_at=NULL,attempts=greatest(attempts,5),last_error='PORTABLE_CLAIMED',updated_at=now()
    WHERE id=v_id;
  RETURN jsonb_build_object('success',true,'job',jsonb_build_object('id',v_id,'branchId',p_branch_id,
    'claimId',v_claim,'stationCode',v_job.station_code,'template',v_job.payload->'template'));
END $f$;

CREATE FUNCTION public.desktop_portable_mobile_ack(p_branch_id uuid,p_job_id uuid,p_claim_id uuid,p_outcome text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE v_claim premier_native_print.portable_mobile_claims%ROWTYPE;
BEGIN
  IF p_outcome NOT IN ('accepted','unknown','failed') OR p_outcome IS NULL
    THEN RAISE EXCEPTION 'INVALID_OUTCOME' USING ERRCODE='22023'; END IF;
  IF NOT coalesce(premier_native_print.may_use_branch(p_branch_id),false)
    THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_claim FROM premier_native_print.portable_mobile_claims
    WHERE job_id=p_job_id AND branch_id=p_branch_id AND staff_id=auth.uid() AND claim_id=p_claim_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF NOT coalesce(premier_native_print.station_permission(v_claim.station),false)
    THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF v_claim.outcome IS NOT NULL THEN
    IF v_claim.outcome=p_outcome THEN RETURN jsonb_build_object('success',true); END IF;
    RAISE EXCEPTION 'PRINT_OUTCOME_UNKNOWN' USING ERRCODE='55000';
  END IF;
  UPDATE premier_native_print.portable_mobile_claims SET outcome=p_outcome WHERE job_id=p_job_id;
  UPDATE premier_native_print.tickets SET outcome=p_outcome,error=CASE WHEN p_outcome='accepted' THEN NULL
    ELSE 'PRINT_OUTCOME_UNKNOWN' END,ack_at=now() WHERE job_id=p_job_id AND outcome='portable';
  UPDATE public.cloud_print_jobs SET status=CASE WHEN p_outcome='accepted' THEN 'submitted' ELSE 'failed' END,
    submitted_at=CASE WHEN p_outcome='accepted' THEN now() ELSE NULL END,
    last_error=CASE WHEN p_outcome='accepted' THEN NULL ELSE 'PRINT_OUTCOME_UNKNOWN' END,
    lease_expires_at=NULL,updated_at=now() WHERE id=p_job_id AND branch_id=p_branch_id AND claimed_agent_id=p_claim_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRINT_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
  RETURN jsonb_build_object('success',true);
END $f$;
REVOKE ALL ON FUNCTION public.desktop_portable_mobile_claim(uuid,text),
 public.desktop_portable_mobile_ack(uuid,uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.desktop_portable_mobile_claim(uuid,text),
 public.desktop_portable_mobile_ack(uuid,uuid,uuid,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
