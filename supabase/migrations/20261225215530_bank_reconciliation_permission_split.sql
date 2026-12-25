-- First vertical permission separation: bank reconciliation (not journal reversal).
-- Preserve current roles' legitimate UI access (accounts.view) and mutation access
-- (old reconciliation.manage); the old grant remains for legacy journal reversal.
-- Do not auto-expand broad grants on later role edits.
UPDATE public.roles
SET permissions = COALESCE(permissions, '[]'::jsonb)
  || CASE WHEN permissions ? 'accounts.view' THEN '["accounting.reconciliation.view"]'::jsonb ELSE '[]'::jsonb END
  || CASE WHEN permissions ? 'accounts.view' AND permissions ? 'accounting.reconciliation.manage'
      THEN '["accounting.reconciliation.create","accounting.reconciliation.edit","accounting.reconciliation.complete"]'::jsonb ELSE '[]'::jsonb END
WHERE permissions ? 'accounts.view';

-- Branch permissive predicates stay intact. Restrictive read policies deny a
-- branch member without the exact view grant, including direct REST reads.
CREATE POLICY bank_reconciliation_explicit_view ON public.bank_reconciliations
AS RESTRICTIVE FOR SELECT TO authenticated
USING ((SELECT public.can_permission('accounting.reconciliation.view')));
CREATE POLICY bank_statement_lines_explicit_view ON public.bank_statement_lines
AS RESTRICTIVE FOR SELECT TO authenticated
USING ((SELECT public.can_permission('accounting.reconciliation.view')));

-- All valid writes already use checked RPCs. Deny direct writes that could
-- bypass reconciliation arithmetic or approval independently of the UI.
REVOKE INSERT, UPDATE, DELETE ON public.bank_reconciliations, public.bank_statement_lines FROM PUBLIC, anon, authenticated;

DO $permission_split$
DECLARE
  definition text;
  source_body text;
