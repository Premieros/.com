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
    ($p$public.add_inventory_batch(uuid,uuid,uuid,numeric,numeric,text,date,date,text,text)$p$, $p$9058b37128d66b5844eebf11238a2cdd$p$, $p$8aa1d60d4275aecc5c4a93936d4a2fa8$p$, $p$IF v_user_branch IS NOT NULL AND v_user_branch <> p_branch_id THEN$p$, $p$IF v_user_branch IS NULL OR p_branch_id IS NULL OR v_user_branch IS DISTINCT FROM p_branch_id THEN$p$, $p$$p$, $p$$p$, $p$$p$, true),
    ($p$public.adjust_raw_stock(uuid,uuid,numeric,text)$p$, $p$91faea9075433c7452c440101ef7d35f$p$, $p$2074e025400bb77c5c6bdd2c48b76102$p$, $p$IF v_user_branch IS NOT NULL AND p_branch_id <> v_user_branch THEN$p$, $p$IF v_user_branch IS NULL OR p_branch_id IS NULL OR v_user_branch IS DISTINCT FROM p_branch_id THEN$p$, $p$$p$, $p$$p$, $p$$p$, true),
    ($p$public.adjust_stock(uuid,numeric,text)$p$, $p$9ea5c05dc03725956e8805f002c293e0$p$, $p$c1fb14090a9f562605803fe1795d3cb8$p$, $p$IF v_user_branch IS NOT NULL AND v_inv.branch_id IS NOT NULL AND v_user_branch <> v_inv.branch_id THEN$p$, $p$IF v_user_branch IS NULL OR v_inv.branch_id IS NULL OR v_user_branch IS DISTINCT FROM v_inv.branch_id THEN$p$, $p$$p$, $p$$p$, $p$$p$, true),
    ($p$public._process_refund_single_core(uuid,jsonb,text)$p$, $p$fa8c78f31e7337c8e4a06e4461b84d45$p$, $p$946cebe32dc007556999a720bd1c1c7f$p$, $p$    -- Branch isolation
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
    ($p$public.process_purchase_return(uuid,jsonb,text)$p$, $p$b4cda6513ebe77a5fb656f5f5e136a5d$p$, $p$e29297ffe325b2141b3df00c3ba6dcb8$p$, $p$    SELECT branch_id INTO v_user_branch FROM users WHERE id = auth.uid();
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
      after_text := replace(before_text, target.new_patch, target.old_patch);
    ELSE
      after_text := replace(replace(before_text, target.early_guard || target.early_anchor, target.early_anchor), target.late_anchor, target.old_patch || target.late_anchor);
    END IF;
    -- PostgreSQL 17 has no built-in MIN(uuid); the cardinality check is unchanged.
    IF target.signature = 'public.adjust_raw_stock(uuid,uuid,numeric,text)' THEN
      after_text := replace(after_text, 'SELECT count(*),min(id::text)::uuid INTO v_warehouse_count,v_warehouse_id', 'SELECT count(*),min(id) INTO v_warehouse_count,v_warehouse_id');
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
