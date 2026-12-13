-- Preview and apply selected component rows in one guarded transaction.
-- No table/policy changes, no data backfill, no service-role execution grant.
CREATE OR REPLACE FUNCTION public.copy_product_components(
  p_branch_id uuid, p_source_id uuid, p_target_id uuid,
  p_selection jsonb, p_expected_preview jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $copy$
DECLARE
  v_apply boolean := p_expected_preview IS NOT NULL;
  v_product public.products%ROWTYPE;
  v_recipe public.recipes%ROWTYPE;
  v_snapshot jsonb;
  v_source jsonb;
  v_target jsonb;
  v_row jsonb;
  v_old jsonb;
  v_entry jsonb;
  v_key text;
  v_kind text;
  v_ref uuid;
  v_row_id uuid;
  v_recipe_id uuid;
  v_source_yield numeric;
  v_target_yield numeric;
  v_qty numeric;
  v_waste numeric;
  v_changes jsonb := '[]'::jsonb;
  v_proof jsonb;
  v_rows jsonb;
  v_changed integer := 0;
  v_written integer;
  v_raw_changed boolean := false;
BEGIN
  IF auth.uid() IS NULL OR public.can_permission('products.view') IS NOT TRUE
    OR public.can_permission('products.edit') IS NOT TRUE
    OR public.user_may_access_branch(p_branch_id) IS NOT TRUE
  THEN RAISE EXCEPTION 'COMPONENT_COPY_DENIED'; END IF;
  IF p_source_id IS NULL OR p_target_id = p_source_id
    OR (p_target_id IS NULL AND (v_apply OR p_selection IS NOT NULL))
  THEN RAISE EXCEPTION 'INVALID_COMPONENT_COPY_PRODUCTS'; END IF;
  IF p_target_id IS NOT NULL THEN
    IF jsonb_typeof(p_selection) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_COMPONENT_SELECTION'; END IF;
    IF jsonb_array_length(p_selection) NOT BETWEEN 1 AND 200
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_selection) AS s(k)
        WHERE jsonb_typeof(k) <> 'string' OR (k #>> '{}') !~ '^(raw|group|product):[0-9a-f-]{36}$')
      OR (SELECT count(DISTINCT k) FROM jsonb_array_elements(p_selection) AS s(k)) <> jsonb_array_length(p_selection)
    THEN RAISE EXCEPTION 'INVALID_COMPONENT_SELECTION'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_selection) AS s(k) WHERE k LIKE 'raw:%')
      AND public.can_permission('recipes.manage') IS NOT TRUE THEN RAISE EXCEPTION 'COMPONENT_COPY_RECIPE_DENIED'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_selection) AS s(k) WHERE k LIKE 'group:%')
      AND public.is_pos_admin() IS NOT TRUE THEN RAISE EXCEPTION 'COMPONENT_COPY_GROUP_DENIED'; END IF;
  END IF;

  IF v_apply THEN
    -- Match the lock order of existing legacy composition editors, then
    -- check both preview snapshots while holding product and component locks.
    PERFORM pg_advisory_xact_lock(hashtextextended('legacy-bom:' || p_branch_id::text, 0));
    PERFORM 1 FROM public.products WHERE branch_id = p_branch_id
      AND id IN (p_source_id, p_target_id) ORDER BY id FOR UPDATE;
    PERFORM 1 FROM public.recipes WHERE branch_id = p_branch_id
      AND product_id IN (p_source_id, p_target_id) ORDER BY id FOR UPDATE;
    PERFORM 1 FROM public.product_components WHERE product_id IN (p_source_id, p_target_id) ORDER BY id FOR UPDATE;
    PERFORM 1 FROM public.product_unit_links WHERE product_id IN (p_source_id, p_target_id) ORDER BY id FOR UPDATE;
    PERFORM 1 FROM public.recipe_items WHERE recipe_id IN (
      SELECT id FROM public.recipes WHERE branch_id = p_branch_id AND product_id IN (p_source_id, p_target_id) AND is_active
    ) ORDER BY id FOR UPDATE;
    PERFORM 1 FROM public.raw_materials WHERE branch_id = p_branch_id AND id IN (
      SELECT ri.raw_material_id FROM public.recipe_items ri JOIN public.recipes r ON r.id = ri.recipe_id
      WHERE r.branch_id = p_branch_id AND r.product_id IN (p_source_id, p_target_id) AND r.is_active
    ) ORDER BY id FOR SHARE;
    PERFORM 1 FROM public.inventory_units WHERE branch_id = p_branch_id AND id IN (
      SELECT unit_id FROM public.product_unit_links WHERE product_id IN (p_source_id, p_target_id)
    ) ORDER BY id FOR SHARE;
    PERFORM 1 FROM public.products WHERE branch_id = p_branch_id AND id IN (
      SELECT component_product_id FROM public.product_components WHERE product_id IN (p_source_id, p_target_id)
    ) ORDER BY id FOR SHARE;
  END IF;

  FOR v_product IN SELECT * FROM public.products WHERE branch_id = p_branch_id
    AND id IN (p_source_id, p_target_id) AND is_active ORDER BY id
  LOOP
    IF (SELECT count(*) FROM public.recipes WHERE product_id=v_product.id AND branch_id=p_branch_id AND is_active)>1
    THEN RAISE EXCEPTION 'COMPONENT_COPY_MULTIPLE_RECIPES'; END IF;
    SELECT * INTO v_recipe FROM public.recipes WHERE product_id=v_product.id AND branch_id=p_branch_id AND is_active;
    -- Build deterministic per-product snapshots, including the row identities.
    SELECT coalesce(jsonb_agg(to_jsonb(row_data) ORDER BY row_data.key,row_data.row_id),'[]'::jsonb)
      INTO v_rows FROM (
        SELECT 'raw:'||i.raw_material_id::text AS key, 'raw'::text AS kind, i.id AS row_id, i.raw_material_id AS ref_id,
          coalesce(m.name,i.raw_material_id::text) AS name, i.quantity, i.wastage_percent,
          coalesce(u.symbol,u.name,'') AS unit_name, m.unit_id AS unit_id,
          coalesce(m.is_active AND m.unit_id IS NOT NULL,false) AS available
        FROM public.recipe_items i
        LEFT JOIN public.raw_materials m ON m.id=i.raw_material_id AND m.branch_id=p_branch_id
        LEFT JOIN public.measurement_units u ON u.id=m.unit_id WHERE i.recipe_id=v_recipe.id
        UNION ALL
        SELECT 'group:'||l.unit_id::text,'group',l.id,l.unit_id,coalesce(u.name,l.unit_id::text),l.quantity,0,'',l.unit_id,
          coalesce(u.is_active AND u.unit_type='manufactured',false)
        FROM public.product_unit_links l LEFT JOIN public.inventory_units u ON u.id=l.unit_id AND u.branch_id=p_branch_id
        WHERE l.product_id=v_product.id
        UNION ALL
        SELECT 'product:'||c.component_product_id::text,'product',c.id,c.component_product_id,
          coalesce(p.name,c.component_product_id::text),c.quantity,0,'',NULL::uuid,coalesce(p.is_active,false)
        FROM public.product_components c LEFT JOIN public.products p ON p.id=c.component_product_id AND p.branch_id=p_branch_id
        WHERE c.product_id=v_product.id
      ) row_data;
    IF (SELECT count(DISTINCT r->>'key') FROM jsonb_array_elements(v_rows) r) <> jsonb_array_length(v_rows)
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) r
        WHERE (r->>'quantity')::numeric <= 0 OR r->>'quantity' IN ('NaN','Infinity','-Infinity'))
    THEN RAISE EXCEPTION 'COMPONENT_COPY_AMBIGUOUS_COMPOSITION'; END IF;
    IF v_recipe.id IS NOT NULL AND
      (v_recipe.yield_quantity <= 0 OR v_recipe.yield_quantity::text IN ('NaN','Infinity','-Infinity'))
    THEN RAISE EXCEPTION 'COMPONENT_COPY_INVALID_YIELD'; END IF;
    v_snapshot := jsonb_build_object('id',v_product.id,'name',v_product.name,'recipe_id',v_recipe.id,
      'recipe_version',v_recipe.version,'yield_quantity',coalesce(v_recipe.yield_quantity,1),'rows',v_rows,
      'inactive_recipe_exists',EXISTS(SELECT 1 FROM public.recipes WHERE product_id=v_product.id AND branch_id=p_branch_id AND NOT is_active));
    IF v_product.id=p_source_id THEN v_source:=v_snapshot; ELSE v_target:=v_snapshot; END IF;
  END LOOP;
  IF v_source IS NULL OR (p_target_id IS NOT NULL AND v_target IS NULL)
  THEN RAISE EXCEPTION 'COMPONENT_COPY_PRODUCT_NOT_AVAILABLE'; END IF;
  IF p_target_id IS NULL THEN RETURN jsonb_build_object('source',v_source); END IF;

  -- Do not mix the historical stock-product BOM with the operational recipe/group BOM.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_selection) s(k) WHERE k LIKE 'product:%')
    AND (v_target->>'recipe_id' IS NOT NULL
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_target->'rows') r WHERE r->>'kind'<>'product')
      OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_selection) s(k) WHERE k NOT LIKE 'product:%'))
  THEN RAISE EXCEPTION 'COMPONENT_COPY_MIXED_LEGACY'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_selection) s(k) WHERE k NOT LIKE 'product:%')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_target->'rows') r WHERE r->>'kind'='product')
  THEN RAISE EXCEPTION 'COMPONENT_COPY_MIXED_LEGACY'; END IF;

  v_source_yield := (v_source->>'yield_quantity')::numeric;
  v_recipe_id := (v_target->>'recipe_id')::uuid;
  IF v_recipe_id IS NULL AND (v_target->>'inactive_recipe_exists')::boolean
    AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_selection) AS s(k) WHERE k LIKE 'raw:%')
  THEN RAISE EXCEPTION 'COMPONENT_COPY_INACTIVE_TARGET_RECIPE'; END IF;
  v_target_yield := CASE WHEN v_recipe_id IS NULL THEN v_source_yield ELSE (v_target->>'yield_quantity')::numeric END;
  FOR v_key IN SELECT k FROM jsonb_array_elements_text(p_selection) AS s(k) ORDER BY k LOOP
    SELECT r INTO v_row FROM jsonb_array_elements(v_source->'rows') r WHERE r->>'key'=v_key;
    IF v_row IS NULL OR (v_row->>'available')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'COMPONENT_COPY_SELECTION_CHANGED'; END IF;
    SELECT r INTO v_old FROM jsonb_array_elements(v_target->'rows') r WHERE r->>'key'=v_key;
    v_kind:=v_row->>'kind';
    v_ref:=(v_row->>'ref_id')::uuid;
    v_qty:=(v_row->>'quantity')::numeric;
    v_waste:=(v_row->>'wastage_percent')::numeric;
    IF v_kind='raw' THEN
      v_qty:=round(v_qty*v_target_yield/v_source_yield,4);
      IF v_qty<=0 OR v_qty>=10000000000 OR v_qty*v_source_yield<>(v_row->>'quantity')::numeric*v_target_yield THEN
        RAISE EXCEPTION 'COMPONENT_COPY_YIELD_PRECISION';
      END IF;
      IF v_old IS NOT NULL THEN v_waste:=(v_old->>'wastage_percent')::numeric; END IF;
      IF v_waste<0 OR v_waste::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'COMPONENT_COPY_AMBIGUOUS_COMPOSITION'; END IF;
    ELSIF v_kind='product' THEN
      IF EXISTS (WITH RECURSIVE reachable(id) AS (
        SELECT v_ref UNION
        SELECT c.component_product_id FROM public.product_components c JOIN reachable r ON r.id=c.product_id
      ) SELECT 1 FROM reachable WHERE id=p_target_id)
      THEN RAISE EXCEPTION 'COMPONENT_COPY_CYCLE'; END IF;
    END IF;
    v_changes:=v_changes || jsonb_build_array(jsonb_build_object(
      'key',v_key,'kind',v_kind,'ref_id',v_ref,'name',v_row->>'name','unit_name',v_row->>'unit_name',
      'old_row_id',v_old->>'row_id','old_quantity',v_old->'quantity','old_wastage_percent',v_old->'wastage_percent',
      'quantity',v_qty,'wastage_percent',v_waste,'operation',
      CASE WHEN v_old IS NULL THEN 'add'
        WHEN (v_old->>'quantity')::numeric=v_qty AND (v_old->>'wastage_percent')::numeric=v_waste THEN 'unchanged'
        ELSE 'replace' END));
  END LOOP;

  v_proof:=jsonb_build_object('branch_id',p_branch_id,'source',v_source,'target',v_target,'changes',v_changes,'target_yield',v_target_yield);
  IF NOT v_apply THEN RETURN jsonb_build_object('source',v_source,'target',v_target,'changes',v_changes,'proof',v_proof); END IF;
  IF v_proof IS DISTINCT FROM p_expected_preview THEN RAISE EXCEPTION 'COMPONENT_COPY_REFRESH_REQUIRED'; END IF;
  FOR v_entry IN SELECT r FROM jsonb_array_elements(v_changes) r WHERE r->>'operation'<>'unchanged' LOOP
    v_kind:=v_entry->>'kind'; v_ref:=(v_entry->>'ref_id')::uuid; v_row_id:=(v_entry->>'old_row_id')::uuid;
    v_qty:=(v_entry->>'quantity')::numeric; v_waste:=(v_entry->>'wastage_percent')::numeric;
    IF v_kind='raw' THEN
      IF v_recipe_id IS NULL THEN
        INSERT INTO public.recipes(product_id,branch_id,name,yield_quantity,is_active)
        VALUES (p_target_id,p_branch_id,(v_target->>'name')||' Components',v_target_yield,true)
        RETURNING id INTO v_recipe_id;
      END IF;
      IF v_row_id IS NULL THEN
        INSERT INTO public.recipe_items(recipe_id,raw_material_id,quantity,wastage_percent)
        VALUES (v_recipe_id,v_ref,v_qty,v_waste);
      ELSE
        UPDATE public.recipe_items SET quantity=v_qty
        WHERE id=v_row_id AND recipe_id=v_recipe_id AND raw_material_id=v_ref;
      END IF;
      GET DIAGNOSTICS v_written=ROW_COUNT;
      v_raw_changed:=true;
    ELSIF v_kind='group' THEN
      IF v_row_id IS NULL THEN
        INSERT INTO public.product_unit_links(product_id,unit_id,quantity) VALUES (p_target_id,v_ref,v_qty);
      ELSE
        UPDATE public.product_unit_links SET quantity=v_qty WHERE id=v_row_id AND product_id=p_target_id AND unit_id=v_ref;
      END IF;
      GET DIAGNOSTICS v_written=ROW_COUNT;
    ELSE
      IF v_row_id IS NULL THEN
        INSERT INTO public.product_components(product_id,component_product_id,quantity) VALUES (p_target_id,v_ref,v_qty);
      ELSE
        UPDATE public.product_components SET quantity=v_qty WHERE id=v_row_id AND product_id=p_target_id AND component_product_id=v_ref;
      END IF;
      GET DIAGNOSTICS v_written=ROW_COUNT;
    END IF;
    IF v_written<>1 THEN RAISE EXCEPTION 'COMPONENT_COPY_NOT_SAVED'; END IF;
    v_changed:=v_changed+1;
  END LOOP;
  IF v_raw_changed AND v_target->>'recipe_id' IS NOT NULL THEN
    UPDATE public.recipes SET version=version+1 WHERE id=v_recipe_id AND branch_id=p_branch_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'COMPONENT_COPY_NOT_SAVED'; END IF;
  END IF;
  IF v_changed>0 THEN
    UPDATE public.products SET product_type='manufactured' WHERE id=p_target_id AND branch_id=p_branch_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'COMPONENT_COPY_NOT_SAVED'; END IF;
    -- Use the caller's existing branch-scoped audit INSERT grant in the
    -- same transaction; the internal log_audit_action is service-role only.
    INSERT INTO public.audit_log(user_id,branch_id,action,entity,entity_id,details)
    VALUES (auth.uid(),p_branch_id,'update','products',p_target_id,
      jsonb_build_object('action','copy_selected_components','source_product_id',p_source_id,'changed_rows',v_changed));
  END IF;
  RETURN jsonb_build_object('success',true,'target_id',p_target_id,'changed_rows',v_changed);
END;
$copy$;
REVOKE ALL ON FUNCTION public.copy_product_components(uuid,uuid,uuid,jsonb,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.copy_product_components(uuid,uuid,uuid,jsonb,jsonb) TO authenticated;