BEGIN
  SELECT pg_get_functiondef('public.add_statement_line(uuid,date,text,numeric,text)'::regprocedure), prosrc
  INTO definition, source_body FROM pg_proc WHERE oid = 'public.add_statement_line(uuid,date,text,numeric,text)'::regprocedure;
  IF trim(source_body) <> trim($previous$
DECLARE
  v_recon record;
  v_line_id uuid;
  v_user_branch uuid;
BEGIN
  BEGIN
    IF p_amount IS NULL OR p_amount = 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_AMOUNT');
    END IF;

    SELECT id, branch_id, status INTO v_recon
    FROM public.bank_reconciliations WHERE id = p_reconciliation_id;
    IF v_recon.id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'RECONCILIATION_NOT_FOUND');
    END IF;
    IF v_recon.status <> 'open' THEN
      RETURN jsonb_build_object('success', false, 'error', 'RECONCILIATION_CLOSED', 'status', v_recon.status);
    END IF;

    IF NOT is_pos_admin() THEN
      IF NOT public.can_permission('accounting.reconciliation.manage') THEN
        RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED',
          'detail', 'Reconciliation requires the accountant or branch manager role.');
      END IF;
      SELECT branch_id INTO v_user_branch FROM public.users WHERE id = auth.uid();
      IF v_user_branch IS NOT NULL AND v_recon.branch_id <> v_user_branch THEN
        RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
      END IF;
    END IF;

    INSERT INTO public.bank_statement_lines (reconciliation_id, statement_date, description, reference, amount)
    VALUES (p_reconciliation_id, p_statement_date, p_description, p_reference, round(p_amount, 2))
    RETURNING id INTO v_line_id;

    RETURN jsonb_build_object('success', true, 'line_id', v_line_id);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$previous$) THEN
    RAISE EXCEPTION 'RECONCILIATION_PERMISSION_SOURCE_CHANGED:add_statement_line';
  END IF;
  IF strpos(definition, source_body) = 0 THEN
    RAISE EXCEPTION 'RECONCILIATION_PERMISSION_REPLACE_MISSING:add_statement_line';
  END IF;
  definition := replace(definition, source_body, $replacement$
DECLARE
  v_recon record;
  v_line_id uuid;
  v_user_branch uuid;
BEGIN
  BEGIN
    IF NOT public.can_permission('accounting.reconciliation.view') OR NOT public.can_permission('accounting.reconciliation.edit') THEN
      RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
    END IF;
    IF p_amount IS NULL OR p_amount = 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_AMOUNT');
    END IF;

    SELECT id, branch_id, status INTO v_recon
    FROM public.bank_reconciliations WHERE id = p_reconciliation_id;
    IF v_recon.id IS NULL OR v_recon.branch_id IS NULL OR NOT public.user_may_access_branch(v_recon.branch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'RECONCILIATION_NOT_FOUND');
    END IF;
    IF v_recon.status <> 'open' THEN
      RETURN jsonb_build_object('success', false, 'error', 'RECONCILIATION_CLOSED', 'status', v_recon.status);
    END IF;

    INSERT INTO public.bank_statement_lines (reconciliation_id, statement_date, description, reference, amount)
    VALUES (p_reconciliation_id, p_statement_date, p_description, p_reference, round(p_amount, 2))
    RETURNING id INTO v_line_id;

    RETURN jsonb_build_object('success', true, 'line_id', v_line_id);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$replacement$);
  EXECUTE definition;

  SELECT pg_get_functiondef('public.complete_bank_reconciliation(uuid)'::regprocedure), prosrc
  INTO definition, source_body FROM pg_proc WHERE oid = 'public.complete_bank_reconciliation(uuid)'::regprocedure;
  IF trim(source_body) <> trim($previous$
DECLARE
  v_recon record;
  v_total numeric(14,2);
  v_matched_total numeric(14,2);
  v_unmatched numeric(14,2);
  v_user_branch uuid;
BEGIN
  BEGIN
    SELECT id, branch_id, status, statement_balance, book_balance, difference
      INTO v_recon
    FROM public.bank_reconciliations WHERE id = p_reconciliation_id;
    IF v_recon.id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'RECONCILIATION_NOT_FOUND');
    END IF;
    IF v_recon.status = 'completed' THEN
      RETURN jsonb_build_object('success', false, 'error', 'ALREADY_COMPLETED');
    END IF;
    IF v_recon.status = 'cancelled' THEN
      RETURN jsonb_build_object('success', false, 'error', 'RECONCILIATION_CANCELLED');
    END IF;

    IF NOT (public.is_pos_admin() OR public.can_permission('accounting.reconciliation.manage')) THEN
      RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
    END IF;
    IF v_recon.branch_id IS NULL OR NOT public.user_may_access_branch(v_recon.branch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
    END IF;

    SELECT COALESCE(SUM(amount), 0),
           COALESCE(SUM(CASE WHEN matched_journal_entry_id IS NOT NULL THEN amount ELSE 0 END), 0)
    INTO v_total, v_matched_total
    FROM public.bank_statement_lines WHERE reconciliation_id = p_reconciliation_id;

    v_total := round(v_total, 2);
    v_unmatched := round(COALESCE(v_recon.difference, 0) - v_total, 2);

    IF round(v_unmatched, 2) <> 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'RECON_OUT_OF_BALANCE',
        'difference', round(v_recon.difference, 2), 'statement_lines', v_total,
        'outstanding', v_unmatched,
        'detail', 'The statement lines must explain the full difference between the statement and book balances.');
    END IF;

    UPDATE public.bank_reconciliations
      SET status = 'completed', closed_at = now()
      WHERE id = p_reconciliation_id;

    RETURN jsonb_build_object('success', true, 'reconciliation_id', p_reconciliation_id,
      'difference', round(v_recon.difference, 2), 'statement_lines_total', v_total,
      'matched_total', round(v_matched_total, 2));
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$previous$) THEN
    RAISE EXCEPTION 'RECONCILIATION_PERMISSION_SOURCE_CHANGED:complete_bank_reconciliation';
  END IF;
  IF strpos(definition, source_body) = 0 THEN
    RAISE EXCEPTION 'RECONCILIATION_PERMISSION_REPLACE_MISSING:complete_bank_reconciliation';
  END IF;
  definition := replace(definition, source_body, $replacement$
DECLARE
  v_recon record;
  v_total numeric(14,2);
  v_matched_total numeric(14,2);
  v_unmatched numeric(14,2);
  v_user_branch uuid;
BEGIN
  BEGIN
    IF NOT public.can_permission('accounting.reconciliation.view') OR NOT public.can_permission('accounting.reconciliation.complete') THEN
      RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
    END IF;
    SELECT id, branch_id, status, statement_balance, book_balance, difference
      INTO v_recon
    FROM public.bank_reconciliations WHERE id = p_reconciliation_id;
    IF v_recon.id IS NULL OR v_recon.branch_id IS NULL OR NOT public.user_may_access_branch(v_recon.branch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'RECONCILIATION_NOT_FOUND');
    END IF;
    IF v_recon.status = 'completed' THEN
      RETURN jsonb_build_object('success', false, 'error', 'ALREADY_COMPLETED');
    END IF;
    IF v_recon.status = 'cancelled' THEN
      RETURN jsonb_build_object('success', false, 'error', 'RECONCILIATION_CANCELLED');
    END IF;

    SELECT COALESCE(SUM(amount), 0),
           COALESCE(SUM(CASE WHEN matched_journal_entry_id IS NOT NULL THEN amount ELSE 0 END), 0)
    INTO v_total, v_matched_total
    FROM public.bank_statement_lines WHERE reconciliation_id = p_reconciliation_id;

    v_total := round(v_total, 2);
    v_unmatched := round(COALESCE(v_recon.difference, 0) - v_total, 2);

    IF round(v_unmatched, 2) <> 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'RECON_OUT_OF_BALANCE',
        'difference', round(v_recon.difference, 2), 'statement_lines', v_total,
        'outstanding', v_unmatched,
        'detail', 'The statement lines must explain the full difference between the statement and book balances.');
    END IF;

    UPDATE public.bank_reconciliations
      SET status = 'completed', closed_at = now()
      WHERE id = p_reconciliation_id;

    RETURN jsonb_build_object('success', true, 'reconciliation_id', p_reconciliation_id,
      'difference', round(v_recon.difference, 2), 'statement_lines_total', v_total,
      'matched_total', round(v_matched_total, 2));
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$replacement$);
  EXECUTE definition;

  SELECT pg_get_functiondef('public.create_bank_reconciliation(uuid,uuid,date,numeric)'::regprocedure), prosrc
  INTO definition, source_body FROM pg_proc WHERE oid = 'public.create_bank_reconciliation(uuid,uuid,date,numeric)'::regprocedure;
  IF trim(source_body) <> trim($previous$
DECLARE
  v_account record;
  v_user_branch uuid;
  v_book numeric(14,2);
  v_diff numeric(14,2);
  v_recon_id uuid;
BEGIN
  BEGIN
    IF p_statement_balance IS NULL OR p_statement_date IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_INPUT');
    END IF;

    IF NOT public.can_permission('accounting.reconciliation.manage') THEN
      RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED',
        'detail', 'Reconciliation requires the accountant or branch manager role.');
    END IF;

    IF NOT is_pos_admin() THEN
      SELECT branch_id INTO v_user_branch FROM users WHERE id = auth.uid();
      IF v_user_branch IS NOT NULL AND p_branch_id <> v_user_branch THEN
        RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
      END IF;
    END IF;

    SELECT t.id, t.account_id, t.is_active INTO v_account
    FROM public.treasury_accounts t
    WHERE t.id = p_treasury_account_id AND t.branch_id = p_branch_id;
    IF v_account.id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'TREASURY_ACCOUNT_NOT_FOUND');
    END IF;
    IF NOT v_account.is_active THEN
      RETURN jsonb_build_object('success', false, 'error', 'TREASURY_ACCOUNT_INACTIVE');
    END IF;

    -- Book balance of the underlying chart account up to the statement date
    SELECT COALESCE(SUM(jl.debit - jl.credit), 0)
    INTO v_book
    FROM public.journal_entry_lines jl
    JOIN public.journal_entries je ON je.id = jl.journal_entry_id
    WHERE jl.account_id = v_account.account_id
      AND je.branch_id = p_branch_id
      AND je.entry_date <= p_statement_date;

    v_book := round(v_book, 2);
    v_diff := round(p_statement_balance - v_book, 2);

    INSERT INTO public.bank_reconciliations (branch_id, treasury_account_id, statement_date,
      statement_balance, book_balance, difference, created_by)
    VALUES (p_branch_id, p_treasury_account_id, p_statement_date,
      round(p_statement_balance, 2), v_book, v_diff, auth.uid())
    RETURNING id INTO v_recon_id;

    RETURN jsonb_build_object('success', true, 'reconciliation_id', v_recon_id,
      'statement_date', p_statement_date, 'statement_balance', round(p_statement_balance, 2),
      'book_balance', v_book, 'difference', v_diff);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$previous$) THEN
    RAISE EXCEPTION 'RECONCILIATION_PERMISSION_SOURCE_CHANGED:create_bank_reconciliation';
  END IF;
  IF strpos(definition, source_body) = 0 THEN
    RAISE EXCEPTION 'RECONCILIATION_PERMISSION_REPLACE_MISSING:create_bank_reconciliation';
  END IF;
  definition := replace(definition, source_body, $replacement$
DECLARE
  v_account record;
  v_user_branch uuid;
  v_book numeric(14,2);
  v_diff numeric(14,2);
  v_recon_id uuid;
BEGIN
  BEGIN
    IF NOT public.can_permission('accounting.reconciliation.view') OR NOT public.can_permission('accounting.reconciliation.create') THEN
      RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
    END IF;
    IF p_statement_balance IS NULL OR p_statement_date IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_INPUT');
    END IF;

    IF p_branch_id IS NULL OR NOT public.user_may_access_branch(p_branch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
    END IF;

    SELECT t.id, t.account_id, t.is_active INTO v_account
    FROM public.treasury_accounts t
    WHERE t.id = p_treasury_account_id AND t.branch_id = p_branch_id;
    IF v_account.id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'TREASURY_ACCOUNT_NOT_FOUND');
    END IF;
    IF NOT v_account.is_active THEN
      RETURN jsonb_build_object('success', false, 'error', 'TREASURY_ACCOUNT_INACTIVE');
    END IF;

    -- Book balance of the underlying chart account up to the statement date
    SELECT COALESCE(SUM(jl.debit - jl.credit), 0)
    INTO v_book
    FROM public.journal_entry_lines jl
    JOIN public.journal_entries je ON je.id = jl.journal_entry_id
    WHERE jl.account_id = v_account.account_id
      AND je.branch_id = p_branch_id
      AND je.entry_date <= p_statement_date;

    v_book := round(v_book, 2);
    v_diff := round(p_statement_balance - v_book, 2);

    INSERT INTO public.bank_reconciliations (branch_id, treasury_account_id, statement_date,
      statement_balance, book_balance, difference, created_by)
    VALUES (p_branch_id, p_treasury_account_id, p_statement_date,
      round(p_statement_balance, 2), v_book, v_diff, auth.uid())
    RETURNING id INTO v_recon_id;

    RETURN jsonb_build_object('success', true, 'reconciliation_id', v_recon_id,
      'statement_date', p_statement_date, 'statement_balance', round(p_statement_balance, 2),
      'book_balance', v_book, 'difference', v_diff);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$replacement$);
  EXECUTE definition;

  SELECT pg_get_functiondef('public.match_bank_line(uuid,uuid)'::regprocedure), prosrc
  INTO definition, source_body FROM pg_proc WHERE oid = 'public.match_bank_line(uuid,uuid)'::regprocedure;
  IF trim(source_body) <> trim($previous$
DECLARE
  v_line record;
  v_account uuid;
  v_matched boolean;
  v_entry_amount numeric(14,2);
  v_line_amount numeric(14,2);
  v_user_branch uuid;
BEGIN
  BEGIN
    SELECT l.id, l.reconciliation_id, l.amount, r.status, r.treasury_account_id, r.branch_id
      INTO v_line
    FROM public.bank_statement_lines l
    JOIN public.bank_reconciliations r ON r.id = l.reconciliation_id
    WHERE l.id = p_line_id;
    IF v_line.id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'LINE_NOT_FOUND');
    END IF;
    IF v_line.status <> 'open' THEN
      RETURN jsonb_build_object('success', false, 'error', 'RECONCILIATION_CLOSED');
    END IF;

    IF NOT is_pos_admin() THEN
      IF NOT public.can_permission('accounting.reconciliation.manage') THEN
        RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED',
          'detail', 'Reconciliation requires the accountant or branch manager role.');
      END IF;
      SELECT branch_id INTO v_user_branch FROM public.users WHERE id = auth.uid();
      IF v_user_branch IS NOT NULL AND v_line.branch_id <> v_user_branch THEN
        RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
      END IF;
    END IF;

    SELECT t.account_id INTO v_account
    FROM public.treasury_accounts t WHERE t.id = v_line.treasury_account_id;

    -- The journal entry must affect this bank account in the same branch
    SELECT EXISTS (
      SELECT 1 FROM public.journal_entry_lines jl
      JOIN public.journal_entries je ON je.id = jl.journal_entry_id
      WHERE jl.journal_entry_id = p_journal_entry_id
        AND jl.account_id = v_account
        AND je.branch_id = v_line.branch_id
    ) INTO v_matched;

    IF NOT v_matched THEN
      RETURN jsonb_build_object('success', false, 'error', 'ENTRY_NOT_ON_ACCOUNT',
        'detail', 'The journal entry does not post to this bank account in this branch.');
    END IF;

    -- The entry's net effect on the account must equal the statement line amount
    SELECT round(SUM(jl.debit - jl.credit), 2)
    INTO v_entry_amount
    FROM public.journal_entry_lines jl
    WHERE jl.journal_entry_id = p_journal_entry_id AND jl.account_id = v_account;

    v_line_amount := round(v_line.amount, 2);
    IF round(COALESCE(v_entry_amount, 0), 2) <> v_line_amount THEN
      RETURN jsonb_build_object('success', false, 'error', 'AMOUNT_MISMATCH',
        'entry_amount', round(COALESCE(v_entry_amount, 0), 2), 'statement_amount', v_line_amount,
        'detail', 'The journal entry effect on the bank account must equal the statement line amount.');
    END IF;

    UPDATE public.bank_statement_lines
      SET matched_journal_entry_id = p_journal_entry_id
      WHERE id = p_line_id;

    RETURN jsonb_build_object('success', true, 'line_id', p_line_id, 'journal_entry_id', p_journal_entry_id);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$previous$) THEN
    RAISE EXCEPTION 'RECONCILIATION_PERMISSION_SOURCE_CHANGED:match_bank_line';
  END IF;
  IF strpos(definition, source_body) = 0 THEN
    RAISE EXCEPTION 'RECONCILIATION_PERMISSION_REPLACE_MISSING:match_bank_line';
  END IF;
  definition := replace(definition, source_body, $replacement$
DECLARE
  v_line record;
  v_account uuid;
  v_matched boolean;
  v_entry_amount numeric(14,2);
  v_line_amount numeric(14,2);
  v_user_branch uuid;
BEGIN
  BEGIN
    IF NOT public.can_permission('accounting.reconciliation.view') OR NOT public.can_permission('accounting.reconciliation.edit') THEN
      RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
    END IF;
    SELECT l.id, l.reconciliation_id, l.amount, r.status, r.treasury_account_id, r.branch_id
      INTO v_line
    FROM public.bank_statement_lines l
    JOIN public.bank_reconciliations r ON r.id = l.reconciliation_id
    WHERE l.id = p_line_id;
    IF v_line.id IS NULL OR v_line.branch_id IS NULL OR NOT public.user_may_access_branch(v_line.branch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'LINE_NOT_FOUND');
    END IF;
    IF v_line.status <> 'open' THEN
      RETURN jsonb_build_object('success', false, 'error', 'RECONCILIATION_CLOSED');
    END IF;

    SELECT t.account_id INTO v_account
    FROM public.treasury_accounts t WHERE t.id = v_line.treasury_account_id;

    -- The journal entry must affect this bank account in the same branch
    SELECT EXISTS (
      SELECT 1 FROM public.journal_entry_lines jl
      JOIN public.journal_entries je ON je.id = jl.journal_entry_id
      WHERE jl.journal_entry_id = p_journal_entry_id
        AND jl.account_id = v_account
        AND je.branch_id = v_line.branch_id
    ) INTO v_matched;

    IF NOT v_matched THEN
      RETURN jsonb_build_object('success', false, 'error', 'ENTRY_NOT_ON_ACCOUNT',
        'detail', 'The journal entry does not post to this bank account in this branch.');
    END IF;

    -- The entry's net effect on the account must equal the statement line amount
    SELECT round(SUM(jl.debit - jl.credit), 2)
    INTO v_entry_amount
    FROM public.journal_entry_lines jl
    WHERE jl.journal_entry_id = p_journal_entry_id AND jl.account_id = v_account;

    v_line_amount := round(v_line.amount, 2);
    IF round(COALESCE(v_entry_amount, 0), 2) <> v_line_amount THEN
      RETURN jsonb_build_object('success', false, 'error', 'AMOUNT_MISMATCH',
        'entry_amount', round(COALESCE(v_entry_amount, 0), 2), 'statement_amount', v_line_amount,
        'detail', 'The journal entry effect on the bank account must equal the statement line amount.');
    END IF;

    UPDATE public.bank_statement_lines
      SET matched_journal_entry_id = p_journal_entry_id
      WHERE id = p_line_id;

    RETURN jsonb_build_object('success', true, 'line_id', p_line_id, 'journal_entry_id', p_journal_entry_id);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$replacement$);
  EXECUTE definition;

  SELECT pg_get_functiondef('public.get_bank_reconciliation(uuid)'::regprocedure), prosrc
  INTO definition, source_body FROM pg_proc WHERE oid = 'public.get_bank_reconciliation(uuid)'::regprocedure;
  IF trim(source_body) <> trim($previous$
DECLARE
  v_header jsonb;
  v_lines jsonb;
  v_candidates jsonb;
BEGIN
  SELECT jsonb_build_object(
    'id', r.id, 'branch_id', r.branch_id, 'treasury_account_id', r.treasury_account_id,
    'statement_date', r.statement_date, 'statement_balance', r.statement_balance,
    'book_balance', r.book_balance, 'difference', r.difference, 'status', r.status,
    'closed_at', r.closed_at, 'account_name', t.account_name, 'code', a.code
  )
  INTO v_header
  FROM public.bank_reconciliations r
  JOIN public.treasury_accounts t ON t.id = r.treasury_account_id
  JOIN public.chart_of_accounts a ON a.id = t.account_id
  WHERE r.id = p_reconciliation_id;

  IF v_header IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'RECONCILIATION_NOT_FOUND');
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
    'id', l.id, 'statement_date', l.statement_date, 'description', l.description,
    'reference', l.reference, 'amount', l.amount, 'matched_journal_entry_id', l.matched_journal_entry_id
  ) ORDER BY l.statement_date, l.id)
  INTO v_lines
  FROM public.bank_statement_lines l
  WHERE l.reconciliation_id = p_reconciliation_id;

  -- Book candidates: posted journal entries touching this bank account
  SELECT jsonb_agg(s.candidate ORDER BY s.candidate->>'entry_date', s.candidate->>'id')
  INTO v_candidates
  FROM (
    SELECT jsonb_build_object(
      'id', je.id, 'entry_number', je.entry_number, 'entry_date', je.entry_date,
      'reference_type', je.reference_type, 'reference_number', je.reference_number,
      'description', je.description,
      'amount', round(COALESCE(SUM(CASE WHEN jl.account_id = a.id THEN jl.debit - jl.credit ELSE 0 END), 0), 2)
    ) AS candidate
    FROM public.journal_entries je
    JOIN public.journal_entry_lines jl ON jl.journal_entry_id = je.id
    JOIN public.bank_reconciliations r ON r.id = p_reconciliation_id
    JOIN public.treasury_accounts t ON t.id = r.treasury_account_id
    JOIN public.chart_of_accounts a ON a.id = t.account_id
    WHERE je.branch_id = r.branch_id
      AND je.entry_date <= r.statement_date
      AND jl.account_id = a.id
    GROUP BY je.id, je.entry_number, je.entry_date, je.reference_type, je.reference_number, je.description
  ) s;

  RETURN jsonb_build_object('success', true, 'header', v_header,
    'statement_lines', COALESCE(v_lines, '[]'::jsonb), 'book_candidates', COALESCE(v_candidates, '[]'::jsonb));
