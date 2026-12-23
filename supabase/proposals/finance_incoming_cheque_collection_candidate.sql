-- ISOLATED ONLY; never run on production. Uses active instrument allocation
-- for native collection headroom while preserving native paid_amount, journals
-- and tender. All callers must retain the existing branch/party authorization.
CREATE FUNCTION private.finance_incoming_cheque_active_amount(p_sale uuid,p_branch uuid,p_party uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
SELECT COALESCE(SUM(i.amount),0)
FROM private.finance_instruments i
WHERE i.document_id=p_sale AND i.branch_id=p_branch AND i.party_id=p_party
AND i.kind='incoming_cheque' AND i.state IN ('pending','cleared')
AND i.recognition_journal_id IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION private.finance_incoming_cheque_active_amount(uuid,uuid,uuid)
FROM public,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.receive_payment(p_customer_id uuid, p_branch_id uuid, p_amount numeric, p_payment_method text DEFAULT 'cash'::text, p_sale_id uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_payment_id uuid;
  v_number text;
  v_user_branch uuid;
  v_remaining numeric(14,2);
  v_sale record;
  v_applied numeric(14,2);
  v_open numeric(14,2);
  v_total_open numeric(14,2);
  v_payment_account text;
  v_lines jsonb := '[]'::jsonb;
BEGIN
  BEGIN
    IF p_amount IS NULL OR p_amount <= 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_AMOUNT');
    END IF;

    IF NOT public.can_permission('sales.payment.receive') THEN
      RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
    END IF;

    IF p_branch_id IS NULL OR NOT public.user_may_access_branch(p_branch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
    END IF;

    IF NOT EXISTS (SELECT 1 FROM customers WHERE id = p_customer_id AND branch_id = p_branch_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'CUSTOMER_NOT_FOUND');
    END IF;

    -- Aggregate collection from an employee account must include opening
    -- receivables. Keep explicit sale-level collection on the generic path.
    IF p_sale_id IS NULL AND EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.id = p_customer_id
        AND c.branch_id = p_branch_id
        AND c.customer_type = 'employee'
    ) THEN
      RETURN public.receive_employee_receivable_payment(
        p_customer_id,
        p_branch_id,
        p_amount,
        p_payment_method,
        p_notes
      );
    END IF;

    IF p_sale_id IS NULL THEN
      -- Serialize the complete FIFO headroom before summing; each cheque
      -- transition locks the same sale row, and subsequent statements see it.
      PERFORM s.id FROM public.sales s
      WHERE s.customer_id=p_customer_id AND s.branch_id=p_branch_id AND s.status<>'returned'
      ORDER BY s.created_at,s.id FOR UPDATE;
      SELECT COALESCE(SUM(GREATEST(s.total - COALESCE(s.paid_amount,0) - COALESCE(s.refunded_amount,0)
        - private.finance_incoming_cheque_active_amount(s.id,p_branch_id,p_customer_id),0)),0)
      INTO v_total_open
      FROM public.sales s
      WHERE s.customer_id=p_customer_id AND s.branch_id=p_branch_id AND s.status<>'returned';
      IF round(p_amount, 2) > round(v_total_open, 2) THEN
        RETURN jsonb_build_object('success', false, 'error', 'PAYMENT_EXCEEDS_AR',
          'open', round(v_total_open, 2), 'detail', 'The payment exceeds the customer open balance.');
      END IF;
    ELSE
      SELECT id, total, COALESCE(paid_amount, 0) AS paid_amount, COALESCE(refunded_amount, 0) AS refunded_amount INTO v_sale
      FROM public.sales
      WHERE id = p_sale_id
        AND customer_id = p_customer_id
        AND branch_id = p_branch_id
        AND status <> 'returned'
      FOR UPDATE;
      IF v_sale.id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'SALE_NOT_FOUND',
          'detail', 'No open invoice found for this customer with that id.');
      END IF;
      IF round(p_amount, 2) > round(v_sale.total - v_sale.paid_amount - v_sale.refunded_amount - private.finance_incoming_cheque_active_amount(v_sale.id,p_branch_id,p_customer_id), 2) THEN
        RETURN jsonb_build_object('success', false, 'error', 'PAYMENT_EXCEEDS_INVOICE',
          'open', round(v_sale.total - v_sale.paid_amount - v_sale.refunded_amount - private.finance_incoming_cheque_active_amount(v_sale.id,p_branch_id,p_customer_id), 2));
      END IF;
    END IF;

    v_number := (public.next_document_number('payment')->>'number')::text;

    INSERT INTO public.customer_payments
      (customer_id, branch_id, amount, payment_method, sale_id, reference_number, notes, created_by)
    VALUES
      (p_customer_id, p_branch_id, p_amount, p_payment_method, p_sale_id, v_number, p_notes, auth.uid())
    RETURNING id INTO v_payment_id;

    v_remaining := round(p_amount, 2);

    IF p_sale_id IS NOT NULL THEN
      v_open := round(v_sale.total - v_sale.paid_amount - v_sale.refunded_amount - private.finance_incoming_cheque_active_amount(v_sale.id,p_branch_id,p_customer_id), 2);
      v_applied := LEAST(v_remaining, v_open);
      UPDATE public.sales SET paid_amount = COALESCE(paid_amount, 0) + v_applied
      WHERE id = p_sale_id;
      v_remaining := round(v_remaining - v_applied, 2);
    ELSIF v_remaining > 0 THEN
      FOR v_sale IN
        SELECT id, total, paid_amount, refunded_amount
        FROM public.sales
        WHERE customer_id = p_customer_id
          AND branch_id = p_branch_id
          AND status <> 'returned'
          AND (total - COALESCE(paid_amount, 0) - COALESCE(refunded_amount, 0)) > 0
        ORDER BY created_at ASC, id ASC
        FOR UPDATE
      LOOP
        IF v_remaining <= 0 THEN EXIT; END IF;
        v_open := GREATEST(round(v_sale.total - COALESCE(v_sale.paid_amount, 0) - COALESCE(v_sale.refunded_amount, 0) - private.finance_incoming_cheque_active_amount(v_sale.id,p_branch_id,p_customer_id), 2),0);
        IF v_open = 0 THEN CONTINUE; END IF;
        v_applied := LEAST(v_remaining, v_open);
        UPDATE public.sales SET paid_amount = COALESCE(paid_amount, 0) + v_applied
        WHERE id = v_sale.id;
        v_remaining := round(v_remaining - v_applied, 2);
      END LOOP;
    END IF;

    IF v_remaining <> 0 THEN RAISE EXCEPTION 'UNAPPLIED_PAYMENT'; END IF;

    v_payment_account := CASE WHEN COALESCE(p_payment_method, 'cash') = 'cash' THEN 'cash' ELSE 'bank' END;
    v_lines := v_lines || jsonb_build_object('account_key', v_payment_account,
      'debit', round(p_amount, 2), 'credit', 0, 'note', v_number);
    v_lines := v_lines || jsonb_build_object('account_key', 'ar',
      'debit', 0, 'credit', round(p_amount, 2), 'customer_id', p_customer_id, 'note', v_number);

    PERFORM public._post_journal_entry(
      p_branch_id,
      'payment',
      v_payment_id,
      v_number,
      'سند قبض ' || v_number,
      v_lines
    );

    RETURN jsonb_build_object(
      'success', true,
      'payment_id', v_payment_id,
      'reference_number', v_number,
      'unapplied', v_remaining
    );
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.receive_employee_receivable_payment(p_customer_id uuid, p_branch_id uuid, p_amount numeric, p_payment_method text DEFAULT 'cash'::text, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_total_open numeric(14,2);
  v_remaining numeric(14,2);
  v_applied numeric(14,2);
  v_open numeric(14,2);
  v_hist record;
  v_sale record;
  v_payment_id uuid;
  v_number text;
  v_payment_account text;
  v_lines jsonb := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
  END IF;
  IF p_branch_id IS NULL OR NOT public.user_may_access_branch(p_branch_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
  END IF;
  IF NOT public.can_permission('sales.payment.receive') THEN
    RETURN jsonb_build_object('success', false, 'error', 'PERMISSION_DENIED', 'permission', 'sales.payment.receive');
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_AMOUNT');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.customers c
    WHERE c.id = p_customer_id
      AND c.branch_id = p_branch_id
      AND c.customer_type = 'employee'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'EMPLOYEE_CUSTOMER_NOT_FOUND');
  END IF;

  -- Match the existing employee settlement order: opening entries first,
  -- then invoice locks in deterministic FIFO order before headroom reads.
  PERFORM e.id FROM public.employee_receivable_entries e
  WHERE e.customer_id=p_customer_id AND e.branch_id=p_branch_id
  ORDER BY e.occurred_at,e.id FOR UPDATE;
  PERFORM s.id FROM public.sales s
  WHERE s.customer_id=p_customer_id AND s.branch_id=p_branch_id AND s.status<>'returned'
  ORDER BY s.created_at,s.id FOR UPDATE;

  SELECT round(
    COALESCE((SELECT SUM(e.amount - e.settled_amount)
              FROM public.employee_receivable_entries e
              WHERE e.customer_id = p_customer_id
                AND e.branch_id = p_branch_id
                AND (e.amount - e.settled_amount) > 0), 0)
    +
    COALESCE((SELECT SUM(s.total - COALESCE(s.paid_amount, 0) - COALESCE(s.refunded_amount, 0) - private.finance_incoming_cheque_active_amount(s.id,p_branch_id,p_customer_id))
              FROM public.sales s
              WHERE s.customer_id = p_customer_id
                AND s.branch_id = p_branch_id
                AND s.status <> 'returned'
                AND (s.total - COALESCE(s.paid_amount, 0) - COALESCE(s.refunded_amount, 0) - private.finance_incoming_cheque_active_amount(s.id,p_branch_id,p_customer_id)) > 0), 0)
  , 2) INTO v_total_open;

  IF round(p_amount, 2) > round(v_total_open, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'PAYMENT_EXCEEDS_AR', 'open', v_total_open);
  END IF;

  v_number := (public.next_document_number('payment')->>'number')::text;

  INSERT INTO public.customer_payments
    (customer_id, branch_id, amount, payment_method, sale_id, reference_number, notes, created_by)
  VALUES
    (p_customer_id, p_branch_id, round(p_amount, 2), COALESCE(p_payment_method, 'cash'), NULL, v_number, p_notes, auth.uid())
  RETURNING id INTO v_payment_id;

  v_remaining := round(p_amount, 2);

  FOR v_hist IN
    SELECT id, amount, settled_amount
    FROM public.employee_receivable_entries
    WHERE customer_id = p_customer_id
      AND branch_id = p_branch_id
      AND (amount - settled_amount) > 0
    ORDER BY occurred_at ASC, id ASC
    FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_open := round(v_hist.amount - v_hist.settled_amount, 2);
    v_applied := LEAST(v_remaining, v_open);
    UPDATE public.employee_receivable_entries
    SET settled_amount = settled_amount + v_applied
    WHERE id = v_hist.id;
    v_remaining := round(v_remaining - v_applied, 2);
  END LOOP;

  IF v_remaining > 0 THEN
    FOR v_sale IN
      SELECT id, total, paid_amount, refunded_amount
      FROM public.sales
      WHERE customer_id = p_customer_id
        AND branch_id = p_branch_id
        AND status <> 'returned'
        AND (total - COALESCE(paid_amount, 0) - COALESCE(refunded_amount, 0)) > 0
      ORDER BY created_at ASC, id ASC
      FOR UPDATE
    LOOP
      EXIT WHEN v_remaining <= 0;
      v_open := GREATEST(round(v_sale.total - COALESCE(v_sale.paid_amount, 0) - COALESCE(v_sale.refunded_amount, 0) - private.finance_incoming_cheque_active_amount(v_sale.id,p_branch_id,p_customer_id), 2),0);
      IF v_open = 0 THEN CONTINUE; END IF;
      v_applied := LEAST(v_remaining, v_open);
      UPDATE public.sales
      SET paid_amount = COALESCE(paid_amount, 0) + v_applied
      WHERE id = v_sale.id;
      v_remaining := round(v_remaining - v_applied, 2);
    END LOOP;
  END IF;

  IF v_remaining <> 0 THEN RAISE EXCEPTION 'UNAPPLIED_PAYMENT'; END IF;

  v_payment_account := CASE WHEN COALESCE(p_payment_method, 'cash') = 'cash' THEN 'cash' ELSE 'bank' END;
  v_lines := v_lines || jsonb_build_object('account_key', v_payment_account,
    'debit', round(p_amount, 2), 'credit', 0, 'note', v_number);
  v_lines := v_lines || jsonb_build_object('account_key', 'ar',
    'debit', 0, 'credit', round(p_amount, 2), 'customer_id', p_customer_id, 'note', v_number);

  PERFORM public._post_journal_entry(
    p_branch_id,
    'employee_receivable_payment',
    v_payment_id,
    v_number,
    'سداد ذمة موظف ' || v_number,
    v_lines
  );

  RETURN jsonb_build_object(
    'success', true,
    'payment_id', v_payment_id,
    'reference_number', v_number,
    'unapplied', v_remaining,
    'open_before', v_total_open,
    'open_after', round(v_total_open - p_amount, 2)
  );
END;
$function$;
