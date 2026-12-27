-- Separate opening-balance preview from posting. No accounting or table-policy changes.
-- Carry forward equivalent effective rights once; future broad grants do not imply these rights.
DO $opening_permissions$
DECLARE
  definition text;
  source_body text;
  role_count bigint;
  view_count bigint;
  post_count bigint;
  old_grants jsonb;
BEGIN
  LOCK TABLE public.roles IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.roles WHERE permissions IS NULL OR jsonb_typeof(permissions) <> 'array') THEN
    RAISE EXCEPTION 'OPENING_BALANCE_ROLE_PERMISSION_SHAPE';
  END IF;
  IF EXISTS (SELECT 1 FROM public.roles r CROSS JOIN LATERAL jsonb_array_elements(r.permissions) elem WHERE jsonb_typeof(elem) <> 'string') THEN
    RAISE EXCEPTION 'OPENING_BALANCE_ROLE_PERMISSION_SHAPE';
  END IF;
  IF EXISTS (SELECT 1 FROM public.roles WHERE (permissions ? 'accounts.manage' AND NOT (permissions ? 'accounts.view')) OR permissions ? 'accounting.opening_balances.view' OR permissions ? 'accounting.opening_balances.post') THEN
    RAISE EXCEPTION 'OPENING_BALANCE_PERMISSION_PARITY_REVIEW_REQUIRED';
  END IF;
  SELECT count(*),count(*) FILTER (WHERE permissions ? 'accounts.view'),count(*) FILTER (WHERE permissions ? 'accounts.manage') INTO role_count,view_count,post_count FROM public.roles;

  SELECT jsonb_object_agg(role, permissions) INTO old_grants FROM public.roles;
  UPDATE public.roles SET permissions = permissions || CASE WHEN permissions ? 'accounts.manage' THEN '["accounting.opening_balances.view","accounting.opening_balances.post"]'::jsonb ELSE '["accounting.opening_balances.view"]'::jsonb END
  WHERE permissions ? 'accounts.view';

  IF (SELECT jsonb_object_agg(role, permissions - 'accounting.opening_balances.view' - 'accounting.opening_balances.post') FROM public.roles) IS DISTINCT FROM old_grants
    OR (SELECT count(*) FROM public.roles) <> role_count
    OR (SELECT count(*) FROM public.roles WHERE permissions ? 'accounting.opening_balances.view') <> view_count
    OR (SELECT count(*) FROM public.roles WHERE permissions ? 'accounting.opening_balances.post') <> post_count
    OR EXISTS (SELECT 1 FROM public.roles WHERE (permissions ? 'accounting.opening_balances.view') IS DISTINCT FROM (permissions ? 'accounts.view') OR (permissions ? 'accounting.opening_balances.post') IS DISTINCT FROM (permissions ? 'accounts.manage')) THEN
    RAISE EXCEPTION 'OPENING_BALANCE_PERMISSION_PARITY_FAILED';
  END IF;

  SELECT pg_get_functiondef(oid), prosrc INTO definition, source_body FROM pg_proc WHERE oid = 'public.preview_opening_balances(uuid)'::regprocedure;
  IF source_body IS NULL OR trim(source_body) <> trim($previous$
DECLARE
  v_finished numeric(14,2):=0;
  v_raw numeric(14,2):=0;
  v_entry record;
BEGIN
  IF auth.uid() IS NULL OR p_branch_id IS NULL THEN
    RETURN jsonb_build_object('success',false,'error','AUTH_OR_BRANCH_REQUIRED');
  END IF;
  IF NOT public.user_may_access_branch(p_branch_id)
     OR NOT (public.is_pos_admin() OR public.can_permission('accounts.view')) THEN
    RETURN jsonb_build_object('success',false,'error','NOT_ALLOWED');
  END IF;

  SELECT round(COALESCE(SUM(quantity*unit_cost),0),2) INTO v_finished
  FROM public.inventory_batches WHERE branch_id=p_branch_id;
  SELECT round(COALESCE(SUM(quantity*unit_cost),0),2) INTO v_raw
  FROM public.raw_material_batches WHERE branch_id=p_branch_id;

  SELECT id,entry_number,entry_date
    INTO v_entry
  FROM public.journal_entries
  WHERE branch_id=p_branch_id AND reference_type='opening'
  ORDER BY created_at LIMIT 1;

  RETURN jsonb_build_object(
    'success',true,'branch_id',p_branch_id,
    'finished',v_finished,'raw',v_raw,
    'total',round(v_finished+v_raw,2),
    'has_opening',v_entry.id IS NOT NULL,
    'can_post',v_entry.id IS NULL AND (v_finished+v_raw)>0,
    'opening_entry',CASE WHEN v_entry.id IS NOT NULL THEN
      jsonb_build_object('id',v_entry.id,'entry_number',v_entry.entry_number,
        'entry_date',v_entry.entry_date)
      ELSE NULL END
  );
END;
$previous$) OR strpos(definition, source_body) = 0 THEN
    RAISE EXCEPTION 'OPENING_BALANCE_PERMISSION_SOURCE_CHANGED:preview_opening_balances';
  END IF;
  definition := replace(definition,source_body,$replacement$
DECLARE
  v_finished numeric(14,2):=0;
  v_raw numeric(14,2):=0;
  v_entry record;
BEGIN
  IF auth.uid() IS NULL OR p_branch_id IS NULL THEN
    RETURN jsonb_build_object('success',false,'error','AUTH_OR_BRANCH_REQUIRED');
  END IF;
  IF NOT public.user_may_access_branch(p_branch_id)
     OR NOT (public.is_pos_admin() OR public.can_permission('accounting.opening_balances.view')) THEN
    RETURN jsonb_build_object('success',false,'error','NOT_ALLOWED');
  END IF;

  SELECT round(COALESCE(SUM(quantity*unit_cost),0),2) INTO v_finished
  FROM public.inventory_batches WHERE branch_id=p_branch_id;
  SELECT round(COALESCE(SUM(quantity*unit_cost),0),2) INTO v_raw
  FROM public.raw_material_batches WHERE branch_id=p_branch_id;

  SELECT id,entry_number,entry_date
    INTO v_entry
  FROM public.journal_entries
  WHERE branch_id=p_branch_id AND reference_type='opening'
  ORDER BY created_at LIMIT 1;

  RETURN jsonb_build_object(
    'success',true,'branch_id',p_branch_id,
    'finished',v_finished,'raw',v_raw,
    'total',round(v_finished+v_raw,2),
    'has_opening',v_entry.id IS NOT NULL,
    'can_post',v_entry.id IS NULL AND (v_finished+v_raw)>0,
    'opening_entry',CASE WHEN v_entry.id IS NOT NULL THEN
      jsonb_build_object('id',v_entry.id,'entry_number',v_entry.entry_number,
        'entry_date',v_entry.entry_date)
      ELSE NULL END
  );
END;
$replacement$);
  EXECUTE definition;

  SELECT pg_get_functiondef(oid), prosrc INTO definition, source_body FROM pg_proc WHERE oid = 'public.seed_opening_balances(uuid)'::regprocedure;
  IF source_body IS NULL OR trim(source_body) <> trim($previous$
DECLARE
  v_finished numeric(14,2);
  v_raw numeric(14,2);
  v_lines jsonb := '[]'::jsonb;
  v_total numeric(14,2) := 0;
BEGIN
  BEGIN
    IF NOT public.user_may_access_branch(p_branch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
    END IF;
    PERFORM public.seed_treasury_accounts(p_branch_id);
    IF NOT (public.is_pos_admin() OR public.can_permission('accounts.manage')) THEN
      RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.journal_entries
      WHERE branch_id = p_branch_id AND reference_type = 'opening'
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'OPENING_ALREADY_EXISTS');
    END IF;

    SELECT COALESCE(SUM(b.quantity * b.unit_cost), 0) INTO v_finished
    FROM public.inventory_batches b WHERE b.branch_id = p_branch_id;

    SELECT COALESCE(SUM(b.quantity * b.unit_cost), 0) INTO v_raw
    FROM public.raw_material_batches b WHERE b.branch_id = p_branch_id;

    v_total := round(v_finished + v_raw, 2);
    IF v_total <= 0 THEN
      RETURN jsonb_build_object('success', true, 'skipped', true, 'total', 0);
    END IF;

    IF v_finished > 0 THEN
      v_lines := v_lines || jsonb_build_object('account_key', 'inventory_fg', 'debit', round(v_finished, 2), 'credit', 0, 'note', 'رصيد افتتاحي للمخزون');
    END IF;
    IF v_raw > 0 THEN
      v_lines := v_lines || jsonb_build_object('account_key', 'inventory_rm', 'debit', round(v_raw, 2), 'credit', 0, 'note', 'رصيد افتتاحي للمواد الخام');
    END IF;
    v_lines := v_lines || jsonb_build_object('account_key', 'capital', 'debit', 0, 'credit', v_total, 'note', 'رصيد افتتاحي');

    PERFORM public._post_journal_entry(p_branch_id, 'opening', NULL, 'OPENING',
      'رصيد افتتاحي للمخزون', v_lines);

    RETURN jsonb_build_object('success', true, 'total', v_total, 'finished', v_finished, 'raw', v_raw);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$previous$) OR strpos(definition, source_body) = 0 THEN
    RAISE EXCEPTION 'OPENING_BALANCE_PERMISSION_SOURCE_CHANGED:seed_opening_balances';
  END IF;
  definition := replace(definition,source_body,$replacement$
DECLARE
  v_finished numeric(14,2);
  v_raw numeric(14,2);
  v_lines jsonb := '[]'::jsonb;
  v_total numeric(14,2) := 0;
BEGIN
  BEGIN
    IF NOT public.user_may_access_branch(p_branch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
    END IF;
    IF NOT (public.is_pos_admin() OR (public.can_permission('accounting.opening_balances.view') AND public.can_permission('accounting.opening_balances.post'))) THEN
      RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
    END IF;
    PERFORM public.seed_treasury_accounts(p_branch_id);

    IF EXISTS (
      SELECT 1 FROM public.journal_entries
      WHERE branch_id = p_branch_id AND reference_type = 'opening'
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'OPENING_ALREADY_EXISTS');
    END IF;

    SELECT COALESCE(SUM(b.quantity * b.unit_cost), 0) INTO v_finished
    FROM public.inventory_batches b WHERE b.branch_id = p_branch_id;

    SELECT COALESCE(SUM(b.quantity * b.unit_cost), 0) INTO v_raw
    FROM public.raw_material_batches b WHERE b.branch_id = p_branch_id;

    v_total := round(v_finished + v_raw, 2);
    IF v_total <= 0 THEN
      RETURN jsonb_build_object('success', true, 'skipped', true, 'total', 0);
    END IF;

    IF v_finished > 0 THEN
      v_lines := v_lines || jsonb_build_object('account_key', 'inventory_fg', 'debit', round(v_finished, 2), 'credit', 0, 'note', 'رصيد افتتاحي للمخزون');
    END IF;
    IF v_raw > 0 THEN
      v_lines := v_lines || jsonb_build_object('account_key', 'inventory_rm', 'debit', round(v_raw, 2), 'credit', 0, 'note', 'رصيد افتتاحي للمواد الخام');
    END IF;
    v_lines := v_lines || jsonb_build_object('account_key', 'capital', 'debit', 0, 'credit', v_total, 'note', 'رصيد افتتاحي');

    PERFORM public._post_journal_entry(p_branch_id, 'opening', NULL, 'OPENING',
      'رصيد افتتاحي للمخزون', v_lines);

    RETURN jsonb_build_object('success', true, 'total', v_total, 'finished', v_finished, 'raw', v_raw);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$replacement$);
  EXECUTE definition;
END;
$opening_permissions$;
