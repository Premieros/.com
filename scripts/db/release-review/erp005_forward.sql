-- ERP005 review draft only. Requires a single transaction. No data changes.
-- Preserve bulk section cleanup on empty branches; leave floor-plan handling separate.
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
DO $erp005$
DECLARE
  item record;
  body text;
  next_body text;
  routine oid;
  expected_acl constant text[]:=ARRAY['authenticated=X/postgres','postgres=X/postgres','service_role=X/postgres'];
BEGIN
  IF current_user <> 'postgres' THEN RAISE EXCEPTION 'ERP005_WRONG_OWNER'; END IF;

  -- Every first operation covered by the branch lock must have a validated,
  -- immediate FK on the exact key. Refuse to enable cleanup on drift.
  FOR item IN SELECT * FROM (VALUES
    ('public.bank_reconciliations','branch_id','public.branches'),
    ('public.customer_payments','branch_id','public.branches'),
    ('public.expenses','branch_id','public.branches'),
    ('public.inventory','branch_id','public.branches'),
    ('public.inventory_batches','branch_id','public.branches'),
    ('public.inventory_ledger','branch_id','public.branches'),
    ('public.inventory_unit_batches','branch_id','public.branches'),
    ('public.journal_entries','branch_id','public.branches'),
    ('public.order_kitchen_sends','branch_id','public.branches'),
    ('public.orders','branch_id','public.branches'),
    ('public.production_orders','branch_id','public.branches'),
    ('public.production_waste','branch_id','public.branches'),
    ('public.purchase_receipts','branch_id','public.branches'),
    ('public.purchase_requests','branch_id','public.branches'),
    ('public.purchases','branch_id','public.branches'),
    ('public.raw_material_batches','branch_id','public.branches'),
    ('public.raw_material_inventory','branch_id','public.branches'),
    ('private.raw_warehouse_balances_v2','branch_id','public.branches'),
    ('public.rfqs','branch_id','public.branches'),
    ('public.sales','branch_id','public.branches'),
    ('public.shifts','branch_id','public.branches'),
    ('public.stock_transactions','branch_id','public.branches'),
    ('public.supplier_payments','branch_id','public.branches'),
    ('public.supplier_quotations','branch_id','public.branches'),
    ('public.treasury_transactions','branch_id','public.branches'),
    ('public.treasury_transactions','from_branch_id','public.branches'),
    ('public.treasury_transactions','to_branch_id','public.branches'),
    ('public.warehouse_transfers','branch_id','public.branches'),
    ('public.warehouse_transfers','to_branch_id','public.branches'),
    ('public.journal_entry_lines','customer_id','public.customers'),
    ('public.journal_entry_lines','supplier_id','public.suppliers'),
    ('public.product_components','product_id','public.products'),
    ('public.product_components','component_product_id','public.products')
  ) AS k(source_table,source_col,target_table)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_attribute s ON s.attrelid=c.conrelid AND s.attnum=c.conkey[1]
      JOIN pg_catalog.pg_attribute t ON t.attrelid=c.confrelid AND t.attnum=c.confkey[1]
      WHERE c.contype='f' AND c.conrelid=item.source_table::regclass AND c.confrelid=item.target_table::regclass
        AND c.convalidated AND NOT c.condeferrable
        AND cardinality(c.conkey)=1 AND cardinality(c.confkey)=1
        AND s.attname=item.source_col AND t.attname='id'
    ) THEN RAISE EXCEPTION 'ERP005_LOCK_CONSTRAINT_DRIFT: %.%',item.source_table,item.source_col; END IF;
  END LOOP;

  FOR item IN SELECT * FROM (VALUES
    ('public.admin_data_delete_section(uuid,text)','69c148774f62eb6c29acf102c80a1d1c','1de85ce3fe68a0785b6f342f2c132e97',false),
    ('public.admin_data_seed_all(uuid)','7214e90230deea42a24719d658fbae50','da9d88843c092549b4ac6ccb948e6aaa',true)
  ) AS t(signature,before_hash,after_hash,is_seed)
  LOOP
    routine := item.signature::regprocedure::oid;
    body := pg_catalog.pg_get_functiondef(routine);
    IF pg_catalog.md5(body) IS DISTINCT FROM item.before_hash
      OR NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=routine
        AND p.prosecdef AND pg_catalog.pg_get_userbyid(p.proowner)='postgres'
        AND ARRAY(SELECT a::text FROM unnest(p.proacl) a ORDER BY 1)=expected_acl
      )
      OR pg_catalog.has_function_privilege('anon',routine,'EXECUTE')
      OR NOT pg_catalog.has_function_privilege('authenticated',routine,'EXECUTE')
    THEN RAISE EXCEPTION 'ERP005_ROUTINE_BASELINE_DRIFT: %',item.signature; END IF;
    IF item.is_seed THEN
      next_body := replace(body, $seed_before$
DECLARE
  v_user uuid:=auth.uid(); v_wh uuid; v_product uuid; v_supplier uuid; v_raw uuid; v_unit uuid; v_recipe uuid;
  v_purchase uuid; v_sale uuid; v_order uuid; v_customer uuid; v_shift uuid; v_cash_account uuid; v_treasury uuid; v_total numeric;
BEGIN
  IF NOT public.is_super_admin() THEN RETURN jsonb_build_object('success',false,'error','SUPER_ADMIN_ONLY'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id=p_branch_id) THEN RETURN jsonb_build_object('success',false,'error','BRANCH_NOT_FOUND'); END IF;
  PERFORM public.seed_demo_data(p_branch_id);
  SELECT id INTO v_wh FROM public.warehouses WHERE branch_id=p_branch_id ORDER BY is_demo DESC,created_at LIMIT 1;
  SELECT id INTO v_product FROM public.products WHERE branch_id=p_branch_id AND is_demo ORDER BY created_at LIMIT 1;
  SELECT id INTO v_customer FROM public.customers WHERE branch_id=p_branch_id AND is_demo ORDER BY created_at LIMIT 1;
  SELECT id INTO v_supplier FROM public.suppliers WHERE branch_id=p_branch_id AND name='مورد تجريبي' LIMIT 1;
  IF v_supplier IS NULL THEN INSERT INTO public.suppliers(name,name_en,phone,branch_id,is_active,notes) VALUES('مورد تجريبي','Demo Supplier','01000000000',p_branch_id,true,'بيانات تجريبية') RETURNING id INTO v_supplier; END IF;
  SELECT id INTO v_unit FROM public.units ORDER BY id LIMIT 1;
  IF v_unit IS NOT NULL THEN
    SELECT id INTO v_raw FROM public.raw_materials WHERE branch_id=p_branch_id AND code='DEMO-RAW-001' LIMIT 1;
    IF v_raw IS NULL THEN
      INSERT INTO public.raw_materials(code,name,unit_id,category,min_stock,default_cost,is_active,branch_id) VALUES('DEMO-RAW-001','مادة خام تجريبية',v_unit,'مواد خام',10,5,true,p_branch_id) RETURNING id INTO v_raw;
      INSERT INTO public.raw_material_inventory(raw_material_id,branch_id,quantity,avg_cost,min_stock) VALUES(v_raw,p_branch_id,100,5,10);
      INSERT INTO public.raw_material_batches(raw_material_id,branch_id,batch_number,quantity,unit_cost,source_type) VALUES(v_raw,p_branch_id,'DEMO-RAW-BATCH',100,5,'opening');
    END IF;
  END IF;
  IF v_raw IS NOT NULL AND v_product IS NOT NULL THEN
    SELECT id INTO v_recipe FROM public.recipes WHERE branch_id=p_branch_id AND product_id=v_product LIMIT 1;
    IF v_recipe IS NULL THEN
      INSERT INTO public.recipes(product_id,branch_id,name,yield_quantity,is_active,notes) VALUES(v_product,p_branch_id,'وصفة تجريبية',1,true,'وصفة بيانات تجريبية') RETURNING id INTO v_recipe;
      INSERT INTO public.recipe_items(recipe_id,raw_material_id,quantity,wastage_percent) VALUES(v_recipe,v_raw,1,0);
    END IF;
  END IF;
  IF v_supplier IS NOT NULL AND v_product IS NOT NULL AND v_wh IS NOT NULL THEN
    SELECT id INTO v_purchase FROM public.purchases WHERE branch_id=p_branch_id AND invoice_number='DEMO-PUR-001' LIMIT 1;
    IF v_purchase IS NULL THEN
      INSERT INTO public.purchases(invoice_number,supplier_id,branch_id,warehouse_id,buyer_id,subtotal,total,paid_amount,payment_method,status,notes) VALUES('DEMO-PUR-001',v_supplier,p_branch_id,v_wh,v_user,100,100,100,'cash','completed','بيانات تجريبية') RETURNING id INTO v_purchase;
      INSERT INTO public.purchase_items(purchase_id,product_id,quantity,unit_name,unit_cost,total,received_quantity) VALUES(v_purchase,v_product,10,'piece',10,100,10);
    END IF;
  END IF;
  IF v_product IS NOT NULL AND v_wh IS NOT NULL THEN
    SELECT sale_price INTO v_total FROM public.products WHERE id=v_product;
    SELECT id INTO v_sale FROM public.sales WHERE branch_id=p_branch_id AND invoice_number='DEMO-SALE-001' LIMIT 1;
    IF v_sale IS NULL THEN
      INSERT INTO public.sales(invoice_number,branch_id,warehouse_id,customer_id,cashier_id,salesperson_id,subtotal,total,paid_amount,payment_method,status,order_type,guest_count,notes) VALUES('DEMO-SALE-001',p_branch_id,v_wh,v_customer,v_user,v_user,v_total,v_total,v_total,'cash','completed','takeaway',1,'بيانات تجريبية') RETURNING id INTO v_sale;
      INSERT INTO public.sale_items(sale_id,product_id,quantity,unit_name,unit_price,total) VALUES(v_sale,v_product,1,'piece',v_total,v_total);
    END IF;
  END IF;
  IF v_product IS NOT NULL THEN
    SELECT id INTO v_order FROM public.orders WHERE branch_id=p_branch_id AND order_number='DEMO-ORD-001' LIMIT 1;
    IF v_order IS NULL THEN
      INSERT INTO public.orders(order_number,branch_id,order_type,status,customer_id,cashier_id,guest_count,subtotal,total,notes) VALUES('DEMO-ORD-001',p_branch_id,'takeaway','completed',v_customer,v_user,1,v_total,v_total,'طلب تجريبي') RETURNING id INTO v_order;
      INSERT INTO public.order_items(order_id,product_id,quantity,unit_name,unit_price,total) VALUES(v_order,v_product,1,'piece',v_total,v_total);
    END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.expenses WHERE branch_id=p_branch_id AND description='مصروف تجريبي') THEN INSERT INTO public.expenses(category,description,amount,branch_id,payment_method,expense_date,notes,created_by) VALUES('مصروفات تشغيل','مصروف تجريبي',50,p_branch_id,'cash',CURRENT_DATE,'بيانات تجريبية',v_user); END IF;
  IF NOT EXISTS(SELECT 1 FROM public.shifts WHERE branch_id=p_branch_id AND notes='وردية تجريبية') THEN
    INSERT INTO public.shifts(branch_id,cashier_id,opening_amount,status,notes) VALUES(p_branch_id,v_user,500,'closed','وردية تجريبية') RETURNING id INTO v_shift;
    INSERT INTO public.shift_operations(shift_id,operation_type,amount,payment_method,created_by) VALUES(v_shift,'opening',500,'cash',v_user);
  END IF;
  SELECT id INTO v_cash_account FROM public.chart_of_accounts WHERE branch_id=p_branch_id AND account_type='asset' AND (name ILIKE '%نقد%' OR name_en ILIKE '%cash%') ORDER BY is_system DESC LIMIT 1;
  IF v_cash_account IS NOT NULL THEN
    SELECT id INTO v_treasury FROM public.treasury_accounts WHERE branch_id=p_branch_id AND account_type='cash' LIMIT 1;
    IF v_treasury IS NULL THEN INSERT INTO public.treasury_accounts(branch_id,account_id,account_type,account_name,opening_balance) VALUES(p_branch_id,v_cash_account,'cash','الخزينة التجريبية',500) RETURNING id INTO v_treasury; END IF;
  END IF;
  RETURN jsonb_build_object('success',true,'seeded',true,'section_count',11);
EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('success',false,'error','SEED_FAILED','detail',SQLERRM);
END;
$seed_before$, $seed_after$
BEGIN
  IF public.is_super_admin() IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success',false,'error','SUPER_ADMIN_ONLY');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id=p_branch_id) THEN
    RETURN jsonb_build_object('success',false,'error','BRANCH_NOT_FOUND');
  END IF;
  RETURN jsonb_build_object('success',false,'error','DEMO_SEED_REQUIRES_ISOLATION');
END;
$seed_after$);
    ELSE
      next_body := replace(replace(body, '  CASE p_section', $guard$
  -- Only use fresh snapshots after acquiring the branch busyness guard.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RETURN jsonb_build_object('success',false,'error','CLEANUP_REQUIRES_READ_COMMITTED');
  END IF;
  IF p_section IS NULL OR p_section NOT IN (
    'catalog','customers','suppliers','sales','orders','purchasing',
    'manufacturing','accounting','shifts','tables','warehouses','expenses','all'
  ) THEN
    RETURN jsonb_build_object('success',false,'error','INVALID_SECTION');
  END IF;
  IF p_section IN ('tables','all') THEN
    RETURN jsonb_build_object('success',false,'error','USE_SAFE_FLOOR_PLAN_WORKFLOW');
  END IF;

  -- Foreign keys on operational inserts take KEY SHARE on this row.
  -- NOWAIT avoids waiting on an in-flight writer. A later writer cannot
  -- commit a new record tied to this branch before cleanup ends.
  BEGIN
    PERFORM 1 FROM public.branches b WHERE b.id=p_branch_id FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','BRANCH_NOT_FOUND'); END IF;
    -- Protect indirect references, including journals belonging to a different branch.
    PERFORM 1 FROM public.customers c WHERE c.branch_id=p_branch_id ORDER BY c.id FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.suppliers s WHERE s.branch_id=p_branch_id ORDER BY s.id FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.products p WHERE p.branch_id=p_branch_id ORDER BY p.id FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RETURN jsonb_build_object('success',false,'error','BRANCH_BUSY_RETRY');
  END;
  IF EXISTS (SELECT 1 FROM public.bank_reconciliations z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.customer_payments z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.expenses z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.inventory z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.inventory_batches z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.inventory_ledger z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.inventory_unit_batches z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.journal_entries z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.order_kitchen_sends z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.orders z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.production_orders z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.production_waste z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.purchase_receipts z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.purchase_requests z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.purchases z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.raw_material_batches z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.raw_material_inventory z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM private.raw_warehouse_balances_v2 z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.rfqs z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.sales z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.shifts z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.stock_transactions z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.supplier_payments z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.supplier_quotations z WHERE z.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.treasury_transactions z WHERE z.branch_id=p_branch_id OR z.from_branch_id=p_branch_id OR z.to_branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.warehouse_transfers z WHERE z.branch_id=p_branch_id OR z.to_branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.journal_entry_lines j JOIN public.customers c ON c.id=j.customer_id WHERE c.branch_id=p_branch_id)
    OR EXISTS (SELECT 1 FROM public.journal_entry_lines j JOIN public.suppliers s ON s.id=j.supplier_id WHERE s.branch_id=p_branch_id)
    OR EXISTS (
      SELECT 1 FROM public.product_components pc
      JOIN public.products item ON item.id=pc.product_id
      JOIN public.products component ON component.id=pc.component_product_id
      WHERE (item.branch_id=p_branch_id AND component.branch_id IS DISTINCT FROM p_branch_id)
         OR (component.branch_id=p_branch_id AND item.branch_id IS DISTINCT FROM p_branch_id)
    )
  THEN
    RETURN jsonb_build_object('success',false,'error','BRANCH_HAS_OPERATIONAL_HISTORY_OR_LINKS');
  END IF;

$guard$ || '  CASE p_section'), '  IF NOT public.is_super_admin() THEN', '  IF public.is_super_admin() IS DISTINCT FROM true THEN');
    END IF;
    IF pg_catalog.md5(next_body) IS DISTINCT FROM item.after_hash
    THEN RAISE EXCEPTION 'ERP005_PATCH_HASH_MISMATCH: %',item.signature; END IF;
    EXECUTE next_body;
    IF pg_catalog.md5(pg_catalog.pg_get_functiondef(routine)) IS DISTINCT FROM item.after_hash
      OR NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid=routine
        AND p.prosecdef AND pg_catalog.pg_get_userbyid(p.proowner)='postgres'
        AND ARRAY(SELECT a::text FROM unnest(p.proacl) a ORDER BY 1)=expected_acl
      )
      OR pg_catalog.has_function_privilege('anon',routine,'EXECUTE')
      OR NOT pg_catalog.has_function_privilege('authenticated',routine,'EXECUTE')
    THEN RAISE EXCEPTION 'ERP005_POSTCHANGE_DRIFT: %',item.signature; END IF;
  END LOOP;
END
$erp005$;

