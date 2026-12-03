-- Additive read of recorded employee movements. Does not alter aging, payment
-- allocation, journals, customer accounts or the historical import.
BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE FUNCTION public.get_employee_receivables_recorded_period(p_branch_id uuid, p_from_date date, p_to_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE v_rows jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.can_permission('accounts.view'), false)
     OR NOT COALESCE(public.can_permission('history.unlimited'), false) THEN
    RAISE EXCEPTION 'EMPLOYEE_PERIOD_PERMISSION_DENIED' USING ERRCODE='42501';
  END IF;
  IF p_branch_id IS NULL OR NOT COALESCE(public.user_may_access_branch(p_branch_id), false) THEN
    RAISE EXCEPTION 'EMPLOYEE_PERIOD_BRANCH_DENIED' USING ERRCODE='42501';
  END IF;
  IF p_from_date IS NULL OR p_to_date IS NULL OR NOT isfinite(p_from_date) OR NOT isfinite(p_to_date)
     OR p_from_date>p_to_date OR p_to_date>public.history_business_date()
     OR p_to_date-p_from_date>366 THEN
    RAISE EXCEPTION 'EMPLOYEE_PERIOD_INVALID' USING ERRCODE='22023';
  END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM public.customers
      WHERE branch_id=p_branch_id AND customer_type='employee' LIMIT 5001) bounded)>5000 THEN
    RAISE EXCEPTION 'EMPLOYEE_PERIOD_TOO_MANY_ACCOUNTS' USING ERRCODE='54000';
  END IF;

  WITH employees AS MATERIALIZED (
    SELECT id,name FROM public.customers WHERE branch_id=p_branch_id AND customer_type='employee'
  ), journal_facts AS MATERIALIZED (
    -- Same posted customer attribution used by Premier's native AR statement.
    -- Receivable payments and AR refunds enter this stream once; never read
    -- today's paid/refunded or settled counters to recreate past movements.
    SELECT l.customer_id,j.entry_date,j.reference_id,l.debit,l.credit
      FROM public.journal_entry_lines l
      JOIN public.journal_entries j ON j.id=l.journal_entry_id
      JOIN employees e ON e.id=l.customer_id
     WHERE j.branch_id=p_branch_id AND j.entry_date<=p_to_date
       AND j.posting_status IN ('POSTED','REVERSED')
  ), facts AS (
    SELECT customer_id,entry_date,debit,credit FROM journal_facts
    UNION ALL
    -- The legacy import is standalone principal, not a POS sale. Explicitly
    -- linked legacy principal is already posted and must not be counted twice.
    SELECT h.customer_id,(h.occurred_at AT TIME ZONE 'Africa/Cairo')::date,h.amount,0::numeric
      FROM public.employee_receivable_entries h JOIN employees e ON e.id=h.customer_id
     WHERE h.branch_id=p_branch_id
       AND h.occurred_at < ((p_to_date+1)::timestamp AT TIME ZONE 'Africa/Cairo')
       AND NOT EXISTS (
         SELECT 1 FROM journal_facts j WHERE j.customer_id=h.customer_id
           AND j.reference_id=h.id AND j.debit>0
       )
  ), totals AS (
    SELECT customer_id,
      SUM(debit-credit) FILTER (WHERE entry_date<p_from_date) AS recorded_opening,
      COALESCE(SUM(debit) FILTER (WHERE entry_date>=p_from_date),0) AS period_debit,
      COALESCE(SUM(credit) FILTER (WHERE entry_date>=p_from_date),0) AS period_credit
    FROM facts GROUP BY customer_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'customer_id',e.id,'name',e.name,'recorded_opening',t.recorded_opening,
    'period_debit',COALESCE(t.period_debit,0),'period_credit',COALESCE(t.period_credit,0),
    'period_net',COALESCE(t.period_debit,0)-COALESCE(t.period_credit,0),
    'recorded_closing',t.recorded_opening+t.period_debit-t.period_credit
  ) ORDER BY e.name,e.id),'[]'::jsonb) INTO v_rows
  FROM employees e LEFT JOIN totals t ON t.customer_id=e.id;
  RETURN jsonb_build_object('branch_id',p_branch_id,'from_date',p_from_date,'to_date',p_to_date,
    'basis','posted_customer_movements_and_legacy_principal','rows',v_rows);
END
$$;
REVOKE ALL ON FUNCTION public.get_employee_receivables_recorded_period(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_employee_receivables_recorded_period(uuid,date,date) TO authenticated;
COMMIT;