END;
$previous$) THEN
    RAISE EXCEPTION 'RECONCILIATION_PERMISSION_SOURCE_CHANGED:get_bank_reconciliation';
  END IF;
  IF strpos(definition, source_body) = 0 THEN
    RAISE EXCEPTION 'RECONCILIATION_PERMISSION_REPLACE_MISSING:get_bank_reconciliation';
  END IF;
  definition := replace(definition, source_body, $replacement$
DECLARE
  v_header jsonb;
  v_lines jsonb;
  v_candidates jsonb;
BEGIN
  IF NOT public.can_permission('accounting.reconciliation.view') THEN
    RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
  END IF;
  SELECT jsonb_build_object(
    'id', r.id, 'branch_id', r.branch_id, 'treasury_account_id', r.treasury_account_id,
    'statement_date', r.statement_date, 'statement_balance', r.statement_balance,
    'book_balance', r.book_balance, 'difference', r.difference, 'status', r.status,
    'closed_at', r.closed_at, 'account_name', t.account_name, 'code', a.code
  )
  INTO v_header
  FROM public.bank_reconciliations r
  JOIN public.treasury_accounts t ON t.id = r.treasury_account_id
  JOIN public.chart_of_accounts a ON a.id = t.account_id
  WHERE r.id = p_reconciliation_id;

  IF v_header IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'RECONCILIATION_NOT_FOUND');
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
    'id', l.id, 'statement_date', l.statement_date, 'description', l.description,
    'reference', l.reference, 'amount', l.amount, 'matched_journal_entry_id', l.matched_journal_entry_id
  ) ORDER BY l.statement_date, l.id)
  INTO v_lines
  FROM public.bank_statement_lines l
  WHERE l.reconciliation_id = p_reconciliation_id;

  -- Book candidates: posted journal entries touching this bank account
  SELECT jsonb_agg(s.candidate ORDER BY s.candidate->>'entry_date', s.candidate->>'id')
  INTO v_candidates
  FROM (
    SELECT jsonb_build_object(
      'id', je.id, 'entry_number', je.entry_number, 'entry_date', je.entry_date,
      'reference_type', je.reference_type, 'reference_number', je.reference_number,
      'description', je.description,
      'amount', round(COALESCE(SUM(CASE WHEN jl.account_id = a.id THEN jl.debit - jl.credit ELSE 0 END), 0), 2)
    ) AS candidate
    FROM public.journal_entries je
    JOIN public.journal_entry_lines jl ON jl.journal_entry_id = je.id
    JOIN public.bank_reconciliations r ON r.id = p_reconciliation_id
    JOIN public.treasury_accounts t ON t.id = r.treasury_account_id
    JOIN public.chart_of_accounts a ON a.id = t.account_id
    WHERE je.branch_id = r.branch_id
      AND je.entry_date <= r.statement_date
      AND jl.account_id = a.id
    GROUP BY je.id, je.entry_number, je.entry_date, je.reference_type, je.reference_number, je.description
  ) s;

  RETURN jsonb_build_object('success', true, 'header', v_header,
    'statement_lines', COALESCE(v_lines, '[]'::jsonb), 'book_candidates', COALESCE(v_candidates, '[]'::jsonb));
END;
$replacement$);
  EXECUTE definition;
END;
$permission_split$;
