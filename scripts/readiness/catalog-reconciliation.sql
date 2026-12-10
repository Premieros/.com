-- ERP-007 aggregate-only reconciliation of the legacy write model and its
-- synchronized catalog projection. No row identifiers in the result.
WITH legacy AS (
 SELECT 'products'::text source_table,id source_id,branch_id,
  CASE WHEN product_type='manufactured' THEN 'FINISHED_GOOD' ELSE 'RETAIL_ITEM' END item_type,
  nullif(sku,'') code,nullif(sku,'') sku,nullif(barcode,'') barcode,name,name_en,
  null::uuid base_uom_id,is_active,min_stock,max_stock,reorder_point
 FROM public.products
 UNION ALL
 SELECT 'raw_materials',id,branch_id,'RAW_MATERIAL',nullif(code,''),null,null,name,null,
  unit_id,is_active,min_stock,0,0 FROM public.raw_materials
 UNION ALL
 SELECT 'inventory_units',id,branch_id,'SEMI_FINISHED',nullif(code,''),nullif(sku,''),nullif(barcode,''),name,name_en,
  null::uuid,is_active,min_stock,max_stock,reorder_point FROM public.inventory_units
), compared AS (
 SELECT l.source_table,l.source_id,l.branch_id,k.item_id,i.id actual_item,s.id actual_site,
  (b.organization_id IS NULL OR i.organization_id IS DISTINCT FROM b.organization_id) scope_mismatch,
  i.item_type IS DISTINCT FROM l.item_type type_mismatch,
  (i.code,i.sku,i.barcode,i.name,i.name_en,i.base_uom_id,i.is_active)
    IS DISTINCT FROM (l.code,l.sku,l.barcode,l.name,l.name_en,l.base_uom_id,l.is_active) item_mismatch,
  (s.is_active,s.min_stock,s.max_stock,s.reorder_point)
    IS DISTINCT FROM (l.is_active,l.min_stock,l.max_stock,l.reorder_point) site_mismatch
 FROM legacy l
 LEFT JOIN public.branches b ON b.id=l.branch_id
 LEFT JOIN private.item_legacy_links k ON k.source_table=l.source_table AND k.source_id=l.source_id
 LEFT JOIN public.items i ON i.id=k.item_id
 LEFT JOIN public.item_sites s ON s.item_id=i.id AND s.branch_id=l.branch_id
)
SELECT
 (SELECT count(*) FROM legacy) legacy_rows,
 (SELECT count(*) FROM public.items) canonical_items,
 (SELECT count(*) FROM public.item_sites) canonical_sites,
 (SELECT count(*) FROM compared WHERE item_id IS NULL) missing_links,
 (SELECT count(*) FROM compared WHERE item_id IS NOT NULL AND actual_item IS NULL) missing_items,
 (SELECT count(*) FROM compared WHERE actual_item IS NOT NULL AND actual_site IS NULL) missing_sites,
 (SELECT count(*) FROM compared WHERE actual_item IS NOT NULL AND scope_mismatch) scope_mismatches,
 (SELECT count(*) FROM compared WHERE actual_item IS NOT NULL AND type_mismatch) type_mismatches,
 (SELECT count(*) FROM compared WHERE actual_item IS NOT NULL AND item_mismatch) item_field_mismatches,
 (SELECT count(*) FROM compared WHERE actual_site IS NOT NULL AND site_mismatch) site_field_mismatches,
 (SELECT count(*) FROM private.item_legacy_links k LEFT JOIN legacy l
  ON l.source_table=k.source_table AND l.source_id=k.source_id WHERE l.source_id IS NULL) orphan_links,
 (SELECT count(*) FROM public.items i LEFT JOIN private.item_legacy_links k ON k.item_id=i.id
  WHERE k.item_id IS NULL) unlinked_items,
 (SELECT count(*) FROM public.item_sites s JOIN private.item_legacy_links k ON k.item_id=s.item_id
  JOIN legacy l ON l.source_table=k.source_table AND l.source_id=k.source_id
  WHERE s.branch_id IS DISTINCT FROM l.branch_id) extra_sites,
 (SELECT count(*) FROM (SELECT item_id FROM private.item_legacy_links GROUP BY item_id HAVING count(*)>1) d) multi_source_items,
 (SELECT count(*) FROM (SELECT source_table,source_id FROM private.item_legacy_links GROUP BY 1,2 HAVING count(*)>1) d) duplicate_source_links,
 (SELECT count(*) FROM (SELECT item_id,branch_id FROM public.item_sites GROUP BY 1,2 HAVING count(*)>1) d) duplicate_site_keys;
