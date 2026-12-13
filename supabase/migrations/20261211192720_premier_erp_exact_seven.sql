-- Single transaction: exact review bundle for approval; no data edits.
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

-- ERP003 review draft, intentionally outside supabase/migrations. Run only after staging review and rollback approval.
-- Requires a single enclosing transaction as postgres, matching the captured ACL grantor.
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='30s';
CREATE TEMP TABLE premier_erp003_expected_acl(relname text, priv text, PRIMARY KEY(relname,priv)) ON COMMIT DROP;
INSERT INTO pg_temp.premier_erp003_expected_acl VALUES
  ('account_mappings','REFERENCES'),
  ('account_mappings','TRIGGER'),
  ('account_mappings','TRUNCATE'),
  ('approval_requests','REFERENCES'),
  ('approval_requests','TRIGGER'),
  ('audit_log','REFERENCES'),
  ('audit_log','TRIGGER'),
  ('audit_log','TRUNCATE'),
  ('bank_reconciliations','REFERENCES'),
  ('bank_reconciliations','TRIGGER'),
  ('bank_reconciliations','TRUNCATE'),
  ('bank_statement_lines','REFERENCES'),
  ('bank_statement_lines','TRIGGER'),
  ('bank_statement_lines','TRUNCATE'),
  ('branch_feature_overrides','REFERENCES'),
  ('branch_feature_overrides','TRIGGER'),
  ('branch_feature_overrides','TRUNCATE'),
  ('branch_settings','REFERENCES'),
  ('branch_settings','TRIGGER'),
  ('branch_settings','TRUNCATE'),
  ('branch_subscriptions','REFERENCES'),
  ('branch_subscriptions','TRIGGER'),
  ('branch_subscriptions','TRUNCATE'),
  ('branches','REFERENCES'),
  ('branches','TRIGGER'),
  ('branches','TRUNCATE'),
  ('business_records','REFERENCES'),
  ('business_records','TRIGGER'),
  ('business_records','TRUNCATE'),
  ('categories','REFERENCES'),
  ('categories','TRIGGER'),
  ('categories','TRUNCATE'),
  ('chart_of_accounts','REFERENCES'),
  ('chart_of_accounts','TRIGGER'),
  ('chart_of_accounts','TRUNCATE'),
  ('cloud_print_wake_state','REFERENCES'),
  ('cloud_print_wake_state','TRIGGER'),
  ('cloud_print_wake_state','TRUNCATE'),
  ('customer_payments','REFERENCES'),
  ('customer_payments','TRIGGER'),
  ('customer_payments','TRUNCATE'),
  ('customers','REFERENCES'),
  ('customers','TRIGGER'),
  ('customers','TRUNCATE'),
  ('daily_closes','REFERENCES'),
  ('daily_closes','TRIGGER'),
  ('daily_closes','TRUNCATE'),
  ('dining_areas','REFERENCES'),
  ('dining_areas','TRIGGER'),
  ('dining_areas','TRUNCATE'),
  ('dining_tables','REFERENCES'),
  ('dining_tables','TRIGGER'),
  ('dining_tables','TRUNCATE'),
  ('document_sequences','REFERENCES'),
  ('document_sequences','TRIGGER'),
  ('document_sequences','TRUNCATE'),
  ('employee_receivable_entries','REFERENCES'),
  ('employee_receivable_entries','TRIGGER'),
  ('employee_receivable_entries','TRUNCATE'),
  ('expense_routing_rules','REFERENCES'),
  ('expense_routing_rules','TRIGGER'),
  ('expense_routing_rules','TRUNCATE'),
  ('expenses','REFERENCES'),
  ('expenses','TRIGGER'),
  ('expenses','TRUNCATE'),
  ('features','REFERENCES'),
  ('features','TRIGGER'),
  ('features','TRUNCATE'),
  ('inventory','REFERENCES'),
  ('inventory','TRIGGER'),
  ('inventory','TRUNCATE'),
  ('inventory_batches','REFERENCES'),
  ('inventory_batches','TRIGGER'),
  ('inventory_batches','TRUNCATE'),
  ('inventory_ledger','REFERENCES'),
  ('inventory_ledger','TRIGGER'),
  ('inventory_ledger','TRUNCATE'),
  ('inventory_movements','REFERENCES'),
  ('inventory_movements','TRIGGER'),
  ('inventory_movements','TRUNCATE'),
  ('inventory_unit_batches','REFERENCES'),
  ('inventory_unit_batches','TRIGGER'),
  ('inventory_unit_batches','TRUNCATE'),
  ('inventory_unit_entries','REFERENCES'),
  ('inventory_unit_entries','TRIGGER'),
  ('inventory_unit_entries','TRUNCATE'),
  ('inventory_unit_productions','REFERENCES'),
  ('inventory_unit_productions','TRIGGER'),
  ('inventory_unit_productions','TRUNCATE'),
  ('inventory_unit_recipe_units','REFERENCES'),
  ('inventory_unit_recipe_units','TRIGGER'),
  ('inventory_unit_recipe_units','TRUNCATE'),
  ('inventory_unit_recipes','REFERENCES'),
  ('inventory_unit_recipes','TRIGGER'),
  ('inventory_unit_recipes','TRUNCATE'),
  ('inventory_units','REFERENCES'),
  ('inventory_units','TRIGGER'),
  ('inventory_units','TRUNCATE'),
  ('journal_entries','REFERENCES'),
  ('journal_entries','TRIGGER'),
  ('journal_entry_lines','REFERENCES'),
  ('journal_entry_lines','TRIGGER'),
  ('kitchen_stations','REFERENCES'),
  ('kitchen_stations','TRIGGER'),
  ('kitchen_stations','TRUNCATE'),
  ('login_as_log','REFERENCES'),
  ('login_as_log','TRIGGER'),
  ('login_as_log','TRUNCATE'),
  ('measurement_units','REFERENCES'),
  ('measurement_units','TRIGGER'),
  ('measurement_units','TRUNCATE'),
  ('order_inventory_consumptions','REFERENCES'),
  ('order_inventory_consumptions','TRIGGER'),
  ('order_inventory_consumptions','TRUNCATE'),
  ('order_items','REFERENCES'),
  ('order_items','TRIGGER'),
  ('order_items','TRUNCATE'),
  ('order_kitchen_sends','REFERENCES'),
  ('order_kitchen_sends','TRIGGER'),
  ('order_kitchen_sends','TRUNCATE'),
  ('order_kitchen_voids','REFERENCES'),
  ('order_kitchen_voids','TRIGGER'),
  ('order_kitchen_voids','TRUNCATE'),
  ('orders','REFERENCES'),
  ('orders','TRIGGER'),
  ('orders','TRUNCATE'),
  ('organization_members','REFERENCES'),
  ('organization_members','TRIGGER'),
  ('organization_members','TRUNCATE'),
  ('organizations','REFERENCES'),
  ('organizations','TRIGGER'),
  ('organizations','TRUNCATE'),
  ('plan_features','REFERENCES'),
  ('plan_features','TRIGGER'),
  ('plan_features','TRUNCATE'),
  ('plan_prices','REFERENCES'),
  ('plan_prices','TRIGGER'),
  ('plan_prices','TRUNCATE'),
  ('plans','REFERENCES'),
  ('plans','TRIGGER'),
  ('plans','TRUNCATE'),
  ('product_components','REFERENCES'),
  ('product_components','TRIGGER'),
  ('product_components','TRUNCATE'),
  ('product_cost_history','REFERENCES'),
  ('product_cost_history','TRIGGER'),
  ('product_cost_history','TRUNCATE'),
  ('product_modifier_group_products','REFERENCES'),
  ('product_modifier_group_products','TRIGGER'),
  ('product_modifier_group_products','TRUNCATE'),
  ('product_modifier_groups','REFERENCES'),
  ('product_modifier_groups','TRIGGER'),
  ('product_modifier_groups','TRUNCATE'),
  ('product_modifier_inventory_effects','REFERENCES'),
  ('product_modifier_inventory_effects','TRIGGER'),
  ('product_modifier_inventory_effects','TRUNCATE'),
  ('product_modifier_options','REFERENCES'),
  ('product_modifier_options','TRIGGER'),
  ('product_modifier_options','TRUNCATE'),
  ('product_unit_links','REFERENCES'),
  ('product_unit_links','TRIGGER'),
  ('product_unit_links','TRUNCATE'),
  ('product_units','REFERENCES'),
  ('product_units','TRIGGER'),
  ('product_units','TRUNCATE'),
  ('production_orders','REFERENCES'),
  ('production_orders','TRIGGER'),
  ('production_orders','TRUNCATE'),
  ('production_waste','REFERENCES'),
  ('production_waste','TRIGGER'),
  ('production_waste','TRUNCATE'),
  ('products','REFERENCES'),
  ('products','TRIGGER'),
  ('products','TRUNCATE'),
  ('purchase_items','REFERENCES'),
  ('purchase_items','TRIGGER'),
  ('purchase_items','TRUNCATE'),
  ('purchase_receipt_items','REFERENCES'),
  ('purchase_receipt_items','TRIGGER'),
  ('purchase_receipt_items','TRUNCATE'),
  ('purchase_receipts','REFERENCES'),
  ('purchase_receipts','TRIGGER'),
  ('purchase_receipts','TRUNCATE'),
  ('purchase_request_items','REFERENCES'),
  ('purchase_request_items','TRIGGER'),
  ('purchase_request_items','TRUNCATE'),
  ('purchase_requests','REFERENCES'),
  ('purchase_requests','TRIGGER'),
  ('purchase_requests','TRUNCATE'),
  ('purchases','REFERENCES'),
  ('purchases','TRIGGER'),
  ('purchases','TRUNCATE'),
  ('raw_material_batches','REFERENCES'),
  ('raw_material_batches','TRIGGER'),
  ('raw_material_batches','TRUNCATE'),
  ('raw_material_inventory','REFERENCES'),
  ('raw_material_inventory','TRIGGER'),
  ('raw_material_inventory','TRUNCATE'),
  ('raw_material_movements','REFERENCES'),
  ('raw_material_movements','TRIGGER'),
  ('raw_material_movements','TRUNCATE'),
  ('raw_material_warehouse_inventory','REFERENCES'),
  ('raw_material_warehouse_inventory','TRIGGER'),
  ('raw_material_warehouse_inventory','TRUNCATE'),
  ('raw_materials','REFERENCES'),
  ('raw_materials','TRIGGER'),
  ('raw_materials','TRUNCATE'),
  ('recipe_items','REFERENCES'),
  ('recipe_items','TRIGGER'),
  ('recipe_items','TRUNCATE'),
  ('recipes','REFERENCES'),
  ('recipes','TRIGGER'),
  ('recipes','TRUNCATE'),
  ('rfq_items','REFERENCES'),
  ('rfq_items','TRIGGER'),
  ('rfq_items','TRUNCATE'),
  ('rfqs','REFERENCES'),
  ('rfqs','TRIGGER'),
  ('rfqs','TRUNCATE'),
  ('roles','REFERENCES'),
  ('roles','TRIGGER'),
  ('roles','TRUNCATE'),
  ('sale_item_inventory_effects','REFERENCES'),
  ('sale_item_inventory_effects','TRIGGER'),
  ('sale_item_inventory_effects','TRUNCATE'),
  ('sale_items','REFERENCES'),
  ('sale_items','TRIGGER'),
  ('sale_print_events','REFERENCES'),
  ('sale_print_events','TRIGGER'),
  ('sale_print_events','TRUNCATE'),
  ('sales','REFERENCES'),
  ('sales','TRIGGER'),
  ('settings','REFERENCES'),
  ('settings','TRIGGER'),
  ('settings','TRUNCATE'),
  ('shifts','REFERENCES'),
  ('shifts','TRIGGER'),
  ('shifts','TRUNCATE'),
  ('stock_count_items','REFERENCES'),
  ('stock_count_items','TRIGGER'),
  ('stock_count_items','TRUNCATE'),
  ('stock_counts','REFERENCES'),
  ('stock_counts','TRIGGER'),
  ('stock_counts','TRUNCATE'),
  ('stock_transactions','REFERENCES'),
  ('stock_transactions','TRIGGER'),
  ('stock_transactions','TRUNCATE'),
  ('subscription_events','REFERENCES'),
  ('subscription_events','TRIGGER'),
  ('subscription_events','TRUNCATE'),
  ('subscription_payments','REFERENCES'),
  ('subscription_payments','TRIGGER'),
  ('subscription_payments','TRUNCATE'),
  ('subscription_plans','REFERENCES'),
  ('subscription_plans','TRIGGER'),
  ('subscription_plans','TRUNCATE'),
  ('subscription_settings','REFERENCES'),
  ('subscription_settings','TRIGGER'),
  ('subscription_settings','TRUNCATE'),
  ('subscriptions','REFERENCES'),
  ('subscriptions','TRIGGER'),
  ('subscriptions','TRUNCATE'),
  ('supplier_payments','REFERENCES'),
  ('supplier_payments','TRIGGER'),
  ('supplier_payments','TRUNCATE'),
  ('supplier_quotation_items','REFERENCES'),
  ('supplier_quotation_items','TRIGGER'),
  ('supplier_quotation_items','TRUNCATE'),
  ('supplier_quotations','REFERENCES'),
  ('supplier_quotations','TRIGGER'),
  ('supplier_quotations','TRUNCATE'),
  ('suppliers','REFERENCES'),
  ('suppliers','TRIGGER'),
  ('suppliers','TRUNCATE'),
  ('system_settings','REFERENCES'),
  ('system_settings','TRIGGER'),
  ('system_settings','TRUNCATE'),
  ('treasury_accounts','REFERENCES'),
  ('treasury_accounts','TRIGGER'),
  ('treasury_accounts','TRUNCATE'),
  ('treasury_transactions','REFERENCES'),
  ('treasury_transactions','TRIGGER'),
  ('treasury_transactions','TRUNCATE'),
  ('units','REFERENCES'),
  ('units','TRIGGER'),
  ('units','TRUNCATE'),
  ('user_branch_access','REFERENCES'),
  ('user_branch_access','TRIGGER'),
  ('user_branch_access','TRUNCATE'),
  ('user_kitchen_station_assignments','REFERENCES'),
  ('user_kitchen_station_assignments','TRIGGER'),
  ('user_kitchen_station_assignments','TRUNCATE'),
  ('users','REFERENCES'),
  ('users','TRIGGER'),
  ('users','TRUNCATE'),
  ('v_current_sale_prices','REFERENCES'),
  ('v_current_sale_prices','TRIGGER'),
  ('v_current_sale_prices','TRUNCATE'),
  ('v_current_stock_position','REFERENCES'),
  ('v_current_stock_position','TRIGGER'),
  ('v_current_stock_position','TRUNCATE'),
  ('v_stock_balances_unified','REFERENCES'),
  ('v_stock_balances_unified','TRIGGER'),
  ('v_stock_balances_unified','TRUNCATE'),
  ('v_stock_current_costs','REFERENCES'),
  ('v_stock_current_costs','TRIGGER'),
  ('v_stock_current_costs','TRUNCATE'),
  ('warehouse_transfer_items','REFERENCES'),
  ('warehouse_transfer_items','TRIGGER'),
  ('warehouse_transfer_items','TRUNCATE'),
  ('warehouse_transfers','REFERENCES'),
  ('warehouse_transfers','TRIGGER'),
  ('warehouse_transfers','TRUNCATE'),
  ('warehouses','REFERENCES'),
  ('warehouses','TRIGGER'),
  ('warehouses','TRUNCATE'),
  ('waste_categories','REFERENCES'),
  ('waste_categories','TRIGGER'),
  ('waste_categories','TRUNCATE'),
  ('waste_entries','REFERENCES'),
  ('waste_entries','TRIGGER'),
  ('waste_entries','TRUNCATE');
