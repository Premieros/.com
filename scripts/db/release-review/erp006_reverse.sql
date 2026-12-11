-- ERP-006 release-review tranche. Explicit review and isolated execution required.
-- Invoke as one transaction. Abort instead of waiting on busy tables.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '20s';

SET LOCAL search_path = public, pg_catalog;
DO $verify$
DECLARE t record; p record;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid='auth.uid()'::regprocedure AND provolatile='s' AND prorettype='uuid'::regtype AND pronargs=0) THEN RAISE EXCEPTION 'ERP006_AUTH_UID_NOT_STABLE'; END IF;
 FOR t IN SELECT * FROM (VALUES
 ('roles','auth_select_roles','(auth.uid() IS NOT NULL)'),
 ('organization_members','organization_members_select','((user_id = auth.uid()) OR is_pos_admin())'),
 ('organizations','organizations_select','(is_pos_admin() OR (EXISTS ( SELECT 1 FROM organization_members om WHERE ((om.organization_id = organizations.id) AND (om.user_id = auth.uid()) AND om.is_active))))')
 ) AS known(tbl,policy,baseline)
 LOOP
 SELECT * INTO p FROM pg_catalog.pg_policies WHERE schemaname='public' AND tablename=t.tbl AND policyname=t.policy;
 IF NOT FOUND OR p.cmd<>'SELECT' OR p.permissive<>'PERMISSIVE' OR p.roles IS DISTINCT FROM ARRAY['authenticated'::name] OR p.with_check IS NOT NULL
 OR regexp_replace(regexp_replace(p.qual,'[[:space:]]+',' ','g'),'\([[:space:]]*SELECT auth\.uid\(\) AS uid[[:space:]]*\)','auth.uid()','g') IS DISTINCT FROM t.baseline
  OR strpos(regexp_replace(p.qual,'[[:space:]]+',' ','g'),'SELECT auth.uid() AS uid')=0
 THEN RAISE EXCEPTION 'ERP006_RLS_POLICY_DRIFT: %', t.policy; END IF;
 END LOOP;
END
$verify$;

DO $verify_index$
BEGIN
 IF pg_catalog.pg_get_indexdef(to_regclass('public.erp006_inventory_unit_recipes_raw_idx')) IS DISTINCT FROM
 'CREATE INDEX erp006_inventory_unit_recipes_raw_idx ON public.inventory_unit_recipes USING btree (raw_material_id)'
 THEN RAISE EXCEPTION 'ERP006_REVERSE_INDEX_DRIFT'; END IF;
END
$verify_index$;
ALTER POLICY auth_select_roles ON public.roles USING (auth.uid() IS NOT NULL);
ALTER POLICY organization_members_select ON public.organization_members USING (user_id = auth.uid() OR public.is_pos_admin());
ALTER POLICY organizations_select ON public.organizations USING (public.is_pos_admin() OR EXISTS (SELECT 1 FROM public.organization_members om WHERE om.organization_id = organizations.id AND om.user_id = auth.uid() AND om.is_active));
DROP INDEX public.erp006_inventory_unit_recipes_raw_idx;
