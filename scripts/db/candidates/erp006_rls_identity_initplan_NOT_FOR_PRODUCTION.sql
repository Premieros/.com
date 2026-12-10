-- ERP-006 narrow RLS initplan candidate. NOT FOR PRODUCTION.
-- No permission changes. Only the stable, row-independent auth.uid() is
-- wrapped in a scalar subquery. All row-dependent predicates remain intact.
DO $candidate$
DECLARE
  target record;
  actual record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='auth.uid()'::regprocedure AND provolatile='s'
      AND prorettype='uuid'::regtype AND pronargs=0
  ) THEN RAISE EXCEPTION 'ERP006_AUTH_UID_NOT_STABLE'; END IF;
  FOR target IN SELECT * FROM (VALUES
    ('roles','auth_select_roles','(auth.uid() IS NOT NULL)'),
    ('organization_members','organization_members_select','((user_id = auth.uid()) OR is_pos_admin())'),
    ('organizations','organizations_select',
     '(is_pos_admin() OR (EXISTS ( SELECT 1 FROM organization_members om WHERE ((om.organization_id = organizations.id) AND (om.user_id = auth.uid()) AND om.is_active))))')
  ) AS t(table_name,policy_name,expected_qual)
  LOOP
    SELECT * INTO actual FROM pg_catalog.pg_policies
      WHERE schemaname='public' AND tablename=target.table_name AND policyname=target.policy_name;
    IF NOT FOUND OR actual.cmd IS DISTINCT FROM 'SELECT'
      OR actual.permissive IS DISTINCT FROM 'PERMISSIVE'
      OR actual.roles IS DISTINCT FROM ARRAY['authenticated'::name]
      OR actual.with_check IS NOT NULL
      OR regexp_replace(actual.qual,'[[:space:]]+',' ','g') IS DISTINCT FROM target.expected_qual
    THEN RAISE EXCEPTION 'ERP006_RLS_POLICY_DRIFT: %',target.policy_name; END IF;
    EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)',
      target.policy_name,target.table_name,
      replace(actual.qual,'auth.uid()','(SELECT auth.uid())'));
  END LOOP;
END
$candidate$;
