-- Premier MCP: permission-checked, individually revocable OAuth links.
-- No service-role token and no arbitrary SQL, table, or RPC passthrough.
CREATE TABLE private.premier_mcp_links (
  actor_id uuid NOT NULL,
  client_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor_id,client_id)
);
CREATE TABLE private.premier_mcp_operations (
  actor_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  tool text NOT NULL,
  request_hash text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor_id,operation_id)
);
CREATE TABLE private.premier_mcp_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid NOT NULL,
  client_id uuid NOT NULL,
  branch_id uuid,
  tool text NOT NULL,
  operation_id uuid,
  outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX premier_mcp_activity_actor_recent ON private.premier_mcp_activity(actor_id, id DESC);
ALTER TABLE private.premier_mcp_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.premier_mcp_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.premier_mcp_activity ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.premier_mcp_links, private.premier_mcp_operations, private.premier_mcp_activity FROM PUBLIC,anon,authenticated;

-- Management is available to the signed-in human, never the OAuth agent.
CREATE FUNCTION public.premier_mcp_connections(p_action text, p_client_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid := auth.uid();
BEGIN
  IF actor IS NULL OR auth.jwt()->>'client_id' IS NOT NULL OR
     NOT EXISTS (SELECT 1 FROM public.users WHERE id=actor AND is_active) THEN
    RETURN jsonb_build_object('success',false,'error','NOT_ALLOWED');
  END IF;
  IF p_action='list' THEN
    RETURN jsonb_build_object('success',true,'connections', COALESCE((
      SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT client_id,enabled,created_at FROM private.premier_mcp_links
        WHERE actor_id=actor ORDER BY created_at DESC LIMIT 100
      ) x),'[]'::jsonb),'activity',COALESCE((
      SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT client_id,branch_id,tool,operation_id,outcome,created_at
        FROM private.premier_mcp_activity WHERE actor_id=actor ORDER BY id DESC LIMIT 50
      ) x),'[]'::jsonb));
  ELSIF p_action='enable' AND p_client_id IS NOT NULL THEN
    INSERT INTO private.premier_mcp_links(actor_id,client_id) VALUES(actor,p_client_id)
    ON CONFLICT(actor_id,client_id) DO UPDATE SET enabled=true;
  ELSIF p_action='disable' AND p_client_id IS NOT NULL THEN
    UPDATE private.premier_mcp_links SET enabled=false WHERE actor_id=actor AND client_id=p_client_id;
  ELSE RETURN jsonb_build_object('success',false,'error','INVALID_REQUEST');
  END IF;
  RETURN jsonb_build_object('success',true);
