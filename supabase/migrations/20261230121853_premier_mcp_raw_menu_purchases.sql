-- Extend the two existing fixed, authenticated gateways only. No new public
-- RPC, role grant, RLS policy, historical update or direct inventory write.
-- The existing actor/branch checks, operation ledger and audit remain the
-- outer boundary for these narrowly scoped business functions.
BEGIN;

CREATE FUNCTION private.premier_mcp_catalog_permissions(p_tool text)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT CASE p_tool
   WHEN 'create_menu_product' THEN public.can_permission('recipes.manage') AND public.can_permission('raw_materials.view')
   WHEN 'replace_menu_recipe' THEN public.can_permission('recipes.manage') AND public.can_permission('raw_materials.view')
   WHEN 'get_menu_recipe' THEN public.can_permission('products.view') AND public.can_permission('raw_materials.view')
   WHEN 'create_purchase_with_raw_materials' THEN public.can_permission('raw_materials.view')
   ELSE true END
$$;
REVOKE ALL ON FUNCTION private.premier_mcp_catalog_permissions(text) FROM PUBLIC,anon,authenticated,premier_mcp_agent,premier_mcp_reader;

CREATE FUNCTION private.premier_mcp_catalog_modules(p_tool text,p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT CASE
   WHEN p_tool IN ('create_menu_product','replace_menu_recipe','get_menu_recipe')
     THEN (SELECT count(DISTINCT feature_key)=2 FROM public.get_organization_module_catalog(p_org)
           WHERE enabled AND feature_key IN ('inventory','recipes'))
   WHEN p_tool='create_purchase_with_raw_materials'
     THEN EXISTS(SELECT 1 FROM public.get_organization_module_catalog(p_org) WHERE enabled AND feature_key='inventory')
   ELSE true END
$$;
REVOKE ALL ON FUNCTION private.premier_mcp_catalog_modules(text,uuid) FROM PUBLIC,anon,authenticated,premier_mcp_agent,premier_mcp_reader;

-- Invoker rights: reachable only inside the already-authorized writer.
-- Explicit same-branch predicates are required even for super admins.
CREATE FUNCTION private.premier_mcp_catalog_write(p_tool text,p_branch uuid,p_args jsonb,p_operation uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  v_result jsonb; v_item jsonb; v_items jsonb:='[]'; v_id uuid; v_unit uuid;
  v_product public.products%ROWTYPE; v_recipe public.recipes%ROWTYPE;
  v_category uuid; v_warehouse uuid; v_supplier uuid;
  v_qty numeric; v_cost numeric; v_waste numeric; v_subtotal numeric:=0;
  v_tax numeric; v_discount numeric; v_due numeric; v_number text;
  v_raw boolean:=false; v_norm jsonb; v_recipe_id uuid; v_label text;
BEGIN
  IF p_tool='create_raw_material' THEN
    IF p_args-ARRAY['code','name','unit_id','category','description','min_stock']<>'{}'::jsonb
       OR jsonb_typeof(p_args->'code') IS DISTINCT FROM 'string'
       OR jsonb_typeof(p_args->'name') IS DISTINCT FROM 'string'
       OR jsonb_typeof(p_args->'unit_id') IS DISTINCT FROM 'string'
       OR length(trim(p_args->>'code')) NOT BETWEEN 1 AND 100
       OR length(trim(p_args->>'name')) NOT BETWEEN 1 AND 200
       OR (p_args?'category' AND (jsonb_typeof(p_args->'category') IS DISTINCT FROM 'string' OR length(p_args->>'category')>200))
       OR (p_args?'description' AND (jsonb_typeof(p_args->'description') IS DISTINCT FROM 'string' OR length(p_args->>'description')>500))
       OR (p_args?'min_stock' AND jsonb_typeof(p_args->'min_stock') IS DISTINCT FROM 'number')
       OR coalesce((p_args->>'min_stock')::numeric,0) NOT BETWEEN 0 AND 100000000
       OR coalesce((p_args->>'min_stock')::numeric,0)<>round(coalesce((p_args->>'min_stock')::numeric,0),4) THEN
      RETURN jsonb_build_object('success',false,'error','INVALID_RAW_MATERIAL');
    END IF;
    v_unit:=(p_args->>'unit_id')::uuid;
    PERFORM 1 FROM public.measurement_units WHERE id=v_unit AND is_active FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','UNIT_NOT_AVAILABLE'); END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mcp-raw-code:'||p_branch::text||':'||lower(trim(p_args->>'code')),0));
    IF EXISTS(SELECT 1 FROM public.raw_materials WHERE branch_id=p_branch AND lower(code)=lower(trim(p_args->>'code'))) THEN
      RETURN jsonb_build_object('success',false,'error','RAW_MATERIAL_EXISTS');
    END IF;
    v_result:=public.create_raw_material(p_code=>p_args->>'code',p_name=>p_args->>'name',p_unit_id=>v_unit,p_branch_id=>p_branch,
      p_category=>p_args->>'category',p_min_stock=>coalesce((p_args->>'min_stock')::numeric,0),
      p_default_cost=>0,p_description=>p_args->>'description',p_is_active=>true);
    IF v_result->>'success'='true' AND NOT EXISTS(SELECT 1 FROM public.raw_materials
      WHERE id=(v_result->>'raw_material_id')::uuid AND branch_id=p_branch AND unit_id=v_unit AND is_active) THEN
      RAISE EXCEPTION 'MCP_RAW_CREATE_UNCONFIRMED';
    END IF;
    RETURN v_result;
  END IF;

  IF p_tool IN ('create_menu_product','replace_menu_recipe') THEN
    IF jsonb_typeof(p_args->'items') IS DISTINCT FROM 'array' THEN
      RETURN jsonb_build_object('success',false,'error','INVALID_RECIPE_ITEMS');
    END IF;
    IF jsonb_array_length(p_args->'items') NOT BETWEEN 1 AND 50 THEN
      RETURN jsonb_build_object('success',false,'error','INVALID_RECIPE_ITEMS');
    END IF;
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_args->'items') LOOP
      IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' OR v_item-ARRAY['raw_material_id','unit_id','quantity','wastage_percent']<>'{}'::jsonb
        OR jsonb_typeof(v_item->'raw_material_id') IS DISTINCT FROM 'string'
        OR jsonb_typeof(v_item->'unit_id') IS DISTINCT FROM 'string'
        OR jsonb_typeof(v_item->'quantity') IS DISTINCT FROM 'number'
        OR jsonb_typeof(v_item->'wastage_percent') IS DISTINCT FROM 'number' THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_RECIPE_ITEMS'); END IF;
      v_id:=(v_item->>'raw_material_id')::uuid; v_unit:=(v_item->>'unit_id')::uuid;
      v_qty:=(v_item->>'quantity')::numeric; v_waste:=(v_item->>'wastage_percent')::numeric;
      IF v_qty<=0 OR v_qty>100000 OR v_qty<>round(v_qty,4) OR v_waste NOT BETWEEN 0 AND 100 OR v_waste<>round(v_waste,2)
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(v_items) x WHERE x->>'raw_material_id'=v_id::text) THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_RECIPE_QUANTITY_OR_DUPLICATE'); END IF;
      PERFORM 1 FROM public.raw_materials m JOIN public.measurement_units u ON u.id=m.unit_id AND u.is_active
      WHERE m.id=v_id AND m.branch_id=p_branch AND m.is_active AND m.unit_id=v_unit FOR SHARE OF m,u;
      IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','MATERIAL_OR_UNIT_NOT_ALLOWED'); END IF;
      v_items:=v_items||jsonb_build_array(jsonb_build_object('raw_material_id',v_id,'quantity',v_qty,'wastage_percent',v_waste));
    END LOOP;
    IF p_tool='create_menu_product' THEN
      IF p_args-ARRAY['name','name_en','sku','barcode','category_id','sale_price','items']<>'{}'::jsonb
        OR jsonb_typeof(p_args->'name') IS DISTINCT FROM 'string' OR length(trim(p_args->>'name')) NOT BETWEEN 1 AND 200
        OR jsonb_typeof(p_args->'sku') IS DISTINCT FROM 'string' OR length(trim(p_args->>'sku')) NOT BETWEEN 1 AND 100
        OR jsonb_typeof(p_args->'category_id') IS DISTINCT FROM 'string'
        OR jsonb_typeof(p_args->'sale_price') IS DISTINCT FROM 'number'
        OR (p_args->>'sale_price')::numeric NOT BETWEEN 0 AND 100000000
        OR (p_args->>'sale_price')::numeric<>round((p_args->>'sale_price')::numeric,2)
        OR (p_args?'name_en' AND (jsonb_typeof(p_args->'name_en') IS DISTINCT FROM 'string' OR length(p_args->>'name_en')>200))
        OR (p_args?'barcode' AND (jsonb_typeof(p_args->'barcode') IS DISTINCT FROM 'string' OR length(p_args->>'barcode')>100)) THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_MENU_PRODUCT');
      END IF;
      v_category:=(p_args->>'category_id')::uuid;
      PERFORM 1 FROM public.categories WHERE id=v_category AND branch_id=p_branch FOR SHARE;
      IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','CATEGORY_NOT_ALLOWED'); END IF;
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mcp-sku:'||p_branch::text||':'||lower(trim(p_args->>'sku')),0));
      IF EXISTS(SELECT 1 FROM public.products WHERE branch_id=p_branch AND lower(sku)=lower(trim(p_args->>'sku'))) THEN
        RETURN jsonb_build_object('success',false,'error','SKU_EXISTS'); END IF;
      IF nullif(trim(p_args->>'barcode'),'') IS NOT NULL THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mcp-barcode:'||p_branch::text||':'||trim(p_args->>'barcode'),0));
        IF EXISTS(SELECT 1 FROM public.products WHERE branch_id=p_branch AND barcode=trim(p_args->>'barcode')) THEN
          RETURN jsonb_build_object('success',false,'error','BARCODE_EXISTS'); END IF;
      END IF;
      BEGIN
        v_result:=public.create_product_operational(jsonb_build_object(
          'p_name',trim(p_args->>'name'),'p_name_en',p_args->>'name_en','p_branch_id',p_branch,
          'p_category_id',v_category,'p_sku',trim(p_args->>'sku'),'p_barcode',p_args->>'barcode',
          'p_sale_price',(p_args->>'sale_price')::numeric,'p_cost_price',0,'p_is_active',true),v_items);
        IF v_result->>'success' IS DISTINCT FROM 'true' OR v_result->>'product_id' IS NULL THEN RAISE SQLSTATE 'PZ002'; END IF;
      EXCEPTION WHEN raise_exception OR SQLSTATE 'PZ002' OR unique_violation OR check_violation THEN
        RETURN jsonb_build_object('success',false,'error','MENU_PRODUCT_NOT_SAVED');
      END;
      v_id:=(v_result->>'product_id')::uuid;
    ELSE
      IF p_args-ARRAY['product_id','expected_updated_at','expected_recipe_version','replacement_confirmation','items']<>'{}'::jsonb
        OR jsonb_typeof(p_args->'product_id') IS DISTINCT FROM 'string'
        OR jsonb_typeof(p_args->'expected_updated_at') IS DISTINCT FROM 'string'
        OR jsonb_typeof(p_args->'expected_recipe_version') IS DISTINCT FROM 'number'
        OR (p_args->>'expected_recipe_version')::numeric NOT BETWEEN 0 AND 2147483647
        OR (p_args->>'expected_recipe_version')::numeric<>trunc((p_args->>'expected_recipe_version')::numeric)
        OR p_args->>'replacement_confirmation' IS DISTINCT FROM 'confirmed' THEN
        RETURN jsonb_build_object('success',false,'error','RECIPE_REPLACEMENT_CONFIRMATION_REQUIRED'); END IF;
      v_id:=(p_args->>'product_id')::uuid;
      SELECT * INTO v_product FROM public.products WHERE id=v_id AND branch_id=p_branch AND is_active FOR UPDATE;
      IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','PRODUCT_NOT_ALLOWED'); END IF;
      IF v_product.updated_at IS DISTINCT FROM (p_args->>'expected_updated_at')::timestamptz THEN
        RETURN jsonb_build_object('success',false,'error','COMPOSITION_REFRESH_REQUIRED'); END IF;
      IF (SELECT count(*) FROM public.recipes WHERE product_id=v_id AND branch_id=p_branch AND is_active)>1
        OR EXISTS(SELECT 1 FROM public.product_components WHERE product_id=v_id)
        OR EXISTS(SELECT 1 FROM public.recipes WHERE product_id=v_id AND branch_id=p_branch AND NOT is_active) THEN
        RETURN jsonb_build_object('success',false,'error','RECIPE_REQUIRES_MANUAL_REVIEW'); END IF;
      SELECT * INTO v_recipe FROM public.recipes WHERE product_id=v_id AND branch_id=p_branch AND is_active FOR UPDATE;
      IF coalesce(v_recipe.version,0) IS DISTINCT FROM (p_args->>'expected_recipe_version')::int THEN
        RETURN jsonb_build_object('success',false,'error','COMPOSITION_REFRESH_REQUIRED'); END IF;
      BEGIN
        v_result:=public.edit_product_operational_composition(v_id,p_branch,v_recipe.version,NULL,'{}'::jsonb,NULL,v_items,NULL,NULL,NULL);
        IF v_result->>'success' IS DISTINCT FROM 'true' THEN RAISE SQLSTATE 'PZ002'; END IF;
      EXCEPTION WHEN raise_exception OR SQLSTATE 'PZ002' OR unique_violation OR check_violation THEN
        RETURN jsonb_build_object('success',false,'error','RECIPE_NOT_SAVED');
      END;
    END IF;
    SELECT id INTO STRICT v_recipe_id FROM public.recipes WHERE product_id=v_id AND branch_id=p_branch AND is_active;
    IF NOT EXISTS(SELECT 1 FROM public.products WHERE id=v_id AND branch_id=p_branch AND product_type='manufactured' AND is_active)
      OR (SELECT count(*) FROM public.recipe_items WHERE recipe_id=v_recipe_id)<>jsonb_array_length(v_items)
      OR EXISTS(SELECT 1 FROM jsonb_to_recordset(v_items) i(raw_material_id uuid,quantity numeric,wastage_percent numeric)
        WHERE NOT EXISTS(SELECT 1 FROM public.recipe_items r WHERE r.recipe_id=v_recipe_id AND r.raw_material_id=i.raw_material_id
          AND r.quantity=i.quantity AND r.wastage_percent=i.wastage_percent)) THEN
      RAISE EXCEPTION 'MCP_MENU_RECIPE_UNCONFIRMED';
    END IF;
    PERFORM public.log_audit_action(p_branch,CASE WHEN p_tool='create_menu_product' THEN 'create' ELSE 'update' END,'recipes',v_recipe_id,
      jsonb_build_object('source','premier_mcp_catalog','operation_id',p_operation,'product_id',v_id));
    RETURN jsonb_build_object('success',true,'product_id',v_id,'recipe_id',v_recipe_id,
      'recipe_version',(SELECT version FROM public.recipes WHERE id=v_recipe_id),'items_count',jsonb_array_length(v_items));
  END IF;

  IF p_tool='create_purchase_with_raw_materials' THEN
    IF p_args-ARRAY['supplier_id','warehouse_id','payment_method','tax_amount','discount_amount','expected_total','items']<>'{}'::jsonb
      OR jsonb_typeof(p_args->'supplier_id') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_args->'warehouse_id') IS DISTINCT FROM 'string'
      OR coalesce(p_args->>'payment_method','') NOT IN ('cash','credit')
      OR jsonb_typeof(p_args->'expected_total') IS DISTINCT FROM 'number'
      OR (p_args?'tax_amount' AND jsonb_typeof(p_args->'tax_amount') IS DISTINCT FROM 'number')
      OR (p_args?'discount_amount' AND jsonb_typeof(p_args->'discount_amount') IS DISTINCT FROM 'number')
      OR jsonb_typeof(p_args->'items') IS DISTINCT FROM 'array' THEN
      RETURN jsonb_build_object('success',false,'error','INVALID_PURCHASE'); END IF;
    IF jsonb_array_length(p_args->'items') NOT BETWEEN 1 AND 50 THEN
      RETURN jsonb_build_object('success',false,'error','INVALID_PURCHASE'); END IF;
    v_supplier:=(p_args->>'supplier_id')::uuid; v_warehouse:=(p_args->>'warehouse_id')::uuid;
    PERFORM 1 FROM public.suppliers WHERE id=v_supplier AND branch_id=p_branch FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','PURCHASE_SCOPE_INVALID'); END IF;
    PERFORM 1 FROM public.warehouses WHERE id=v_warehouse AND branch_id=p_branch AND is_active FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','PURCHASE_SCOPE_INVALID'); END IF;
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_args->'items') LOOP
      IF jsonb_typeof(v_item) IS DISTINCT FROM 'object'
        OR v_item-ARRAY['kind','item_id','stock_unit_id','unit_name','quantity','unit_cost']<>'{}'::jsonb
        OR jsonb_typeof(v_item->'item_id') IS DISTINCT FROM 'string'
        OR jsonb_typeof(v_item->'unit_name') IS DISTINCT FROM 'string'
        OR length(trim(v_item->>'unit_name')) NOT BETWEEN 1 AND 100
        OR jsonb_typeof(v_item->'quantity') IS DISTINCT FROM 'number'
        OR jsonb_typeof(v_item->'unit_cost') IS DISTINCT FROM 'number' THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_PURCHASE_ITEM'); END IF;
      v_qty:=(v_item->>'quantity')::numeric; v_cost:=(v_item->>'unit_cost')::numeric;
      v_id:=(v_item->>'item_id')::uuid; v_label:=trim(v_item->>'unit_name');
      IF v_qty<=0 OR v_qty>100000 OR v_qty<>round(v_qty,4) OR v_cost NOT BETWEEN 0 AND 100000000 OR v_cost<>round(v_cost,2) THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_PURCHASE_QUANTITY_OR_COST'); END IF;
      IF v_item->>'kind'='raw' THEN
        v_raw:=true;
        IF jsonb_typeof(v_item->'stock_unit_id') IS DISTINCT FROM 'string' THEN RETURN jsonb_build_object('success',false,'error','RAW_STOCK_UNIT_REQUIRED'); END IF;
        v_unit:=(v_item->>'stock_unit_id')::uuid;
        PERFORM 1 FROM public.raw_materials m JOIN public.measurement_units u ON m.unit_id=u.id AND u.is_active
          WHERE m.id=v_id AND m.branch_id=p_branch AND m.is_active AND m.unit_id=v_unit FOR SHARE OF m,u;
        IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','MATERIAL_OR_UNIT_NOT_ALLOWED'); END IF;
        v_norm:=public._normalize_raw_purchase_uom(v_id,v_qty,v_cost,v_label);
        IF v_norm->>'success' IS DISTINCT FROM 'true' THEN RETURN v_norm; END IF;
        IF (v_norm->>'stock_quantity')::numeric<=0 OR (v_norm->>'stock_quantity')::numeric<>round((v_norm->>'stock_quantity')::numeric,4) THEN
          RETURN jsonb_build_object('success',false,'error','STOCK_QUANTITY_PRECISION'); END IF;
        v_items:=v_items||jsonb_build_array(jsonb_build_object('raw_material_id',v_id,'unit_name',v_label,'quantity',v_qty,'unit_cost',v_cost));
      ELSIF v_item->>'kind'='product' AND NOT(v_item?'stock_unit_id') AND v_label='piece' THEN
        SELECT * INTO v_product FROM public.products WHERE id=v_id AND branch_id=p_branch AND is_active AND product_type='ready' FOR SHARE;
        IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','PRODUCT_NOT_ALLOWED'); END IF;
        v_items:=v_items||jsonb_build_array(jsonb_build_object('product_id',v_id,'unit_name','piece','quantity',v_qty,'unit_cost',v_cost));
      ELSE RETURN jsonb_build_object('success',false,'error','INVALID_PURCHASE_ITEM_KIND_OR_UNIT'); END IF;
      v_subtotal:=v_subtotal+round(v_qty*v_cost,2);
    END LOOP;
    IF NOT v_raw THEN RETURN jsonb_build_object('success',false,'error','RAW_PURCHASE_LINE_REQUIRED'); END IF;
    v_tax:=coalesce((p_args->>'tax_amount')::numeric,0); v_discount:=coalesce((p_args->>'discount_amount')::numeric,0);
    v_due:=v_subtotal+v_tax-v_discount;
    IF v_tax NOT BETWEEN 0 AND 100000000 OR v_discount NOT BETWEEN 0 AND v_subtotal
      OR v_tax<>round(v_tax,2) OR v_discount<>round(v_discount,2)
      OR v_due NOT BETWEEN 0.01 AND 1000000000 OR (p_args->>'expected_total')::numeric IS DISTINCT FROM v_due THEN
      RETURN jsonb_build_object('success',false,'error','TOTAL_MISMATCH','current_total',v_due); END IF;
    v_result:=public.next_purchase_document_number('purchase'); v_number:=v_result->>'number';
    IF v_result->>'success' IS DISTINCT FROM 'true' OR v_number IS NULL THEN RETURN jsonb_build_object('success',false,'error','NUMBER_UNAVAILABLE'); END IF;
    v_result:=public.guard_purchase_save(p_operation,auth.uid(),p_branch,v_number,'submit',jsonb_build_object(
      'supplier_id',v_supplier,'warehouse_id',v_warehouse,'subtotal',v_subtotal,'discount_amount',v_discount,
      'tax_amount',v_tax,'total',v_due,'paid_amount',CASE WHEN p_args->>'payment_method'='cash' THEN v_due ELSE 0 END,
      'payment_method',p_args->>'payment_method','items',v_items,'notes',NULL));
    IF v_result->>'status'='posted' THEN
      v_id:=(v_result->>'purchase_id')::uuid;
      IF NOT EXISTS(SELECT 1 FROM public.purchases WHERE id=v_id AND branch_id=p_branch AND warehouse_id=v_warehouse AND supplier_id=v_supplier
        AND buyer_id=auth.uid() AND invoice_number=v_number AND subtotal=v_subtotal AND discount_amount=v_discount
        AND tax_amount=v_tax AND total=v_due AND paid_amount=CASE WHEN p_args->>'payment_method'='cash' THEN v_due ELSE 0 END
        AND payment_method=p_args->>'payment_method' AND status='completed')
        OR (SELECT count(*) FROM public.purchase_items WHERE purchase_id=v_id)<>jsonb_array_length(v_items)
        OR EXISTS(
          SELECT i.product_id,i.raw_material_id,i.unit_name,i.quantity,i.unit_cost,round(i.quantity*i.unit_cost,2)
          FROM jsonb_to_recordset(v_items) i(product_id uuid,raw_material_id uuid,unit_name text,quantity numeric,unit_cost numeric)
          EXCEPT ALL
          SELECT j.product_id,j.raw_material_id,j.unit_name,j.quantity,j.unit_cost,j.total
          FROM public.purchase_items j WHERE j.purchase_id=v_id
        ) THEN
        RAISE EXCEPTION 'MCP_RAW_PURCHASE_UNCONFIRMED'; END IF;
    END IF;
    RETURN v_result||jsonb_build_object('success',v_result->>'status'='posted');
  END IF;
  RETURN jsonb_build_object('success',false,'error','UNKNOWN_TOOL');
