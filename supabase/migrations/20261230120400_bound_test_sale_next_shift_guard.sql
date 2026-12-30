-- PRIVATE DRAFT / disposable native proof only.
-- Exact single-case lifecycle release gate. No auto seal/reset/shift creation.
-- Install only after empty bounded correction schema/consumer drafts, isolated.
BEGIN;
CREATE FUNCTION private.bound_test_pending_day(p_branch uuid)
RETURNS date LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $f$
 SELECT x.business_date
 FROM private.test_sale_neutralization_event x
 JOIN public.shifts h ON h.id=x.shift_id AND h.branch_id=x.branch_id
 WHERE x.branch_id=p_branch AND h.status='closed'
  AND NOT EXISTS(
    SELECT 1 FROM public.daily_closes dc WHERE dc.branch_id=x.branch_id
      AND dc.business_date=x.business_date AND dc.status='closed'
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE
        WHEN jsonb_typeof(dc.report_snapshot->'test_adjustments')='array'
        THEN dc.report_snapshot->'test_adjustments' ELSE '[]'::jsonb END) j
        WHERE j->>'event_id'=x.id::text AND j->>'event_type'='test_neutralization')
  )
$f$;
REVOKE ALL ON FUNCTION private.bound_test_pending_day(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Direct authenticated/service-role table writers exist in the existing ACL.
-- This trigger is a denial only, no new grants, no table mutation or new lock.
-- Same already-open shift and no-event branches remain unchanged.
CREATE FUNCTION private.guard_bound_test_shift_open()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE pending date;
BEGIN
 IF NEW.status IS DISTINCT FROM 'open' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
  IF OLD.status='open' AND NEW.branch_id IS NOT DISTINCT FROM OLD.branch_id THEN RETURN NEW; END IF;
 END IF;
 pending:=private.bound_test_pending_day(NEW.branch_id);
 IF pending IS NOT NULL THEN
  RAISE EXCEPTION USING MESSAGE='BOUND_TEST_DAY_SEAL_REQUIRED',
   DETAIL='Before opening a new shift, seal the previously corrected business day '||pending::text||' through the existing authorized day-close action.';
 END IF;
 RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION private.guard_bound_test_shift_open() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER guard_bound_test_shift_open
 BEFORE INSERT OR UPDATE OF status,branch_id ON public.shifts
 FOR EACH ROW EXECUTE FUNCTION private.guard_bound_test_shift_open();

DO $patch$
DECLARE target regprocedure:='public.open_shift(uuid,numeric,text)'::regprocedure; d text; a text; z text; before_acl aclitem[];
BEGIN
 d:=pg_get_functiondef(target);
 IF md5(d) IS DISTINCT FROM '31ebc16b9071b2fc30439c1eca3039ab'
  OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=target) IS DISTINCT FROM '8e660943ce7e3dc1d302d5947ef36fea'
 THEN RAISE EXCEPTION 'BOUND_TEST_OPEN_SHIFT_PREDECESSOR_DRIFT'; END IF;
 SELECT proacl INTO before_acl FROM pg_proc WHERE oid=target;
 a:='  v_opener uuid;';
 z:=a||E'\n  v_pending_bound_day date;';
 IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'BOUND_TEST_OPEN_SHIFT_DECLARATION_DRIFT'; END IF;
 d:=replace(d,a,z);
 -- Existing shared-open path returns first. Only new shift creation gated.
 a:='  INSERT INTO public.shifts (branch_id, cashier_id, opening_amount, notes)';
 z:=$new$  v_pending_bound_day:=private.bound_test_pending_day(p_branch_id);
  IF v_pending_bound_day IS NOT NULL THEN
    RETURN jsonb_build_object('success',false,'error','BOUND_TEST_DAY_SEAL_REQUIRED',
      'business_date',v_pending_bound_day,'detail','Close the previous corrected business day before opening a new shift.');
  END IF;