END $$;
REVOKE ALL ON FUNCTION public.premier_mcp_connections(text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.premier_mcp_connections(text,uuid) TO authenticated;

-- Manifest is used both for discovery and execution. Do not accept caller-provided
-- permission, table/column name, or dynamic SQL.
CREATE FUNCTION private.premier_mcp_manifest()
RETURNS TABLE(tool text, permission text, feature text, write_action boolean)
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  VALUES
    ('list_products','products.view','catalog',false),
    ('list_stock','inventory.view','inventory',false),
    ('list_warehouses','warehouses.view','inventory',false),
    ('list_sales','sales.view','pos',false),
    ('list_purchases','purchases.view','purchases',false),
    ('list_customers','customers.view','customers',false),
    ('list_suppliers','suppliers.view','suppliers',false),
    ('list_shifts','shifts.view','shift_management',false),
    ('list_expenses','expenses.view','expenses',false),
    ('financial_report','reports.financial','advanced_reports',false),
    ('create_product','products.create','catalog',true),
    ('create_sale','pos.payment.take','pos',true),
    ('create_purchase','purchases.manage','purchases',true),
    ('receive_customer_payment','sales.payment.receive','accounting',true),
    ('pay_supplier','procurement.payment.create','accounting',true),
    ('diagnose_branch',NULL,NULL,false)
$$;
REVOKE ALL ON FUNCTION private.premier_mcp_manifest() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.premier_mcp_call(p_tool text, p_branch_id uuid DEFAULT NULL,
  p_args jsonb DEFAULT '{}'::jsonb, p_operation_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid := auth.uid(); client uuid; session_key uuid;
  profile public.users%ROWTYPE; branch public.branches%ROWTYPE;
  spec record; old private.premier_mcp_operations%ROWTYPE;
  result jsonb; data jsonb; h text;
  v_item jsonb; v_items jsonb := '[]'; v_product public.products%ROWTYPE;
  v_qty numeric; v_subtotal numeric := 0; v_due numeric; v_tax numeric; v_number text;
  v_shift uuid; v_warehouse uuid;
BEGIN
  -- PostgREST verifies the signed JWT. A normal web token is not an MCP token.
  -- Re-check session and grant on EACH call; a revoked grant deletes its sessions.
  BEGIN
    client := NULLIF(auth.jwt()->>'client_id','')::uuid;
    session_key := NULLIF(auth.jwt()->>'session_id','')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN jsonb_build_object('success',false,'error','UNAUTHORIZED');
  END;
  IF actor IS NULL OR client IS NULL OR session_key IS NULL OR
    NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id=session_key AND s.user_id=actor AND to_jsonb(s)->>'oauth_client_id'=client::text) THEN
    RETURN jsonb_build_object('success',false,'error','UNAUTHORIZED');
  END IF;
  SELECT * INTO profile FROM public.users WHERE id=actor AND is_active;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','UNAUTHORIZED'); END IF;
  -- Shared row lock serializes calls with a link revocation.
  PERFORM 1 FROM private.premier_mcp_links WHERE actor_id=actor AND client_id=client AND enabled FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','UNAUTHORIZED'); END IF;
  IF jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR length(p_args::text)>32000 THEN
    RETURN jsonb_build_object('success',false,'error','INVALID_REQUEST');
  END IF;
  IF p_tool='context' THEN
    RETURN jsonb_build_object('success',true,'role',profile.role,'advanced',profile.role='super_admin',
      'tools',COALESCE((SELECT jsonb_agg(m.tool ORDER BY m.tool) FROM private.premier_mcp_manifest() m
        WHERE (m.permission IS NOT NULL AND public.can_permission(m.permission))
           OR (m.tool='diagnose_branch' AND profile.role='super_admin')),'[]'::jsonb));
  END IF;
  IF p_tool='list_branches' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
      SELECT id,name FROM public.branches WHERE is_active AND public.user_may_access_branch(id)
      ORDER BY name,id LIMIT 20 OFFSET GREATEST(0,LEAST(10000,COALESCE((p_args->>'offset')::int,0)))
    ) x;
    INSERT INTO private.premier_mcp_activity(actor_id,client_id,tool,outcome) VALUES(actor,client,p_tool,'success');
    RETURN jsonb_build_object('success',true,'rows',data);
  END IF;
  SELECT * INTO spec FROM private.premier_mcp_manifest() m WHERE m.tool=p_tool;
  IF NOT FOUND AND p_tool<>'operation_status' THEN RETURN jsonb_build_object('success',false,'error','UNKNOWN_TOOL'); END IF;
  SELECT * INTO branch FROM public.branches WHERE id=p_branch_id AND is_active;
  IF NOT FOUND OR public.user_may_access_branch(p_branch_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('success',false,'error','BRANCH_NOT_ALLOWED');
  END IF;
  IF p_tool='operation_status' THEN
    SELECT * INTO old FROM private.premier_mcp_operations WHERE actor_id=actor AND operation_id=p_operation_id AND branch_id=p_branch_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','OPERATION_NOT_RECORDED','instruction','Check again if the original request may still be running. Never use a fresh operation ID for the same action.'); END IF;
    SELECT * INTO spec FROM private.premier_mcp_manifest() m WHERE m.tool=old.tool;
  END IF;
  IF spec.permission IS NULL THEN
    IF profile.role IS DISTINCT FROM 'super_admin' THEN RETURN jsonb_build_object('success',false,'error','NOT_ALLOWED'); END IF;
  ELSIF public.can_permission(spec.permission) IS NOT TRUE THEN
    RETURN jsonb_build_object('success',false,'error','NOT_ALLOWED');
  END IF;
  IF spec.feature IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.get_organization_module_catalog(branch.organization_id) c WHERE c.feature_key=spec.feature AND c.enabled
  ) THEN RETURN jsonb_build_object('success',false,'error','MODULE_UNAVAILABLE'); END IF;
  IF p_tool='operation_status' THEN RETURN old.result; END IF;
  IF spec.write_action THEN
    IF p_operation_id IS NULL THEN RETURN jsonb_build_object('success',false,'error','OPERATION_ID_REQUIRED'); END IF;
    h := md5(p_args::text);
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text||':'||p_operation_id::text,6194));
    SELECT * INTO old FROM private.premier_mcp_operations WHERE actor_id=actor AND operation_id=p_operation_id;
    IF FOUND THEN
      IF (old.branch_id,old.tool,old.request_hash) IS DISTINCT FROM (p_branch_id,p_tool,h) THEN
        RETURN jsonb_build_object('success',false,'error','OPERATION_MISMATCH');
      END IF;
      RETURN old.result || jsonb_build_object('replayed',true);
    END IF;
  END IF;
  IF NOT spec.write_action THEN
    INSERT INTO private.premier_mcp_activity(actor_id,client_id,branch_id,tool,outcome)
      VALUES(actor,client,p_branch_id,p_tool,'authorized');
    RETURN jsonb_build_object('success',true,'read_authorized',true);
  END IF;
  CASE p_tool
    WHEN 'create_product' THEN
      IF length(COALESCE(p_args->>'name','')) NOT BETWEEN 1 AND 200 OR
        length(COALESCE(p_args->>'sku','')) NOT BETWEEN 1 AND 100 OR
        COALESCE((p_args->>'sale_price')::numeric,-1)<0 OR
        COALESCE((p_args->>'cost_price')::numeric,0)<0 THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_PRODUCT');
      END IF;
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mcp-sku:'||p_branch_id::text||':'||lower(trim(p_args->>'sku')),0));
      IF EXISTS(SELECT 1 FROM public.products WHERE branch_id=p_branch_id AND lower(sku)=lower(trim(p_args->>'sku'))) THEN
        RETURN jsonb_build_object('success',false,'error','SKU_EXISTS');
      END IF;
      BEGIN
        result := public.create_product(p_name=>p_args->>'name',p_branch_id=>p_branch_id,
          p_sku=>trim(p_args->>'sku'),p_barcode=>p_args->>'barcode',
          p_sale_price=>(p_args->>'sale_price')::numeric,p_cost_price=>COALESCE((p_args->>'cost_price')::numeric,0));
        IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE SQLSTATE 'PZ002'; END IF;
      EXCEPTION WHEN SQLSTATE 'PZ002' THEN
        result := jsonb_build_object('success',false,'error',COALESCE(result->>'error','PRODUCT_NOT_CREATED'));
      END;
    WHEN 'create_sale' THEN
      -- Only straightforward in-store sales with current prices, no arbitrary
      -- discount, tax, credit, order settlement, or substitute warehouse.
      -- An existing shift and canonical stock/financial logic are mandatory.
      v_shift := (p_args->>'shift_id')::uuid; v_warehouse := (p_args->>'warehouse_id')::uuid;
      IF p_args->>'payment_method' IS DISTINCT FROM 'cash' AND p_args->>'payment_method' IS DISTINCT FROM 'card' THEN
        RETURN jsonb_build_object('success',false,'error','PAYMENT_METHOD_NOT_SUPPORTED');
      END IF;
      PERFORM 1 FROM public.shifts WHERE id=v_shift AND branch_id=p_branch_id AND status='open' AND (cashier_id=actor OR profile.role='super_admin') FOR SHARE;
      IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','NO_OPEN_SHIFT'); END IF;
      IF NOT EXISTS(SELECT 1 FROM public.warehouses WHERE id=v_warehouse AND branch_id=p_branch_id AND is_active) THEN
        RETURN jsonb_build_object('success',false,'error','WAREHOUSE_NOT_ALLOWED'); END IF;
      IF jsonb_typeof(p_args->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_args->'items') NOT BETWEEN 1 AND 50 THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_ITEMS'); END IF;
      FOR v_item IN SELECT value FROM jsonb_array_elements(p_args->'items') LOOP
        v_qty := (v_item->>'quantity')::numeric;
        SELECT * INTO v_product FROM public.products WHERE id=(v_item->>'product_id')::uuid AND branch_id=p_branch_id AND is_active AND product_type='ready' FOR SHARE;
        IF NOT FOUND OR v_qty IS NULL OR v_qty<=0 OR v_qty>100000 THEN
          RETURN jsonb_build_object('success',false,'error','INVALID_PRODUCT_OR_QUANTITY'); END IF;
        IF EXISTS(SELECT 1 FROM public.categories c WHERE c.id=v_product.category_id AND c.kitchen_station_id IS NOT NULL) THEN
          RETURN jsonb_build_object('success',false,'error','KITCHEN_ORDER_REQUIRED');
        END IF;
        v_subtotal := v_subtotal+round(v_qty*v_product.sale_price,2);
        v_items := v_items||jsonb_build_array(jsonb_build_object('product_id',v_product.id,'unit_name','piece',
          'quantity',v_qty,'unit_price',v_product.sale_price,'total',round(v_qty*v_product.sale_price,2),
          'discount_amount',0,'bonus_quantity',0));
      END LOOP;
      SELECT CASE WHEN tax_enabled THEN round(v_subtotal*tax_rate/100,2) ELSE 0 END INTO v_tax FROM public._effective_branch_tax(p_branch_id);
      v_tax := COALESCE(v_tax,0); v_due := v_subtotal+v_tax;
      IF (p_args->>'expected_total')::numeric IS DISTINCT FROM v_due OR v_due<=0 THEN
        RETURN jsonb_build_object('success',false,'error','TOTAL_MISMATCH','current_total',v_due);
      END IF;
      BEGIN
        data := public.next_sale_document_number('sale'); v_number := data->>'number';
        IF v_number IS NULL THEN RAISE SQLSTATE 'PZ002'; END IF;
        result := public.process_sale_idempotent(p_client_operation_key=>'mcp:'||p_operation_id::text,
          p_invoice_number=>v_number,p_branch_id=>p_branch_id,p_shift_id=>v_shift,p_warehouse_id=>v_warehouse,
          p_customer_id=>NULL,p_salesperson_id=>actor,p_subtotal=>v_subtotal,p_discount_amount=>0,
          p_discount_type=>'amount',p_tax_amount=>v_tax,p_bonus_amount=>0,p_total=>v_due,
          p_paid_amount=>v_due,p_payment_method=>p_args->>'payment_method',p_status=>'completed',
          p_items=>v_items,p_order_type=>'takeaway',p_table_id=>NULL,p_order_id=>NULL,p_guest_count=>NULL);
        IF result->>'success' IS DISTINCT FROM 'true' OR result->>'sale_id' IS NULL THEN RAISE SQLSTATE 'PZ002'; END IF;
      EXCEPTION WHEN SQLSTATE 'PZ002' THEN
        result := jsonb_build_object('success',false,'error',COALESCE(result->>'error','SALE_NOT_POSTED'));
      END;
    WHEN 'create_purchase' THEN
      v_warehouse := (p_args->>'warehouse_id')::uuid;
      IF NOT EXISTS(SELECT 1 FROM public.warehouses WHERE id=v_warehouse AND branch_id=p_branch_id AND is_active)
        OR NOT EXISTS(SELECT 1 FROM public.suppliers WHERE id=(p_args->>'supplier_id')::uuid AND branch_id=p_branch_id) THEN
        RETURN jsonb_build_object('success',false,'error','PURCHASE_SCOPE_INVALID');
      END IF;
      IF jsonb_typeof(p_args->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_args->'items') NOT BETWEEN 1 AND 50
        OR COALESCE(p_args->>'payment_method','') NOT IN ('cash','credit') THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_PURCHASE_ITEMS_OR_METHOD'); END IF;
      FOR v_item IN SELECT value FROM jsonb_array_elements(p_args->'items') LOOP
        v_qty := (v_item->>'quantity')::numeric;
        SELECT * INTO v_product FROM public.products WHERE id=(v_item->>'product_id')::uuid AND branch_id=p_branch_id AND is_active AND product_type='ready' FOR SHARE;
        IF NOT FOUND OR v_qty IS NULL OR v_qty<=0 OR v_qty>100000 OR
            COALESCE((v_item->>'unit_cost')::numeric,-1)<0 THEN
          RETURN jsonb_build_object('success',false,'error','INVALID_PRODUCT_OR_QUANTITY'); END IF;
        v_subtotal := v_subtotal+round(v_qty*(v_item->>'unit_cost')::numeric,2);
        v_items := v_items||jsonb_build_array(jsonb_build_object('product_id',v_product.id,'unit_name','piece',
          'quantity',v_qty,'unit_cost',(v_item->>'unit_cost')::numeric));
      END LOOP;
      v_tax := COALESCE((p_args->>'tax_amount')::numeric,0);
      v_due := v_subtotal+v_tax;
      IF v_tax<0 OR (p_args->>'expected_total')::numeric IS DISTINCT FROM v_due OR v_due<=0 THEN
        RETURN jsonb_build_object('success',false,'error','TOTAL_MISMATCH','current_total',v_due); END IF;
      data := public.next_purchase_document_number('purchase'); v_number := data->>'number';
      IF v_number IS NULL THEN RETURN jsonb_build_object('success',false,'error','NUMBER_UNAVAILABLE'); END IF;
      result := public.guard_purchase_save(p_operation_id,actor,p_branch_id,v_number,'submit',
        jsonb_build_object('supplier_id',p_args->>'supplier_id','warehouse_id',v_warehouse,
          'subtotal',v_subtotal,'discount_amount',0,'tax_amount',v_tax,'total',v_due,
          'paid_amount',CASE WHEN p_args->>'payment_method'='cash' THEN v_due ELSE 0 END,
          'payment_method',p_args->>'payment_method','items',v_items,'notes',NULL));
      result := result||jsonb_build_object('success',result->>'status'='posted');
    WHEN 'receive_customer_payment','pay_supplier' THEN
      result := public.guard_accounting_payment(p_operation_id,actor,p_branch_id,
        CASE WHEN p_tool='receive_customer_payment' THEN 'ar' ELSE 'ap' END,
        (p_args->>'party_id')::uuid,'submit',jsonb_build_object('amount',(p_args->>'amount')::numeric,
          'method',p_args->>'method','account_id',p_args->>'account_id','invoice_id',p_args->>'invoice_id','notes',NULL));
      result := result||jsonb_build_object('success',result->>'status'='posted');
  END CASE;
  IF result IS NULL THEN RAISE EXCEPTION 'MCP_UNCONFIRMED_RESULT'; END IF;
  IF spec.write_action THEN
    INSERT INTO private.premier_mcp_operations(actor_id,operation_id,branch_id,tool,request_hash,result)
      VALUES(actor,p_operation_id,p_branch_id,p_tool,h,result);
  END IF;
  INSERT INTO private.premier_mcp_activity(actor_id,client_id,branch_id,tool,operation_id,outcome)
    VALUES(actor,client,p_branch_id,p_tool,p_operation_id,CASE WHEN result->>'success'='true' THEN 'success' ELSE 'rejected' END);
  RETURN result;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR datetime_field_overflow OR invalid_datetime_format THEN
  RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