END $$;
REVOKE ALL ON FUNCTION private.premier_mcp_catalog_write(text,uuid,jsonb,uuid) FROM PUBLIC,anon,authenticated,premier_mcp_agent,premier_mcp_reader;


-- Exact reviewed base from 20261224211851. Abort on unexpected gateway drift.
-- Keep existing ownership, grants, session, branch, replay and RLS semantics.
DO $mcp_catalog_patch$
DECLARE v_def text; v_src text; v_oid regprocedure;
BEGIN
  v_oid:='private.premier_mcp_manifest()'::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO v_src,v_def FROM pg_proc WHERE oid=v_oid;
  IF md5(v_src) IS DISTINCT FROM '0fb064de6781c7a75feb872a07151002' THEN RAISE EXCEPTION 'MCP_CATALOG_GATEWAY_DRIFT: %',v_oid; END IF;
  v_def:=replace(v_def,$old$    ('list_categories','categories.view','catalog',false),$old$,$new$    ('list_categories','categories.view','catalog',false),
    ('list_measurement_units','raw_materials.view','inventory',false),
    ('list_raw_materials','raw_materials.view','inventory',false),
    ('list_raw_stock','raw_materials.view','inventory',false),
    ('get_menu_recipe','recipes.view','catalog',false),
    ('get_purchase','purchases.view','purchases',false),
    ('create_raw_material','raw_materials.manage','inventory',true),
    ('create_menu_product','products.create','catalog',true),
    ('replace_menu_recipe','products.edit','catalog',true),
    ('create_purchase_with_raw_materials','purchases.manage','purchases',true),$new$);
  EXECUTE v_def;
  v_oid:='private.premier_assistant_business_call(text,uuid,jsonb,uuid,boolean,text)'::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO v_src,v_def FROM pg_proc WHERE oid=v_oid;
  IF md5(v_src) IS DISTINCT FROM 'deafd2fe74a1263d61d10890a38dd76f' THEN RAISE EXCEPTION 'MCP_CATALOG_GATEWAY_DRIFT: %',v_oid; END IF;
  v_def:=replace(v_def,$old$WHERE (m.permission IS NOT NULL AND public.can_permission(m.permission))
           OR (m.tool='diagnose_branch' AND profile.role='super_admin') OR (m.tool='search_company_knowledge' AND NOT m.write_action)$old$,$new$WHERE ((m.permission IS NOT NULL AND public.can_permission(m.permission))
           OR (m.tool='diagnose_branch' AND profile.role='super_admin') OR (m.tool='search_company_knowledge' AND NOT m.write_action))
          AND private.premier_mcp_catalog_permissions(m.tool) IS TRUE$new$);
  v_def:=replace(v_def,$old$AND (m.feature IS NULL OR EXISTS(SELECT 1 FROM public.get_organization_module_catalog(branch.organization_id) c WHERE c.feature_key=m.feature AND c.enabled));$old$,$new$AND (m.feature IS NULL OR EXISTS(SELECT 1 FROM public.get_organization_module_catalog(branch.organization_id) c WHERE c.feature_key=m.feature AND c.enabled))
      AND private.premier_mcp_catalog_permissions(m.tool) IS TRUE
      AND private.premier_mcp_catalog_modules(m.tool,branch.organization_id) IS TRUE;$new$);
  v_def:=replace(v_def,$old$  IF p_tool='operation_status' THEN RETURN old.result; END IF;$old$,$new$  IF private.premier_mcp_catalog_permissions(spec.tool) IS NOT TRUE THEN RETURN jsonb_build_object('success',false,'error','NOT_ALLOWED'); END IF;
  IF private.premier_mcp_catalog_modules(spec.tool,branch.organization_id) IS NOT TRUE THEN RETURN jsonb_build_object('success',false,'error','MODULE_UNAVAILABLE'); END IF;
  IF p_tool='operation_status' THEN RETURN old.result; END IF;$new$);
  v_def:=replace(v_def,$old$  CASE p_tool
    WHEN 'open_shift' THEN$old$,$new$  CASE p_tool
    WHEN 'create_raw_material','create_menu_product','replace_menu_recipe','create_purchase_with_raw_materials' THEN
      result:=private.premier_mcp_catalog_write(p_tool,p_branch_id,p_args,p_operation_id);
    WHEN 'open_shift' THEN$new$);
  EXECUTE v_def;
  v_oid:='private.premier_assistant_business_query(text,uuid,jsonb,boolean,text)'::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO v_src,v_def FROM pg_proc WHERE oid=v_oid;
  IF md5(v_src) IS DISTINCT FROM '89464d71f13db08a3d7a033bba2d54bd' THEN RAISE EXCEPTION 'MCP_CATALOG_GATEWAY_DRIFT: %',v_oid; END IF;
  v_def:=replace(v_def,$old$'financial_report','diagnose_branch','search_company_knowledge') THEN$old$,$new$'financial_report','diagnose_branch','search_company_knowledge','list_measurement_units','list_raw_materials','list_raw_stock','get_menu_recipe','get_purchase') THEN$new$);
  v_def:=replace(v_def,$old$    WHEN 'list_stock' THEN$old$,$new$    WHEN 'list_measurement_units' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,code,name,symbol FROM public.measurement_units WHERE is_active
          AND (v_search='' OR strpos(lower(name),lower(v_search))>0 OR lower(code)=lower(v_search))
        ORDER BY name,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_raw_materials' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT m.id,m.code,m.name,m.category,m.unit_id,u.code unit_code,u.name unit_name,u.symbol unit_symbol,
          coalesce(u.is_active,false) unit_active,m.min_stock,m.updated_at
        FROM public.raw_materials m LEFT JOIN public.measurement_units u ON u.id=m.unit_id
        WHERE m.branch_id=p_branch_id AND m.is_active AND
          (v_search='' OR strpos(lower(m.name),lower(v_search))>0 OR lower(m.code)=lower(v_search))
        ORDER BY m.name,m.id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_raw_stock' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT m.id raw_material_id,m.code,m.name,m.unit_id,u.symbol unit_symbol,coalesce(i.quantity,0) quantity
        FROM public.raw_materials m LEFT JOIN public.raw_material_inventory i ON i.raw_material_id=m.id AND i.branch_id=p_branch_id
          LEFT JOIN public.measurement_units u ON u.id=m.unit_id
        WHERE m.branch_id=p_branch_id AND m.is_active AND
          (v_search='' OR strpos(lower(m.name),lower(v_search))>0 OR lower(m.code)=lower(v_search))
        ORDER BY m.name,m.id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'get_menu_recipe' THEN
      SELECT to_jsonb(x) INTO data FROM (SELECT id,name,product_type,updated_at FROM public.products
        WHERE id=(p_args->>'product_id')::uuid AND branch_id=p_branch_id AND is_active) x;
      IF data IS NULL THEN RETURN jsonb_build_object('success',false,'error','PRODUCT_NOT_FOUND'); END IF;
      IF (SELECT count(*) FROM public.recipes WHERE product_id=(p_args->>'product_id')::uuid AND branch_id=p_branch_id AND is_active)>1
        THEN RETURN jsonb_build_object('success',false,'error','RECIPE_REQUIRES_MANUAL_REVIEW'); END IF;
      data:=jsonb_build_object('product',data,'recipe',COALESCE((SELECT to_jsonb(x) FROM (
        SELECT id,version,yield_quantity,name,updated_at FROM public.recipes WHERE product_id=(p_args->>'product_id')::uuid
        AND branch_id=p_branch_id AND is_active) x),jsonb_build_object('version',0,'yield_quantity',1)),
        'items',COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT i.raw_material_id,m.name,m.unit_id,u.symbol unit_symbol,i.quantity,i.wastage_percent
        FROM public.recipe_items i JOIN public.recipes r ON r.id=i.recipe_id
        JOIN public.raw_materials m ON m.id=i.raw_material_id AND m.branch_id=p_branch_id
        LEFT JOIN public.measurement_units u ON u.id=m.unit_id
        WHERE r.product_id=(p_args->>'product_id')::uuid AND r.branch_id=p_branch_id AND r.is_active
        ORDER BY i.raw_material_id,i.id LIMIT 20 OFFSET skip_rows) x),'[]'::jsonb),
        'offset',skip_rows,'total_items',(SELECT count(*) FROM public.recipe_items i JOIN public.recipes r ON r.id=i.recipe_id
          WHERE r.product_id=(p_args->>'product_id')::uuid AND r.branch_id=p_branch_id AND r.is_active),
        'has_group_links',EXISTS(SELECT 1 FROM public.product_unit_links l JOIN public.products p ON p.id=l.product_id
          WHERE p.id=(p_args->>'product_id')::uuid AND p.branch_id=p_branch_id),
        'has_legacy_components',EXISTS(SELECT 1 FROM public.product_components l JOIN public.products p ON p.id=l.product_id
          WHERE p.id=(p_args->>'product_id')::uuid AND p.branch_id=p_branch_id));
    WHEN 'get_purchase' THEN
      SELECT to_jsonb(x) INTO data FROM (SELECT id,invoice_number,supplier_id,warehouse_id,buyer_id,subtotal,discount_amount,
        tax_amount,total,paid_amount,payment_method,status,created_at FROM public.purchases
        WHERE id=(p_args->>'purchase_id')::uuid AND branch_id=p_branch_id) x;
      IF data IS NULL THEN RETURN jsonb_build_object('success',false,'error','PURCHASE_NOT_FOUND'); END IF;
      data:=jsonb_build_object('invoice',data,'items',COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT i.id,i.product_id,i.raw_material_id,i.unit_name,i.quantity,i.unit_cost,i.total
        FROM public.purchase_items i JOIN public.purchases p ON p.id=i.purchase_id
        WHERE p.id=(p_args->>'purchase_id')::uuid AND p.branch_id=p_branch_id ORDER BY i.id LIMIT 20 OFFSET skip_rows
      ) x),'[]'::jsonb),'offset',skip_rows);
    WHEN 'list_stock' THEN$new$);
  EXECUTE v_def;
END
$mcp_catalog_patch$;

DO $mcp_catalog_boundary$
BEGIN
  IF (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='private.premier_assistant_business_query(text,uuid,jsonb,boolean,text)'::regprocedure)<>'premier_mcp_reader'
    OR pg_has_role('premier_mcp_agent','premier_mcp_reader','MEMBER')
    OR has_function_privilege('premier_mcp_agent','private.premier_mcp_catalog_write(text,uuid,jsonb,uuid)','EXECUTE')
    OR has_function_privilege('authenticated','private.premier_mcp_catalog_write(text,uuid,jsonb,uuid)','EXECUTE')
    OR has_function_privilege('premier_mcp_reader','private.premier_mcp_catalog_write(text,uuid,jsonb,uuid)','EXECUTE')
    OR has_table_privilege('premier_mcp_agent','public.raw_materials','SELECT,INSERT,UPDATE,DELETE')
    OR has_table_privilege('premier_mcp_agent','public.recipes','SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'MCP_CATALOG_BOUNDARY_DRIFT';
  END IF;
END
$mcp_catalog_boundary$;
NOTIFY pgrst,'reload schema';
COMMIT;
