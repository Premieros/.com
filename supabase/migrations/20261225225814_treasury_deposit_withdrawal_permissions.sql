-- Split treasury deposit/withdraw from chart-of-accounts administration and transfer.
-- Existing visible and executable authorizations are grandfathered once.
UPDATE public.roles SET permissions = permissions || '["accounting.treasury.deposit","accounting.treasury.withdraw"]'::jsonb
WHERE permissions ?& ARRAY['accounts.view','accounts.manage','accounting.treasury.transfer'];

-- Deposits/withdrawals must use the checked atomic journal RPC, not direct REST.
-- Other treasury transaction types keep their existing policy for separate review.
CREATE POLICY treasury_deposit_withdraw_rpc_insert ON public.treasury_transactions
AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (transaction_type NOT IN ('deposit','withdrawal'));
CREATE POLICY treasury_deposit_withdraw_rpc_update ON public.treasury_transactions
AS RESTRICTIVE FOR UPDATE TO authenticated USING (transaction_type NOT IN ('deposit','withdrawal'))
WITH CHECK (transaction_type NOT IN ('deposit','withdrawal'));

DO $treasury_split$
DECLARE
  definition text;
  source_body text;
BEGIN
  SELECT pg_get_functiondef('public.process_treasury_deposit(uuid,uuid,numeric,text)'::regprocedure), prosrc
  INTO definition, source_body FROM pg_proc WHERE oid='public.process_treasury_deposit(uuid,uuid,numeric,text)'::regprocedure;
  IF trim(source_body) <> trim($previous$
DECLARE
  v_guard jsonb;
  v_account record;
  v_number text;
  v_tx_id uuid;
  v_lines jsonb := '[]'::jsonb;
BEGIN
  BEGIN
    v_guard := public._treasury_guard(p_branch_id, p_account_id, p_amount);
    IF NOT (v_guard->>'ok')::boolean THEN
      RETURN v_guard;
    END IF;

    SELECT id, account_id INTO v_account FROM public.treasury_accounts WHERE id = p_account_id;

    v_number := (public.next_document_number('treasury')->>'number')::text;

    INSERT INTO public.treasury_transactions (branch_id, transaction_type, to_account_id, amount, reference_number, notes, created_by)
    VALUES (p_branch_id, 'deposit', p_account_id, p_amount, v_number, p_notes, auth.uid())
    RETURNING id INTO v_tx_id;

    v_lines := v_lines || jsonb_build_object('account_code', (SELECT code FROM public.chart_of_accounts WHERE id = v_account.account_id),
      'debit', round(p_amount, 2), 'credit', 0, 'note', 'إيداع ' || v_number);
    v_lines := v_lines || jsonb_build_object('account_key', 'capital',
      'debit', 0, 'credit', round(p_amount, 2), 'note', 'إيداع ' || v_number);

    PERFORM public._post_journal_entry(p_branch_id, 'treasury_deposit', v_tx_id, v_number,
      'إيداع خزينة ' || v_number, v_lines);

    RETURN jsonb_build_object('success', true, 'transaction_id', v_tx_id, 'reference_number', v_number);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$previous$) OR strpos(definition, source_body)=0 THEN
    RAISE EXCEPTION 'TREASURY_PERMISSION_SOURCE_CHANGED:process_treasury_deposit';
  END IF;
  definition := replace(definition, source_body, $replacement$
DECLARE
  v_account record;
  v_number text;
  v_tx_id uuid;
  v_lines jsonb := '[]'::jsonb;
BEGIN
  BEGIN
    IF auth.uid() IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
    END IF;
    IF NOT public.can_permission('accounts.view') OR NOT public.can_permission('accounting.treasury.deposit') THEN
      RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
    END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_AMOUNT');
    END IF;
    IF p_branch_id IS NULL OR NOT public.user_may_access_branch(p_branch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
    END IF;
    SELECT id, account_id, is_active INTO v_account FROM public.treasury_accounts
      WHERE id = p_account_id AND branch_id = p_branch_id;
    IF v_account.id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'TREASURY_ACCOUNT_NOT_FOUND');
    END IF;
    IF NOT v_account.is_active THEN
      RETURN jsonb_build_object('success', false, 'error', 'TREASURY_ACCOUNT_INACTIVE');
    END IF;

    v_number := (public.next_document_number('treasury')->>'number')::text;

    INSERT INTO public.treasury_transactions (branch_id, transaction_type, to_account_id, amount, reference_number, notes, created_by)
    VALUES (p_branch_id, 'deposit', p_account_id, p_amount, v_number, p_notes, auth.uid())
    RETURNING id INTO v_tx_id;

    v_lines := v_lines || jsonb_build_object('account_code', (SELECT code FROM public.chart_of_accounts WHERE id = v_account.account_id),
      'debit', round(p_amount, 2), 'credit', 0, 'note', 'إيداع ' || v_number);
    v_lines := v_lines || jsonb_build_object('account_key', 'capital',
      'debit', 0, 'credit', round(p_amount, 2), 'note', 'إيداع ' || v_number);

    PERFORM public._post_journal_entry(p_branch_id, 'treasury_deposit', v_tx_id, v_number,
      'إيداع خزينة ' || v_number, v_lines);

    RETURN jsonb_build_object('success', true, 'transaction_id', v_tx_id, 'reference_number', v_number);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$replacement$);
  EXECUTE definition;

  SELECT pg_get_functiondef('public.process_treasury_withdrawal(uuid,uuid,numeric,text)'::regprocedure), prosrc
  INTO definition, source_body FROM pg_proc WHERE oid='public.process_treasury_withdrawal(uuid,uuid,numeric,text)'::regprocedure;
  IF trim(source_body) <> trim($previous$
DECLARE
  v_guard jsonb;
  v_account record;
  v_number text;
  v_tx_id uuid;
  v_lines jsonb := '[]'::jsonb;
BEGIN
  BEGIN
    v_guard := public._treasury_guard(p_branch_id, p_account_id, p_amount);
    IF NOT (v_guard->>'ok')::boolean THEN
      RETURN v_guard;
    END IF;

    SELECT id, account_id INTO v_account FROM public.treasury_accounts WHERE id = p_account_id;

    v_number := (public.next_document_number('treasury')->>'number')::text;

    INSERT INTO public.treasury_transactions (branch_id, transaction_type, from_account_id, amount, reference_number, notes, created_by)
    VALUES (p_branch_id, 'withdrawal', p_account_id, p_amount, v_number, p_notes, auth.uid())
    RETURNING id INTO v_tx_id;

    v_lines := v_lines || jsonb_build_object('account_key', 'capital',
      'debit', round(p_amount, 2), 'credit', 0, 'note', 'سحب ' || v_number);
    v_lines := v_lines || jsonb_build_object('account_code', (SELECT code FROM public.chart_of_accounts WHERE id = v_account.account_id),
      'debit', 0, 'credit', round(p_amount, 2), 'note', 'سحب ' || v_number);

    PERFORM public._post_journal_entry(p_branch_id, 'treasury_withdrawal', v_tx_id, v_number,
      'سحب خزينة ' || v_number, v_lines);

    RETURN jsonb_build_object('success', true, 'transaction_id', v_tx_id, 'reference_number', v_number);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$previous$) OR strpos(definition, source_body)=0 THEN
    RAISE EXCEPTION 'TREASURY_PERMISSION_SOURCE_CHANGED:process_treasury_withdrawal';
  END IF;
  definition := replace(definition, source_body, $replacement$
DECLARE
  v_account record;
  v_number text;
  v_tx_id uuid;
  v_lines jsonb := '[]'::jsonb;
BEGIN
  BEGIN
    IF auth.uid() IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
    END IF;
    IF NOT public.can_permission('accounts.view') OR NOT public.can_permission('accounting.treasury.withdraw') THEN
      RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
    END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_AMOUNT');
    END IF;
    IF p_branch_id IS NULL OR NOT public.user_may_access_branch(p_branch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
    END IF;
    SELECT id, account_id, is_active INTO v_account FROM public.treasury_accounts
      WHERE id = p_account_id AND branch_id = p_branch_id;
    IF v_account.id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'TREASURY_ACCOUNT_NOT_FOUND');
    END IF;
    IF NOT v_account.is_active THEN
      RETURN jsonb_build_object('success', false, 'error', 'TREASURY_ACCOUNT_INACTIVE');
    END IF;

    v_number := (public.next_document_number('treasury')->>'number')::text;

    INSERT INTO public.treasury_transactions (branch_id, transaction_type, from_account_id, amount, reference_number, notes, created_by)
    VALUES (p_branch_id, 'withdrawal', p_account_id, p_amount, v_number, p_notes, auth.uid())
    RETURNING id INTO v_tx_id;

    v_lines := v_lines || jsonb_build_object('account_key', 'capital',
      'debit', round(p_amount, 2), 'credit', 0, 'note', 'سحب ' || v_number);
    v_lines := v_lines || jsonb_build_object('account_code', (SELECT code FROM public.chart_of_accounts WHERE id = v_account.account_id),
      'debit', 0, 'credit', round(p_amount, 2), 'note', 'سحب ' || v_number);

    PERFORM public._post_journal_entry(p_branch_id, 'treasury_withdrawal', v_tx_id, v_number,
      'سحب خزينة ' || v_number, v_lines);

    RETURN jsonb_build_object('success', true, 'transaction_id', v_tx_id, 'reference_number', v_number);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$replacement$);
  EXECUTE definition;

END;
$treasury_split$;