DO $verify_and_modify$
DECLARE s record; exact_count integer; effective_count integer;
BEGIN
  IF current_user <> 'postgres' THEN RAISE EXCEPTION 'ERP003_WRONG_GRANTOR'; END IF;
  FOR s IN SELECT u.name,c.oid,c.relrowsecurity,c.relforcerowsecurity FROM unnest(ARRAY['financial_visibility_settings','pos_partial_transfer_context','pos_partial_transfer_control']) u(name)
  LEFT JOIN pg_catalog.pg_class c ON c.oid=to_regclass('private.'||u.name)
  LOOP
    IF s.oid IS NULL OR s.relrowsecurity IS DISTINCT FROM false OR s.relforcerowsecurity OR EXISTS(SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid=s.oid)
       OR EXISTS(SELECT 1 FROM (VALUES('anon'),('authenticated')) AS a(role)
           WHERE has_table_privilege(a.role,s.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
              OR has_any_column_privilege(a.role,s.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
      THEN RAISE EXCEPTION 'ERP003_PRIVATE_RLS_METADATA_DRIFT: %',s.name;
    END IF;
  END LOOP;
  SELECT count(*) INTO exact_count
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) x
  JOIN pg_temp.premier_erp003_expected_acl e ON e.relname=c.relname AND e.priv=x.privilege_type
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND x.grantee='authenticated'::regrole AND x.grantor='postgres'::regrole AND NOT x.is_grantable;
  SELECT count(*) INTO effective_count
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  CROSS JOIN (VALUES ('authenticated','TRUNCATE'),('authenticated','TRIGGER'),('authenticated','REFERENCES'),('anon','TRUNCATE'),('anon','TRIGGER'),('anon','REFERENCES')) v(role,priv)
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND has_table_privilege(v.role,c.oid,v.priv);
  IF exact_count<>322 OR effective_count<>322
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid CROSS JOIN LATERAL pg_catalog.aclexplode(a.attacl) x WHERE n.nspname='public' AND a.attnum>0 AND NOT a.attisdropped AND x.privilege_type='REFERENCES' AND (x.grantee=0 OR pg_has_role('anon'::regrole::oid,x.grantee,'USAGE') OR pg_has_role('authenticated'::regrole::oid,x.grantee,'USAGE')))
  THEN RAISE EXCEPTION 'ERP003_CLIENT_GRANT_DRIFT'; END IF;

  FOR s IN SELECT relname, string_agg(priv,', ' ORDER BY priv) AS privileges FROM pg_temp.premier_erp003_expected_acl GROUP BY relname ORDER BY relname LOOP
    EXECUTE format('REVOKE %s ON TABLE public.%I FROM authenticated',s.privileges,s.relname);
  END LOOP;
  ALTER TABLE private.financial_visibility_settings ENABLE ROW LEVEL SECURITY;
  ALTER TABLE private.pos_partial_transfer_context ENABLE ROW LEVEL SECURITY;
  ALTER TABLE private.pos_partial_transfer_control ENABLE ROW LEVEL SECURITY;
  SELECT count(*) INTO exact_count
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) x
  JOIN pg_temp.premier_erp003_expected_acl e ON e.relname=c.relname AND e.priv=x.privilege_type
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND x.grantee='authenticated'::regrole AND x.grantor='postgres'::regrole AND NOT x.is_grantable;
  SELECT count(*) INTO effective_count
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  CROSS JOIN (VALUES ('authenticated','TRUNCATE'),('authenticated','TRIGGER'),('authenticated','REFERENCES'),('anon','TRUNCATE'),('anon','TRIGGER'),('anon','REFERENCES')) v(role,priv)
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND has_table_privilege(v.role,c.oid,v.priv);
  IF exact_count<>0 OR effective_count<>0
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid CROSS JOIN LATERAL pg_catalog.aclexplode(a.attacl) x WHERE n.nspname='public' AND a.attnum>0 AND NOT a.attisdropped AND x.privilege_type='REFERENCES' AND (x.grantee=0 OR pg_has_role('anon'::regrole::oid,x.grantee,'USAGE') OR pg_has_role('authenticated'::regrole::oid,x.grantee,'USAGE')))
  THEN RAISE EXCEPTION 'ERP003_CLIENT_GRANT_DRIFT'; END IF;

