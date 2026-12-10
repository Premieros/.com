-- ERP-005 conservative legacy bulk-delete guard. NOT FOR PRODUCTION.
-- Do not change ordinary void/refund/reversal or reviewed full-tenant purge.
-- Preserve the existing super-admin/branch checks, ACL and recursive semantics.
-- This is a preflight policy, NOT a concurrency-safe complete deletion protocol.
DO $candidate$
DECLARE
  target regprocedure := 'public.admin_data_delete_section(uuid,text)'::regprocedure;
  original text;
  marker text := '  CASE p_section';
  guard text := $guard$
  IF p_section IS NULL OR p_section NOT IN (
    'catalog','customers','suppliers','sales','orders','purchasing',
    'manufacturing','accounting','shifts','tables','warehouses','expenses','all'
  ) THEN
    RETURN jsonb_build_object('success',false,'error','INVALID_SECTION');
  END IF;
  -- Block ALL legacy bulk sections conservatively when there is financial
  -- or stock history, even if a selected section appears unrelated.
  IF EXISTS (SELECT 1 FROM public.journal_entries WHERE branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.inventory_ledger WHERE branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.inventory WHERE branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.inventory_batches WHERE branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.raw_material_batches WHERE branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.raw_material_inventory WHERE branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.inventory_unit_batches WHERE branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM private.raw_warehouse_balances_v2 WHERE branch_id=p_branch_id)
    OR EXISTS (
      SELECT 1 FROM public.journal_entry_lines l
      JOIN public.customers c ON c.id=l.customer_id WHERE c.branch_id=p_branch_id
    )
    OR EXISTS (
      SELECT 1 FROM public.journal_entry_lines l
      JOIN public.suppliers s ON s.id=l.supplier_id WHERE s.branch_id=p_branch_id
    )
  THEN
    RETURN jsonb_build_object('success',false,'error','BRANCH_HAS_ACCOUNTING_OR_STOCK_HISTORY');
  END IF;
  -- Legacy tables deletes also target the immutable Main Area and canonical
  -- table IDs. Do not bypass their triggers, or delete historical table IDs.
  -- The recursive 'all' path includes tables, so fail before any child write.
  IF p_section IN ('tables','all') THEN
    RETURN jsonb_build_object('success',false,'error','USE_SAFE_FLOOR_PLAN_WORKFLOW');
  END IF;
$guard$;
BEGIN
  original := replace(pg_catalog.pg_get_functiondef(target),chr(13),'');
  IF original IS NULL
    OR (length(original)-length(replace(original,marker,'')))<>length(marker)
    OR position('IF NOT public.is_super_admin()' in original)=0
    OR position('BRANCH_NOT_FOUND' in original)=0
    OR position('BRANCH_HAS_ACCOUNTING_OR_STOCK_HISTORY' in original)>0
    OR position('DELETE FROM public.journal_entry_lines' in original)=0
    OR position('DELETE FROM public.inventory_ledger' in original)=0
    OR position('IF NOT public.is_super_admin()' in original)>=position(marker in original)
    OR position('BRANCH_NOT_FOUND' in original)>=position(marker in original)
  THEN
    RAISE EXCEPTION 'ERP005_ADMIN_DELETE_CANDIDATE_DRIFT';
  END IF;
  EXECUTE replace(original,marker,guard||chr(10)||marker);
END
$candidate$;
