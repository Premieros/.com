-- PRIVATE RELEASE CANDIDATE / NOT DEPLOYED.
-- Exact tenant lifecycle for one-case test-sale derivatives. Empty installation
-- adds constraints and a target-only hook to existing confirmed org purge.
-- No tenant is deleted, no approval or correction is inserted on install.
BEGIN;
ALTER TABLE private.test_sale_enrollment_allowlist
 ADD CONSTRAINT test_sale_allowlist_org_fk FOREIGN KEY(org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
 ADD CONSTRAINT test_sale_allowlist_branch_fk FOREIGN KEY(branch_id) REFERENCES public.branches(id) ON DELETE RESTRICT,
 ADD CONSTRAINT test_sale_allowlist_sale_fk FOREIGN KEY(sale_id) REFERENCES public.sales(id) ON DELETE RESTRICT;
ALTER TABLE private.test_sale_enrollment_case
 ADD CONSTRAINT test_sale_case_org_fk FOREIGN KEY(org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
 ADD CONSTRAINT test_sale_case_branch_fk FOREIGN KEY(branch_id) REFERENCES public.branches(id) ON DELETE RESTRICT,
 ADD CONSTRAINT test_sale_case_sale_fk FOREIGN KEY(sale_id) REFERENCES public.sales(id) ON DELETE RESTRICT;
ALTER TABLE private.test_sale_neutralization_event
 ADD CONSTRAINT test_sale_event_org_fk FOREIGN KEY(org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
 ADD CONSTRAINT test_sale_event_branch_fk FOREIGN KEY(branch_id) REFERENCES public.branches(id) ON DELETE RESTRICT,
 ADD CONSTRAINT test_sale_event_sale_fk FOREIGN KEY(sale_id) REFERENCES public.sales(id) ON DELETE RESTRICT;
-- No actor/user FK. Preserve immutable audit actor UUID; loss of account or
-- role prevents native reauthorization and never rebinds another actor.
-- Existing user deletion and accounting restrictions are otherwise unchanged.

-- A full authorized tenant purge retires this single release slot without
-- retaining any tenant/user/sale identifier. It can never be reused.
CREATE TABLE private.test_sale_release_retirement(
 release_slot smallint PRIMARY KEY CHECK(release_slot=1),
 retired_at timestamptz NOT NULL,
 reason text NOT NULL CHECK(reason='AUTHORIZED_TENANT_PURGE')
);
ALTER TABLE private.test_sale_release_retirement ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.test_sale_release_retirement FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER test_sale_release_retirement_immutable BEFORE UPDATE OR DELETE ON private.test_sale_release_retirement
 FOR EACH ROW EXECUTE FUNCTION private.reject_test_sale_enrollment_mutation();
CREATE FUNCTION private.guard_test_sale_release_retired() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
 IF EXISTS(SELECT 1 FROM private.test_sale_release_retirement WHERE release_slot=1)
 THEN RAISE EXCEPTION 'TEST_SALE_RELEASE_SLOT_RETIRED'; END IF;
 RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION private.guard_test_sale_release_retired() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER test_sale_allowlist_retired_guard BEFORE INSERT ON private.test_sale_enrollment_allowlist
 FOR EACH ROW EXECUTE FUNCTION private.guard_test_sale_release_retired();
CREATE TRIGGER test_sale_case_retired_guard BEFORE INSERT ON private.test_sale_enrollment_case
 FOR EACH ROW EXECUTE FUNCTION private.guard_test_sale_release_retired();
CREATE TRIGGER test_sale_authority_retired_guard BEFORE INSERT ON private.test_sale_confirmation_authority
 FOR EACH ROW EXECUTE FUNCTION private.guard_test_sale_release_retired();
CREATE TRIGGER test_sale_event_retired_guard BEFORE INSERT ON private.test_sale_neutralization_event
 FOR EACH ROW EXECUTE FUNCTION private.guard_test_sale_release_retired();

-- Existing explicit full-org purge authority only. UPDATE always denied.
-- Do not set or emulate existing authorization context here.
CREATE FUNCTION private.guard_test_sale_tenant_evidence_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE org uuid; branch uuid;
BEGIN
 IF TG_OP<>'DELETE' THEN RAISE EXCEPTION 'TEST_SALE_APPROVAL_EVIDENCE_IMMUTABLE'; END IF;
 IF TG_TABLE_NAME='test_sale_confirmation_authority' THEN
  SELECT c.org_id,c.branch_id INTO org,branch FROM private.test_sale_enrollment_case c WHERE c.id=OLD.case_id;
 ELSIF TG_TABLE_NAME IN('test_sale_enrollment_allowlist','test_sale_enrollment_case','test_sale_neutralization_event') THEN
  org:=OLD.org_id; branch:=OLD.branch_id;
 ELSE RAISE EXCEPTION 'TEST_SALE_APPROVAL_EVIDENCE_IMMUTABLE'; END IF;
 IF private.authorized_full_tenant_purge_evidence(org,branch) IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'TEST_SALE_APPROVAL_EVIDENCE_IMMUTABLE'; END IF;
 RETURN OLD;
END $f$;
REVOKE ALL ON FUNCTION private.guard_test_sale_tenant_evidence_mutation() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER test_sale_allowlist_immutable ON private.test_sale_enrollment_allowlist;
DROP TRIGGER test_sale_case_immutable ON private.test_sale_enrollment_case;
DROP TRIGGER test_sale_confirmation_authority_immutable ON private.test_sale_confirmation_authority;
DROP TRIGGER test_sale_event_immutable ON private.test_sale_neutralization_event;
CREATE TRIGGER test_sale_allowlist_immutable BEFORE UPDATE OR DELETE ON private.test_sale_enrollment_allowlist
 FOR EACH ROW EXECUTE FUNCTION private.guard_test_sale_tenant_evidence_mutation();
CREATE TRIGGER test_sale_case_immutable BEFORE UPDATE OR DELETE ON private.test_sale_enrollment_case
 FOR EACH ROW EXECUTE FUNCTION private.guard_test_sale_tenant_evidence_mutation();
CREATE TRIGGER test_sale_confirmation_authority_immutable BEFORE UPDATE OR DELETE ON private.test_sale_confirmation_authority
 FOR EACH ROW EXECUTE FUNCTION private.guard_test_sale_tenant_evidence_mutation();
CREATE TRIGGER test_sale_event_immutable BEFORE UPDATE OR DELETE ON private.test_sale_neutralization_event
 FOR EACH ROW EXECUTE FUNCTION private.guard_test_sale_tenant_evidence_mutation();

-- Only callable inside canonical exact-name+DELETE authenticated org purge.
-- The canonical operation supplies already locked tenant branch scope.
CREATE FUNCTION private.purge_test_sale_case_for_org(p_org uuid,p_branches uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE actual_branches uuid[]; requested_branches uuid[]; affected boolean;
BEGIN
 IF auth.uid() IS NULL OR public.is_super_admin() IS DISTINCT FROM true OR p_org IS NULL
 THEN RAISE EXCEPTION 'TEST_SALE_PURGE_NOT_AUTHORIZED'; END IF;
 SELECT coalesce(array_agg(id ORDER BY id),'{}'::uuid[]) INTO actual_branches
  FROM public.branches WHERE organization_id=p_org;
 SELECT coalesce(array_agg(t.id ORDER BY t.id),'{}'::uuid[]) INTO requested_branches FROM unnest(coalesce(p_branches,'{}'::uuid[])) AS t(id);
 IF actual_branches IS DISTINCT FROM requested_branches THEN RAISE EXCEPTION 'TEST_SALE_PURGE_SCOPE_MISMATCH'; END IF;
 -- A case may not point across a tenant in either direction. Include actual
 -- sale ownership when detecting inconsistent rows; never delete by OR alone.
 IF EXISTS(
  WITH rows AS (
   SELECT org_id,branch_id,sale_id FROM private.test_sale_enrollment_allowlist
   UNION ALL SELECT org_id,branch_id,sale_id FROM private.test_sale_enrollment_case
   UNION ALL SELECT org_id,branch_id,sale_id FROM private.test_sale_neutralization_event
  )
  SELECT 1 FROM rows r JOIN public.sales s ON s.id=r.sale_id JOIN public.branches b ON b.id=s.branch_id
  WHERE (r.org_id=p_org OR r.branch_id=ANY(actual_branches) OR s.branch_id=ANY(actual_branches) OR b.organization_id=p_org)
    AND (r.org_id IS DISTINCT FROM b.organization_id OR r.branch_id IS DISTINCT FROM s.branch_id
      OR r.org_id IS DISTINCT FROM p_org OR NOT (r.branch_id=ANY(actual_branches)))
 ) OR EXISTS(
  SELECT 1 FROM private.test_sale_enrollment_case c JOIN private.test_sale_enrollment_allowlist a ON a.id=c.allowlist_id
  WHERE (c.org_id=p_org OR a.org_id=p_org OR c.branch_id=ANY(actual_branches) OR a.branch_id=ANY(actual_branches))
   AND (c.org_id,c.branch_id,c.sale_id) IS DISTINCT FROM (a.org_id,a.branch_id,a.sale_id)
 ) OR EXISTS(
  SELECT 1 FROM private.test_sale_neutralization_event e
   JOIN private.test_sale_enrollment_case c ON c.id=e.case_id
   JOIN private.test_sale_confirmation_authority a ON a.id=e.authority_id
  WHERE (e.org_id=p_org OR c.org_id=p_org OR e.branch_id=ANY(actual_branches) OR c.branch_id=ANY(actual_branches))
   AND ((e.org_id,e.branch_id,e.sale_id) IS DISTINCT FROM (c.org_id,c.branch_id,c.sale_id) OR a.case_id IS DISTINCT FROM e.case_id)
 ) THEN RAISE EXCEPTION 'TEST_SALE_CROSS_SCOPE_PURGE_BLOCKED'; END IF;
 affected:=EXISTS(SELECT 1 FROM private.test_sale_enrollment_allowlist WHERE org_id=p_org AND branch_id=ANY(actual_branches))
   OR EXISTS(SELECT 1 FROM private.test_sale_enrollment_case WHERE org_id=p_org AND branch_id=ANY(actual_branches))
   OR EXISTS(SELECT 1 FROM private.test_sale_neutralization_event WHERE org_id=p_org AND branch_id=ANY(actual_branches));
 IF NOT affected THEN RETURN; END IF;
 IF EXISTS(SELECT 1 FROM unnest(actual_branches) AS t(branch_id) WHERE private.authorized_full_tenant_purge_evidence(p_org,t.branch_id) IS DISTINCT FROM true)
 THEN RAISE EXCEPTION 'TEST_SALE_PURGE_NOT_AUTHORIZED'; END IF;
 -- Tenant evidence only; global report readiness and other tenant rows remain.
 DELETE FROM private.test_sale_neutralization_event WHERE org_id=p_org AND branch_id=ANY(actual_branches);
 DELETE FROM private.test_sale_confirmation_authority a
  WHERE EXISTS(SELECT 1 FROM private.test_sale_enrollment_case c WHERE c.id=a.case_id AND c.org_id=p_org AND c.branch_id=ANY(actual_branches));
 DELETE FROM private.test_sale_enrollment_case WHERE org_id=p_org AND branch_id=ANY(actual_branches);
 DELETE FROM private.test_sale_enrollment_allowlist WHERE org_id=p_org AND branch_id=ANY(actual_branches);
 INSERT INTO private.test_sale_release_retirement(release_slot,retired_at,reason)
 VALUES(1,clock_timestamp(),'AUTHORIZED_TENANT_PURGE') ON CONFLICT(release_slot) DO NOTHING;
END $f$;
REVOKE ALL ON FUNCTION private.purge_test_sale_case_for_org(uuid,uuid[]) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE target regprocedure:='public.super_admin_delete_organization(uuid,text,text)'::regprocedure;
 helper regprocedure:='private.authorized_full_tenant_purge_evidence(uuid,uuid)'::regprocedure;
 d text; a text; before_acl aclitem[];
BEGIN
 d:=pg_get_functiondef(target);
 IF md5(d) IS DISTINCT FROM '4fce53e3e3a34708c690f15129c8bc87'
  OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=target) IS DISTINCT FROM '7a267e1a188e85089737c9eeafd171d8'
  OR md5(pg_get_functiondef(helper)) IS DISTINCT FROM '40e7618d0836413d7485bf408fb1a428'
  OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=helper) IS DISTINCT FROM '918696b737574d256884a01c8ad853d4'
 THEN RAISE EXCEPTION 'TEST_SALE_PURGE_PREDECESSOR_DRIFT'; END IF;
 SELECT proacl INTO before_acl FROM pg_proc WHERE oid=target;
 a:=$old$  PERFORM set_config('app.full_org_purge_org_id',p_organization_id::text,true);$old$;
 IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_PURGE_CONTEXT_ANCHOR_DRIFT'; END IF;
 d:=replace(d,a,a||E'\n  PERFORM private.purge_test_sale_case_for_org(p_organization_id,v_branches);');
 EXECUTE d;
 IF pg_get_functiondef(target) IS DISTINCT FROM d OR (SELECT proacl FROM pg_proc WHERE oid=target) IS DISTINCT FROM before_acl
 THEN RAISE EXCEPTION 'TEST_SALE_PURGE_INSTALL_MISMATCH'; END IF;
END $patch$;
-- Exact lifecycle readiness, independently pinned after verified purge hook.
CREATE TABLE private.test_sale_tenant_lifecycle_readiness(
 kind text NOT NULL CHECK(kind IN('function','trigger')),identity text NOT NULL,definition_hash text NOT NULL CHECK(definition_hash ~ '^[0-9a-f]{32}$'),
 PRIMARY KEY(kind,identity)
);
ALTER TABLE private.test_sale_tenant_lifecycle_readiness ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.test_sale_tenant_lifecycle_readiness FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER test_sale_tenant_lifecycle_readiness_immutable BEFORE UPDATE OR DELETE ON private.test_sale_tenant_lifecycle_readiness
 FOR EACH ROW EXECUTE FUNCTION private.reject_test_sale_enrollment_mutation();
CREATE FUNCTION private.test_sale_tenant_lifecycle_ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT count(*)=14 AND coalesce(bool_and(CASE
  WHEN r.kind='function' THEN r.definition_hash IS NOT DISTINCT FROM md5(pg_get_functiondef(to_regprocedure(r.identity)))
  WHEN r.kind='trigger' THEN r.definition_hash IS NOT DISTINCT FROM (
   SELECT md5(pg_get_triggerdef(t.oid,false)) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='private' AND n.nspname||'.'||c.relname||'.'||t.tgname=r.identity AND t.tgenabled='O')
  ELSE false END),false)
  AND (SELECT count(*) FROM pg_constraint c WHERE c.contype='f' AND c.confdeltype='r' AND c.convalidated
   AND ((c.conrelid='private.test_sale_enrollment_allowlist'::regclass AND c.conname IN('test_sale_allowlist_org_fk','test_sale_allowlist_branch_fk','test_sale_allowlist_sale_fk'))
     OR (c.conrelid='private.test_sale_enrollment_case'::regclass AND c.conname IN('test_sale_case_org_fk','test_sale_case_branch_fk','test_sale_case_sale_fk'))
     OR (c.conrelid='private.test_sale_neutralization_event'::regclass AND c.conname IN('test_sale_event_org_fk','test_sale_event_branch_fk','test_sale_event_sale_fk')))
   AND c.confrelid=CASE WHEN c.conname LIKE '%_org_fk' THEN 'public.organizations'::regclass
    WHEN c.conname LIKE '%_branch_fk' THEN 'public.branches'::regclass ELSE 'public.sales'::regclass END)=9
 FROM private.test_sale_tenant_lifecycle_readiness r
$fn$;
REVOKE ALL ON FUNCTION private.test_sale_tenant_lifecycle_ready() FROM PUBLIC,anon,authenticated,service_role;
SET LOCAL search_path='';
INSERT INTO private.test_sale_tenant_lifecycle_readiness(kind,identity,definition_hash)
 SELECT 'function',s,md5(pg_get_functiondef(s::regprocedure)) FROM unnest(ARRAY[
  'public.super_admin_delete_organization(uuid,text,text)','private.authorized_full_tenant_purge_evidence(uuid,uuid)',
  'private.guard_test_sale_tenant_evidence_mutation()','private.guard_test_sale_release_retired()','private.purge_test_sale_case_for_org(uuid,uuid[])']) s;
INSERT INTO private.test_sale_tenant_lifecycle_readiness(kind,identity,definition_hash)
 SELECT 'trigger',n.nspname||'.'||c.relname||'.'||t.tgname,md5(pg_get_triggerdef(t.oid,false))
  FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='private' AND t.tgenabled='O' AND t.tgname IN(
   'test_sale_allowlist_immutable','test_sale_case_immutable','test_sale_confirmation_authority_immutable','test_sale_event_immutable',
   'test_sale_allowlist_retired_guard','test_sale_case_retired_guard','test_sale_authority_retired_guard','test_sale_event_retired_guard',
   'test_sale_release_retirement_immutable');
DO $ready$ BEGIN IF private.test_sale_tenant_lifecycle_ready() IS DISTINCT FROM true THEN RAISE EXCEPTION 'TEST_SALE_TENANT_LIFECYCLE_NOT_READY'; END IF; END $ready$;
COMMIT;
-- No new purge grants, no direct deletion route, no actual deletion/retirement
-- on install. Preserve all other tenant and global readiness records.
