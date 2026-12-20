-- REVIEW ONLY. Never apply to Premier production without explicit approval,
-- existing-grant audit and hosted auth schema permission review.
-- Administrator creates a dedicated NOLOGIN NOBYPASSRLS group
-- premier_hub_authority_reader and a separate restricted login member.
-- No service_role/JWT impersonation, no SECURITY DEFINER.
BEGIN;
CREATE SCHEMA premier_hub_authority;
REVOKE ALL ON SCHEMA premier_hub_authority FROM PUBLIC;
CREATE TABLE premier_hub_authority.approved_hubs (
  organization_id uuid NOT NULL,
  branch_id uuid PRIMARY KEY,
  hub_id uuid NOT NULL UNIQUE,
  owner_id uuid NOT NULL,
  fingerprint text NOT NULL CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
  epoch integer NOT NULL CHECK(epoch=1),
  enabled boolean NOT NULL DEFAULT false
);
ALTER TABLE premier_hub_authority.approved_hubs ENABLE ROW LEVEL SECURITY;
ALTER TABLE premier_hub_authority.approved_hubs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON premier_hub_authority.approved_hubs FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA premier_hub_authority, public, auth TO premier_hub_authority_reader;
GRANT SELECT ON premier_hub_authority.approved_hubs TO premier_hub_authority_reader;
CREATE POLICY hub_read_approved ON premier_hub_authority.approved_hubs FOR SELECT TO premier_hub_authority_reader USING (enabled);
-- Restrictive predicates also constrain existing permissive PUBLIC policies
-- if present. New policies apply only to the isolated reader group.
GRANT SELECT(id,role,branch_id,is_active) ON public.users TO premier_hub_authority_reader;
GRANT SELECT(id,organization_id,is_active) ON public.branches TO premier_hub_authority_reader;
GRANT SELECT(role,permissions,is_active) ON public.roles TO premier_hub_authority_reader;
GRANT SELECT(user_id,branch_id) ON public.user_branch_access TO premier_hub_authority_reader;
GRANT SELECT(id,deleted_at,banned_until,is_anonymous) ON auth.users TO premier_hub_authority_reader;
-- Existing tables must already have RLS enabled (as verified on Premier).
DO $$
DECLARE target regclass;
BEGIN
 FOREACH target IN ARRAY ARRAY['public.users'::regclass,'public.branches'::regclass,'public.roles'::regclass,'public.user_branch_access'::regclass,'auth.users'::regclass] LOOP
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=target) THEN
    RAISE EXCEPTION 'AUTHORITY_REQUIRES_EXISTING_RLS';
  END IF;
 END LOOP;
END $$;
CREATE POLICY hub_reader_allow ON public.users FOR SELECT TO premier_hub_authority_reader USING (true);
CREATE POLICY hub_reader_scope ON public.users AS RESTRICTIVE FOR SELECT TO premier_hub_authority_reader USING (
  EXISTS (SELECT FROM premier_hub_authority.approved_hubs p WHERE p.enabled AND p.owner_id=users.id)
);
CREATE POLICY hub_reader_allow ON public.branches FOR SELECT TO premier_hub_authority_reader USING (true);
CREATE POLICY hub_reader_scope ON public.branches AS RESTRICTIVE FOR SELECT TO premier_hub_authority_reader USING (
  EXISTS (SELECT FROM premier_hub_authority.approved_hubs p WHERE p.enabled AND p.branch_id=branches.id)
  OR EXISTS (SELECT FROM public.users u WHERE u.branch_id=branches.id)
);
CREATE POLICY hub_reader_allow ON public.roles FOR SELECT TO premier_hub_authority_reader USING (true);
CREATE POLICY hub_reader_scope ON public.roles AS RESTRICTIVE FOR SELECT TO premier_hub_authority_reader USING (
  EXISTS (SELECT FROM public.users u WHERE u.role=roles.role)
);
CREATE POLICY hub_reader_allow ON public.user_branch_access FOR SELECT TO premier_hub_authority_reader USING (true);
CREATE POLICY hub_reader_scope ON public.user_branch_access AS RESTRICTIVE FOR SELECT TO premier_hub_authority_reader USING (
  EXISTS (SELECT FROM premier_hub_authority.approved_hubs p WHERE p.enabled AND p.owner_id=user_branch_access.user_id AND p.branch_id=user_branch_access.branch_id)
);
CREATE POLICY hub_reader_allow ON auth.users FOR SELECT TO premier_hub_authority_reader USING (true);
CREATE POLICY hub_reader_scope ON auth.users AS RESTRICTIVE FOR SELECT TO premier_hub_authority_reader USING (
  EXISTS (SELECT FROM premier_hub_authority.approved_hubs p WHERE p.enabled AND p.owner_id=users.id)
);
COMMIT;
