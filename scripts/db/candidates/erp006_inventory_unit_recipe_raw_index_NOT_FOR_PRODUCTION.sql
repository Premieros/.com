-- ERP-006 targeted FK lookup index. NOT FOR PRODUCTION.
-- Rehearse only on disposable CI. No RLS/ACL/FK/data changes or index drops.
-- A production rollout must separately assess write cost and locking.
DO $candidate$
DECLARE
  relation_oid regclass := 'public.inventory_unit_recipes'::regclass;
  raw_att smallint;
BEGIN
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
  ) THEN RETURN; END IF;

  IF to_regclass('public.erp006_inventory_unit_recipes_raw_idx') IS NOT NULL THEN
    RAISE EXCEPTION 'ERP006_RECIPE_RAW_INDEX_NAME_CONFLICT';
  END IF;
  CREATE INDEX erp006_inventory_unit_recipes_raw_idx
    ON public.inventory_unit_recipes USING btree(raw_material_id);
END
$candidate$;
