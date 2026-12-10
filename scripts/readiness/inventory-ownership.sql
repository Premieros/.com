-- ERP-007 inventory ownership, aggregate-only. No stock or cost mutation.
-- raw_material_inventory is intentionally a branch-level aggregate; the
-- missing warehouse check excludes that source, not warehouse-specific stock.
WITH stock AS (
 SELECT 'inventory' source,branch_id,warehouse_id,product_id item_id,'products' item_source FROM public.inventory
 UNION ALL SELECT 'inventory_batches',branch_id,warehouse_id,product_id,'products' FROM public.inventory_batches
 UNION ALL SELECT 'raw_material_batches',branch_id,warehouse_id,raw_material_id,'raw_materials' FROM public.raw_material_batches
 UNION ALL SELECT 'raw_material_inventory',branch_id,null::uuid,raw_material_id,'raw_materials' FROM public.raw_material_inventory
 UNION ALL SELECT 'inventory_unit_batches',branch_id,warehouse_id,unit_id,'inventory_units' FROM public.inventory_unit_batches
 UNION ALL SELECT 'inventory_unit_entries',branch_id,warehouse_id,unit_id,'inventory_units' FROM public.inventory_unit_entries
 UNION ALL SELECT 'raw_warehouse_balances_v2',branch_id,warehouse_id,raw_material_id,'raw_materials' FROM private.raw_warehouse_balances_v2
 UNION ALL SELECT 'inventory_ledger',branch_id,warehouse_id,coalesce(product_id,raw_material_id),
  CASE WHEN product_id IS NOT NULL THEN 'products' ELSE 'raw_materials' END FROM public.inventory_ledger
), items AS (
 SELECT 'products' item_source,id,branch_id FROM public.products
 UNION ALL SELECT 'raw_materials',id,branch_id FROM public.raw_materials
 UNION ALL SELECT 'inventory_units',id,branch_id FROM public.inventory_units
), compared AS (
 SELECT s.source,s.warehouse_id,
  (b.id IS NULL OR b.organization_id IS NULL) branch_missing,
  (i.id IS NULL) item_missing,
  (i.id IS NOT NULL AND i.branch_id IS DISTINCT FROM s.branch_id) item_scope_mismatch,
  (s.warehouse_id IS NOT NULL AND (w.id IS NULL OR w.branch_id IS DISTINCT FROM s.branch_id)) warehouse_scope_mismatch
 FROM stock s LEFT JOIN public.branches b ON b.id=s.branch_id
 LEFT JOIN items i ON i.item_source=s.item_source AND i.id=s.item_id
 LEFT JOIN public.warehouses w ON w.id=s.warehouse_id
)
SELECT count(*) stock_rows,
 count(*) FILTER(WHERE branch_missing) missing_branch_or_org,
 count(*) FILTER(WHERE item_missing) missing_items,
 count(*) FILTER(WHERE item_scope_mismatch) item_scope_mismatches,
 count(*) FILTER(WHERE warehouse_scope_mismatch) warehouse_scope_mismatches,
 count(*) FILTER(WHERE warehouse_id IS NULL AND source<>'raw_material_inventory') missing_warehouse,
 (SELECT count(*) FROM public.inventory_ledger WHERE (product_id IS NULL)=(raw_material_id IS NULL)) ambiguous_ledger_items
FROM compared;