END
$verify_and_modify$;

-- ERP002 stock adjustments and returns: review only. Requires a single transaction.
-- Pin the current deployed definitions and EXECUTE grants; no application data is read or written by this change.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '20s';
DO $erp002$
DECLARE
  target record;
  routine oid;
  before_text text;
  after_text text;
  expected_acl text[];
BEGIN
  IF current_user <> 'postgres' THEN RAISE EXCEPTION 'ERP002_WRONG_OWNER'; END IF;
  FOR target IN SELECT * FROM (VALUES
    ($p$public.add_inventory_batch(uuid,uuid,uuid,numeric,numeric,text,date,date,text,text)$p$, $p$8aa1d60d4275aecc5c4a93936d4a2fa8$p$, $p$9058b37128d66b5844eebf11238a2cdd$p$, $p$IF v_user_branch IS NOT NULL AND v_user_branch <> p_branch_id THEN$p$, $p$IF v_user_branch IS NULL OR p_branch_id IS NULL OR v_user_branch IS DISTINCT FROM p_branch_id THEN$p$, $p$$p$, $p$$p$, $p$$p$, true),
    ($p$public.adjust_raw_stock(uuid,uuid,numeric,text)$p$, $p$2074e025400bb77c5c6bdd2c48b76102$p$, $p$91faea9075433c7452c440101ef7d35f$p$, $p$IF v_user_branch IS NOT NULL AND p_branch_id <> v_user_branch THEN$p$, $p$IF v_user_branch IS NULL OR p_branch_id IS NULL OR v_user_branch IS DISTINCT FROM p_branch_id THEN$p$, $p$$p$, $p$$p$, $p$$p$, true),
    ($p$public.adjust_stock(uuid,numeric,text)$p$, $p$c1fb14090a9f562605803fe1795d3cb8$p$, $p$9ea5c05dc03725956e8805f002c293e0$p$, $p$IF v_user_branch IS NOT NULL AND v_inv.branch_id IS NOT NULL AND v_user_branch <> v_inv.branch_id THEN$p$, $p$IF v_user_branch IS NULL OR v_inv.branch_id IS NULL OR v_user_branch IS DISTINCT FROM v_inv.branch_id THEN$p$, $p$$p$, $p$$p$, $p$$p$, true),
    ($p$public._process_refund_single_core(uuid,jsonb,text)$p$, $p$946cebe32dc007556999a720bd1c1c7f$p$, $p$fa8c78f31e7337c8e4a06e4461b84d45$p$, $p$    -- Branch isolation
    SELECT branch_id INTO v_user_branch FROM users WHERE id = auth.uid();
    IF NOT is_pos_admin() AND v_user_branch IS NOT NULL
       AND v_sale.branch_id IS NOT NULL AND v_user_branch <> v_sale.branch_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
    END IF;

$p$, $p$$p$, $p$    IF v_sale.status = 'returned' THEN$p$, $p$    -- Branch isolation must precede status and approval checks.
    SELECT branch_id INTO v_user_branch FROM public.users WHERE id = auth.uid();
    IF auth.uid() IS NULL OR v_sale.branch_id IS NULL OR
       (NOT public.is_pos_admin() AND (v_user_branch IS NULL OR v_user_branch IS DISTINCT FROM v_sale.branch_id)) THEN
      RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
    END IF;

$p$, $p$    -- Active shift of the refunding operator (for the drawer log, optional)
    SELECT id INTO v_shift_id FROM shifts$p$, false),
    ($p$public.process_purchase_return(uuid,jsonb,text)$p$, $p$e29297ffe325b2141b3df00c3ba6dcb8$p$, $p$b4cda6513ebe77a5fb656f5f5e136a5d$p$, $p$    SELECT branch_id INTO v_user_branch FROM users WHERE id = auth.uid();
    IF NOT is_pos_admin() AND v_user_branch IS NOT NULL
       AND v_purchase.branch_id IS NOT NULL AND v_user_branch <> v_purchase.branch_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
    END IF;

$p$, $p$$p$, $p$    IF v_purchase.status = 'returned' THEN$p$, $p$    -- Branch isolation must precede status and approval checks.
    SELECT branch_id INTO v_user_branch FROM public.users WHERE id = auth.uid();
    IF auth.uid() IS NULL OR v_purchase.branch_id IS NULL OR
       (NOT public.is_pos_admin() AND (v_user_branch IS NULL OR v_user_branch IS DISTINCT FROM v_purchase.branch_id)) THEN
      RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
    END IF;

$p$, $p$    -- ===== VALIDATION PHASE =====
    IF p_items IS NOT NULL AND jsonb_array_length(p_items) > 0 THEN$p$, true)
  ) AS t(signature, before_hash, after_hash, old_patch, new_patch, early_anchor, early_guard, late_anchor, authenticated_exec)
  LOOP
    routine := target.signature::regprocedure::oid;
    expected_acl := CASE WHEN target.authenticated_exec
      THEN ARRAY['authenticated=X/postgres','postgres=X/postgres','service_role=X/postgres']
      ELSE ARRAY['postgres=X/postgres','service_role=X/postgres'] END;
    before_text := pg_catalog.pg_get_functiondef(routine);
    IF pg_catalog.md5(before_text) IS DISTINCT FROM target.before_hash
      OR NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid = routine
          AND p.prosecdef AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
          AND ARRAY(SELECT a::text FROM unnest(p.proacl) a ORDER BY 1) = expected_acl
      )
      OR pg_catalog.has_function_privilege('anon',routine,'EXECUTE')
      OR pg_catalog.has_function_privilege('authenticated',routine,'EXECUTE') IS DISTINCT FROM target.authenticated_exec
    THEN RAISE EXCEPTION 'ERP002_ROUTINE_BASELINE_DRIFT: %', target.signature; END IF;

    IF target.early_anchor = '' THEN
      after_text := replace(before_text, target.old_patch, target.new_patch);
    ELSE
      after_text := replace(replace(before_text, target.old_patch, ''), target.early_anchor, target.early_guard || target.early_anchor);
    END IF;
    -- PostgreSQL 17 has no built-in MIN(uuid); the cardinality check is unchanged.
    IF target.signature = 'public.adjust_raw_stock(uuid,uuid,numeric,text)' THEN
      after_text := replace(after_text, 'SELECT count(*),min(id) INTO v_warehouse_count,v_warehouse_id', 'SELECT count(*),min(id::text)::uuid INTO v_warehouse_count,v_warehouse_id');
    END IF;
    IF pg_catalog.md5(after_text) IS DISTINCT FROM target.after_hash
    THEN RAISE EXCEPTION 'ERP002_PATCH_HASH_MISMATCH: %', target.signature; END IF;

    EXECUTE after_text;
    IF pg_catalog.md5(pg_catalog.pg_get_functiondef(routine)) IS DISTINCT FROM target.after_hash
      OR NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid = routine
          AND p.prosecdef AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
          AND ARRAY(SELECT a::text FROM unnest(p.proacl) a ORDER BY 1) = expected_acl
      )
      OR pg_catalog.has_function_privilege('anon',routine,'EXECUTE')
      OR pg_catalog.has_function_privilege('authenticated',routine,'EXECUTE') IS DISTINCT FROM target.authenticated_exec
    THEN RAISE EXCEPTION 'ERP002_POSTCHANGE_DRIFT: %', target.signature; END IF;
  END LOOP;