$new$||a;
 IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'BOUND_TEST_OPEN_SHIFT_INSERT_DRIFT'; END IF;
 d:=replace(d,a,z);
 -- Preserve ordinary exception behavior. If trigger caught a concurrent
 -- exact bound case, expose the same actionable result rather than unknown.
 a:=$old$EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('success', false, 'error', 'UNKNOWN_ERROR', 'detail', SQLERRM);$old$;
 z:=$new$EXCEPTION WHEN OTHERS THEN
  IF SQLERRM='BOUND_TEST_DAY_SEAL_REQUIRED' THEN
    v_pending_bound_day:=private.bound_test_pending_day(p_branch_id);
    RETURN jsonb_build_object('success',false,'error','BOUND_TEST_DAY_SEAL_REQUIRED',
      'business_date',v_pending_bound_day,'detail','Close the previous corrected business day before opening a new shift.');
  END IF;
  RETURN jsonb_build_object('success', false, 'error', 'UNKNOWN_ERROR', 'detail', SQLERRM);$new$;
 IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'BOUND_TEST_OPEN_SHIFT_EXCEPTION_DRIFT'; END IF;
 d:=replace(d,a,z);
 EXECUTE d;
 IF pg_get_functiondef(target) IS DISTINCT FROM d OR (SELECT proacl FROM pg_proc WHERE oid=target) IS DISTINCT FROM before_acl
 THEN RAISE EXCEPTION 'BOUND_TEST_OPEN_SHIFT_INSTALL_MISMATCH'; END IF;
END $patch$;
-- Exact installed lifecycle proof, separate from report-consumer readiness.
CREATE TABLE private.test_sale_lifecycle_readiness(
 kind text NOT NULL CHECK(kind IN('function','trigger')),identity text NOT NULL,definition_hash text NOT NULL CHECK(definition_hash ~ '^[0-9a-f]{32}$'),
 PRIMARY KEY(kind,identity)
);
ALTER TABLE private.test_sale_lifecycle_readiness ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.test_sale_lifecycle_readiness FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER test_sale_lifecycle_readiness_immutable BEFORE UPDATE OR DELETE ON private.test_sale_lifecycle_readiness
 FOR EACH ROW EXECUTE FUNCTION private.reject_test_sale_enrollment_mutation();
CREATE FUNCTION private.test_sale_lifecycle_ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $f$
 SELECT count(*)=4 AND coalesce(bool_and(CASE
   WHEN r.kind='function' THEN r.definition_hash IS NOT DISTINCT FROM md5(pg_get_functiondef(to_regprocedure(r.identity)))
   WHEN r.kind='trigger' THEN r.definition_hash IS NOT DISTINCT FROM (
    SELECT md5(pg_get_triggerdef(t.oid,false)) FROM pg_trigger t
    WHERE t.tgrelid='public.shifts'::regclass AND t.tgname='guard_bound_test_shift_open'
      AND t.tgenabled='O' AND t.tgfoid='private.guard_bound_test_shift_open()'::regprocedure
   ) ELSE false END),false)
   AND count(*) FILTER(WHERE (r.kind='function' AND r.identity IN('public.open_shift(uuid,numeric,text)',
     'private.bound_test_pending_day(uuid)','private.guard_bound_test_shift_open()'))
     OR (r.kind='trigger' AND r.identity='public.shifts.guard_bound_test_shift_open'))=4
 FROM private.test_sale_lifecycle_readiness r
$f$;
REVOKE ALL ON FUNCTION private.test_sale_lifecycle_ready() FROM PUBLIC,anon,authenticated,service_role;
SET LOCAL search_path='';
INSERT INTO private.test_sale_lifecycle_readiness(kind,identity,definition_hash)
 SELECT 'function',s,md5(pg_get_functiondef(s::regprocedure)) FROM unnest(ARRAY[
 'public.open_shift(uuid,numeric,text)','private.bound_test_pending_day(uuid)','private.guard_bound_test_shift_open()']) s;
INSERT INTO private.test_sale_lifecycle_readiness(kind,identity,definition_hash)
 SELECT 'trigger','public.shifts.guard_bound_test_shift_open',md5(pg_get_triggerdef(t.oid,false))
 FROM pg_trigger t WHERE t.tgrelid='public.shifts'::regclass AND t.tgname='guard_bound_test_shift_open' AND t.tgenabled='O';
DO $ready$ BEGIN IF private.test_sale_lifecycle_ready() IS DISTINCT FROM true THEN RAISE EXCEPTION 'TEST_SALE_LIFECYCLE_NOT_READY'; END IF; END $ready$;
COMMIT;
-- No actual shift, sealed day, financial event, permission or case changes.
-- Native test required. This one-case operational restriction must be visible
-- to user and included as confirmation readiness gate before real release.
