-- Reverts the routine definitions only. Cannot restore already deleted data.
-- Does not mutate tenant records, privileges, or constraints.
DO $patch$
DECLARE
  p oid := 'private.organization_full_deletion_preflight(uuid)'::regprocedure;
  d oid := 'public.super_admin_delete_organization(uuid,text,text)'::regprocedure;
  before_p text := pg_get_functiondef(p);
  before_d text := pg_get_functiondef(d);
  p_anchor constant text := '  -- Only cross-tenant references block an otherwise complete purge.';
  d_anchor constant text := '  DELETE FROM private.pos_sale_idempotency WHERE branch_id=ANY(v_branches);';
  p_added constant text := $extra$  -- Warehouse balance rows can reference a branch, warehouse and material
  -- independently. Refuse any reference crossing the selected tenant before
  -- deleting anything; never remove a foreign tenant's balance.
  IF EXISTS (
    SELECT 1 FROM private.raw_warehouse_balances_v2 b
    JOIN public.warehouses w ON w.id=b.warehouse_id
    JOIN public.raw_materials r ON r.id=b.raw_material_id
    WHERE (b.branch_id=ANY(v_branches)) IS DISTINCT FROM
          COALESCE(w.branch_id=ANY(v_branches),false)
       OR (b.branch_id=ANY(v_branches)) IS DISTINCT FROM
          COALESCE(r.branch_id=ANY(v_branches),false)
  ) THEN
    v_blockers:=v_blockers||jsonb_build_array('CROSS_ORGANIZATION_RAW_BALANCE_REFERENCE');
  END IF;

$extra$;
  d_added constant text := $extra$
  -- Remove only balance rows whose branch AND both referenced parents belong
  -- to the locked tenant. The existing FKs still reject any late/mixed row.
  DELETE FROM private.raw_warehouse_balances_v2 b
  USING public.warehouses w, public.raw_materials r
  WHERE b.branch_id=ANY(v_branches)
    AND w.id=b.warehouse_id AND w.branch_id=ANY(v_branches)
    AND r.id=b.raw_material_id AND r.branch_id=ANY(v_branches);$extra$;
  next_p text;
  next_d text;
BEGIN
  IF position(p_added||p_anchor IN before_p)=0
     OR position(d_anchor||d_added IN before_d)=0 THEN
    RAISE EXCEPTION 'ORGANIZATION_PURGE_ROLLBACK_BASELINE_DRIFT';
  END IF;
  next_p:=replace(before_p,p_added||p_anchor,p_anchor);
  next_d:=replace(before_d,d_anchor||d_added,d_anchor);
  IF md5(next_p)<>'ede3db85569d54fae953c2d5711a5eb9'
     OR md5(next_d)<>'dea7de9eefd7cc7993896824dfdaf4e1' THEN
    RAISE EXCEPTION 'ORGANIZATION_PURGE_ROLLBACK_BASELINE_DRIFT';
  END IF;
  EXECUTE next_p;
  EXECUTE next_d;
END
$patch$;