END
$erp002$;

-- ERP004 release-review draft. Execute only in a single transaction after isolated validation.
-- This changes only the two raw warehouse writers; it never backfills historical balances.
-- Reversing stops future dual writes; it does not overwrite balances already projected correctly.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '20s';
DO $erp004$
DECLARE
  target record;
  stored record;
  body text;
  next_body text;
  eol text;
  splice text;
  anchor constant text := '      updated_at=now();';
  projection constant text := $projection$

  INSERT INTO private.raw_warehouse_balances_v2(
    branch_id,warehouse_id,raw_material_id,quantity,updated_at
  )
  SELECT p_branch_id,p_warehouse_id,p_raw_material_id,
         COALESCE(pg_catalog.sum(b.quantity),0),pg_catalog.clock_timestamp()
  FROM public.raw_material_batches b
  WHERE b.branch_id=p_branch_id AND b.warehouse_id=p_warehouse_id
    AND b.raw_material_id=p_raw_material_id
  ON CONFLICT(branch_id,warehouse_id,raw_material_id) DO UPDATE
    SET quantity=EXCLUDED.quantity,updated_at=EXCLUDED.updated_at;
$projection$;
  kitchen constant regprocedure := 'private.consume_kitchen_raw_without_fifo_v1(uuid,uuid,uuid,numeric,uuid,text,uuid)'::regprocedure;
  kitchen_hash constant text := 'f91e8b254d8da6b1a935be2a8546c0e9';
  expected_acl constant text[] := ARRAY['postgres=X/postgres','service_role=X/postgres'];
