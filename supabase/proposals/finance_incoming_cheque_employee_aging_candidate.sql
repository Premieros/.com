-- ISOLATED ONLY: preserve existing employee viewer branch/account permission.
CREATE OR REPLACE FUNCTION public.get_employee_receivable_balances(p_branch_id uuid, p_as_of date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_rows jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;
  IF p_branch_id IS NULL OR NOT public.user_may_access_branch(p_branch_id) THEN
    RETURN '[]'::jsonb;
  END IF;
  IF NOT public.can_permission('accounts.view') THEN
    RETURN '[]'::jsonb;
  END IF;

  WITH cheque_allocations AS (
    SELECT a.* FROM private.finance_incoming_cheque_allocations_as_of(p_branch_id,p_as_of) a
  ), source_rows AS (
    SELECT
      s.customer_id,
      (s.total - COALESCE(s.paid_amount, 0) - COALESCE(s.refunded_amount, 0) - COALESCE(a.allocated,0))::numeric(14,2) AS open_amount,
      (s.created_at AT TIME ZONE 'Africa/Cairo')::date AS source_date
    FROM public.sales s
    JOIN public.customers c ON c.id = s.customer_id
    LEFT JOIN cheque_allocations a ON a.document_id=s.id AND a.party_id=s.customer_id
    WHERE s.branch_id = p_branch_id
      AND c.customer_type = 'employee'
      AND s.status <> 'returned'
      AND (s.created_at AT TIME ZONE 'Africa/Cairo')::date <= p_as_of
      AND (s.total - COALESCE(s.paid_amount, 0) - COALESCE(s.refunded_amount, 0) - COALESCE(a.allocated,0)) > 0

    UNION ALL

    SELECT
      e.customer_id,
      (e.amount - e.settled_amount)::numeric(14,2) AS open_amount,
      (e.occurred_at AT TIME ZONE 'Africa/Cairo')::date AS source_date
    FROM public.employee_receivable_entries e
    JOIN public.customers c ON c.id = e.customer_id
    WHERE e.branch_id = p_branch_id
      AND c.customer_type = 'employee'
      AND (e.occurred_at AT TIME ZONE 'Africa/Cairo')::date <= p_as_of
      AND (e.amount - e.settled_amount) > 0
  ), aggregated AS (
    SELECT
      c.id AS customer_id,
      c.name,
      c.phone,
      COALESCE(SUM(sr.open_amount), 0)::numeric(14,2) AS open_amount,
      COALESCE(SUM(CASE WHEN (p_as_of - sr.source_date) <= 30 THEN sr.open_amount ELSE 0 END), 0)::numeric(14,2) AS bucket_0_30,
      COALESCE(SUM(CASE WHEN (p_as_of - sr.source_date) BETWEEN 31 AND 60 THEN sr.open_amount ELSE 0 END), 0)::numeric(14,2) AS bucket_31_60,
      COALESCE(SUM(CASE WHEN (p_as_of - sr.source_date) BETWEEN 61 AND 90 THEN sr.open_amount ELSE 0 END), 0)::numeric(14,2) AS bucket_61_90,
      COALESCE(SUM(CASE WHEN (p_as_of - sr.source_date) > 90 THEN sr.open_amount ELSE 0 END), 0)::numeric(14,2) AS bucket_90_plus
    FROM public.customers c
    LEFT JOIN source_rows sr ON sr.customer_id = c.id
    WHERE c.branch_id = p_branch_id
      AND c.customer_type = 'employee'
    GROUP BY c.id, c.name, c.phone
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.open_amount DESC, a.name), '[]'::jsonb)
  INTO v_rows
  FROM aggregated a;

  RETURN v_rows;
END;
$function$;
