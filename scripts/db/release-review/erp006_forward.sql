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
 OR regexp_replace(p.qual,'[[:space:]]+',' ','g') IS DISTINCT FROM t.baseline
 THEN RAISE EXCEPTION 'ERP006_RLS_POLICY_DRIFT: %', t.policy; END IF;
 END LOOP;
END
$verify$;

DO $candidate$
DECLARE
  relation_oid regclass := 'public.inventory_unit_recipes'::regclass;
  raw_att smallint;
BEGIN
  IF pg_catalog.pg_relation_size(relation_oid) > 8388608 THEN RAISE EXCEPTION 'ERP006_RECIPE_TABLE_SIZE_REVIEW_REQUIRED'; END IF;
  SELECT attnum INTO STRICT raw_att
  FROM pg_catalog.pg_attribute
  WHERE attrelid=relation_oid AND attname='raw_material_id'
    AND atttypid='uuid'::regtype AND NOT attisdropped;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid=relation_oid AND contype='f' AND convalidated
      AND conkey=ARRAY[raw_att] AND confrelid='public.raw_materials'::regclass
  ) THEN RAISE EXCEPTION 'ERP006_RECIPE_RAW_FK_DRIFT'; END IF;

  -- An existing usable full btree with this leading key already covers the
  -- reverse lookup. A partial, invalid or non-leading index does not.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class ic ON ic.oid=i.indexrelid
    JOIN pg_catalog.pg_am am ON am.oid=ic.relam
    WHERE i.indrelid=relation_oid AND i.indisvalid AND i.indisready
      AND i.indislive AND i.indpred IS NULL AND am.amname='btree'
      AND i.indkey[0]=raw_att
  ) THEN RAISE EXCEPTION 'ERP006_RECIPE_RAW_INDEX_ALREADY_COVERED'; END IF;

  IF to_regclass('public.erp006_inventory_unit_recipes_raw_idx') IS NOT NULL THEN
    RAISE EXCEPTION 'ERP006_RECIPE_RAW_INDEX_NAME_CONFLICT';
  END IF;
  CREATE INDEX erp006_inventory_unit_recipes_raw_idx
    ON public.inventory_unit_recipes USING btree(raw_material_id);
END
$candidate$;

ALTER POLICY auth_select_roles ON public.roles USING ((SELECT auth.uid()) IS NOT NULL);
ALTER POLICY organization_members_select ON public.organization_members USING (user_id = (SELECT auth.uid()) OR public.is_pos_admin());
ALTER POLICY organizations_select ON public.organizations USING (public.is_pos_admin() OR EXISTS (SELECT 1 FROM public.organization_members om WHERE om.organization_id = organizations.id AND om.user_id = (SELECT auth.uid()) AND om.is_active));