BEGIN
  IF current_user <> 'postgres'
    OR pg_catalog.md5(pg_catalog.pg_get_functiondef(kitchen)) IS DISTINCT FROM kitchen_hash
    OR pg_catalog.has_function_privilege('anon',kitchen,'EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated',kitchen,'EXECUTE')
  THEN RAISE EXCEPTION 'ERP004_HOSTED_BASELINE_DRIFT'; END IF;

  FOR target IN SELECT * FROM (VALUES
    ('public._raw_add(uuid,uuid,uuid,numeric,numeric,text,date,date,text,text,uuid,text,uuid)', 'a604719308b7ad66592aa9c4f37663b8', '0d1de6b8c8c9dd4764329fa7adfb7042', false),
    ('public._raw_remove_fifo(uuid,uuid,uuid,numeric,text,text,uuid,text,uuid,boolean)', '876ac3c5709b589437a23bfeb4a0a7e1', 'eae018acf5f6ea20166de9e94708918d', true)
  ) AS t(signature, before_hash, after_hash, crlf)
  LOOP
    SELECT p.oid, p.prosecdef, pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
           ARRAY(SELECT a::text FROM unnest(p.proacl) a ORDER BY 1) AS acl
      INTO STRICT stored
      FROM pg_catalog.pg_proc p WHERE p.oid = target.signature::regprocedure;
    body := pg_catalog.pg_get_functiondef(stored.oid);
    IF pg_catalog.md5(body) IS DISTINCT FROM target.before_hash
      OR stored.owner_name <> 'postgres' OR stored.prosecdef OR stored.acl IS DISTINCT FROM expected_acl
      OR pg_catalog.has_function_privilege('anon',stored.oid,'EXECUTE')
      OR pg_catalog.has_function_privilege('authenticated',stored.oid,'EXECUTE')
    THEN RAISE EXCEPTION 'ERP004_WRITER_BASELINE_DRIFT: %', target.signature; END IF;

    eol := CASE WHEN target.crlf THEN chr(13)||chr(10) ELSE chr(10) END;
    splice := anchor || replace(projection,chr(10),eol);
    next_body := replace(body,anchor,splice);
    IF pg_catalog.md5(next_body) IS DISTINCT FROM target.after_hash
    THEN RAISE EXCEPTION 'ERP004_PATCH_HASH_MISMATCH: %', target.signature; END IF;

    EXECUTE next_body;
    IF pg_catalog.md5(pg_catalog.pg_get_functiondef(stored.oid)) IS DISTINCT FROM target.after_hash
      OR NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid = stored.oid
          AND NOT p.prosecdef AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
          AND ARRAY(SELECT a::text FROM unnest(p.proacl) a ORDER BY 1) = expected_acl
      )
      OR pg_catalog.has_function_privilege('anon',stored.oid,'EXECUTE')
      OR pg_catalog.has_function_privilege('authenticated',stored.oid,'EXECUTE')
    THEN RAISE EXCEPTION 'ERP004_POSTCHANGE_DRIFT: %', target.signature; END IF;
  END LOOP;

  IF pg_catalog.md5(pg_catalog.pg_get_functiondef(kitchen)) IS DISTINCT FROM kitchen_hash
  THEN RAISE EXCEPTION 'ERP004_KITCHEN_MUST_STAY_UNCHANGED'; END IF;
END
$erp004$;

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