END $$;
REVOKE ALL ON FUNCTION public.premier_mcp_call(text,uuid,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.premier_mcp_call(text,uuid,jsonb,uuid) TO authenticated;

-- Preserve existing RLS, including historical visibility and table-specific gates.
-- The preflight acquires/holds the active connection lock for this transaction.
CREATE FUNCTION public.premier_mcp_query(p_tool text,p_branch_id uuid,p_args jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE gate jsonb; data jsonb; skip_rows integer; v_search text;
BEGIN
  IF p_tool NOT IN ('list_products','list_stock','list_warehouses','list_sales','list_purchases','list_customers',
      'list_suppliers','list_shifts','list_expenses','financial_report','diagnose_branch') THEN
    RETURN jsonb_build_object('success',false,'error','UNKNOWN_TOOL');
  END IF;
  gate := public.premier_mcp_call(p_tool,p_branch_id,p_args,NULL);
  IF gate->>'read_authorized' IS DISTINCT FROM 'true' THEN RETURN gate; END IF;
  skip_rows := GREATEST(0,LEAST(10000,COALESCE((p_args->>'offset')::int,0)));
  v_search := LEFT(COALESCE(p_args->>'search',''),100);
  -- Explicit branch predicates and projected fields. Never enumerate sensitive
  -- account metadata or credentials. Bound each list to 20 rows.
  CASE p_tool
    WHEN 'list_products' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,name,sku,barcode,sale_price,product_type FROM public.products
        WHERE branch_id=p_branch_id AND is_active AND
          (v_search='' OR strpos(lower(name),lower(v_search))>0 OR sku=v_search OR barcode=v_search)
        ORDER BY name,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_stock' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT i.product_id,p.name,i.warehouse_id,w.name warehouse,i.quantity
        FROM public.inventory i JOIN public.products p ON p.id=i.product_id
        JOIN public.warehouses w ON w.id=i.warehouse_id
        WHERE w.branch_id=p_branch_id AND p.branch_id=p_branch_id
        ORDER BY p.name,i.id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_warehouses' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,name,is_active FROM public.warehouses WHERE branch_id=p_branch_id ORDER BY name,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_sales' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,invoice_number,total,paid_amount,payment_method,status,created_at FROM public.sales
        WHERE branch_id=p_branch_id AND NOT is_archived ORDER BY created_at DESC,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_purchases' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,invoice_number,total,paid_amount,payment_method,status,created_at FROM public.purchases
        WHERE branch_id=p_branch_id ORDER BY created_at DESC,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_customers' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,name FROM public.customers WHERE branch_id=p_branch_id ORDER BY name,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_suppliers' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,name FROM public.suppliers WHERE branch_id=p_branch_id ORDER BY name,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_shifts' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,status,opened_at FROM public.shifts WHERE branch_id=p_branch_id ORDER BY opened_at DESC,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_expenses' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,amount,created_at FROM public.expenses WHERE branch_id=p_branch_id ORDER BY created_at DESC,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'financial_report' THEN
      IF (p_args->>'from') IS NULL OR (p_args->>'to') IS NULL OR
         (p_args->>'to')::timestamptz < (p_args->>'from')::timestamptz OR
         (p_args->>'to')::timestamptz-(p_args->>'from')::timestamptz > interval '31 days' THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_REPORT_PERIOD');
      END IF;
      data := public.get_financial_reconciliation_report(p_branch_id,(p_args->>'from')::timestamptz,(p_args->>'to')::timestamptz);
    WHEN 'diagnose_branch' THEN
      data := jsonb_build_object('ok',true,
        'open_shifts',(SELECT count(*) FROM public.shifts WHERE branch_id=p_branch_id AND status='open'),
        'negative_stock_rows',(SELECT count(*) FROM public.inventory i JOIN public.warehouses w ON w.id=i.warehouse_id WHERE w.branch_id=p_branch_id AND i.quantity<0),
        'active_products',(SELECT count(*) FROM public.products WHERE branch_id=p_branch_id AND is_active),
        'recent_sales',(SELECT count(*) FROM public.sales WHERE branch_id=p_branch_id AND created_at>=now()-interval '1 day'));
    ELSE RETURN jsonb_build_object('success',false,'error','UNKNOWN_TOOL');
  END CASE;
  RETURN jsonb_build_object('success',true,'data',data);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR datetime_field_overflow OR invalid_datetime_format THEN
  RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
END $$;
REVOKE ALL ON FUNCTION public.premier_mcp_query(text,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.premier_mcp_query(text,uuid,jsonb) TO authenticated;

-- OAuth access tokens from Supabase otherwise inherit direct Data API access.
-- Restrict them to the audited MCP entry points, while all normal browser JWTs,
-- anonymous QR traffic, and service jobs pass unchanged. Never replace an
-- existing deployment-specific pre-request hook without explicit review.
CREATE FUNCTION public.premier_mcp_request_guard()
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF auth.jwt()->>'client_id' IS NOT NULL AND
     COALESCE(current_setting('request.path',true),'') NOT IN ('/rpc/premier_mcp_call','/rpc/premier_mcp_query') THEN
    RAISE EXCEPTION 'MCP_TOKEN_RESTRICTED_TO_PREMIER_GATEWAY' USING ERRCODE='42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.premier_mcp_request_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.premier_mcp_request_guard() TO anon,authenticated,service_role;
DO $guard$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN
    IF EXISTS (
      SELECT 1 FROM pg_db_role_setting s JOIN pg_roles r ON r.oid=s.setrole,
           unnest(s.setconfig) AS config
      WHERE r.rolname='authenticator' AND config LIKE 'pgrst.db_pre_request=%'
          AND config NOT IN ('pgrst.db_pre_request=','pgrst.db_pre_request=public.premier_mcp_request_guard')
    ) THEN RAISE EXCEPTION 'EXISTING_POSTGREST_PRE_REQUEST_REQUIRES_REVIEW'; END IF;
    ALTER ROLE authenticator SET pgrst.db_pre_request='public.premier_mcp_request_guard';
  END IF;
END $guard$;
NOTIFY pgrst, 'reload config';
