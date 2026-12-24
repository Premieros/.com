-- ISOLATED ONLY: align aging summary with the dated cheque allocation. AP unchanged.
CREATE OR REPLACE FUNCTION public.get_aging_summary(p_branch_id uuid, p_as_of date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
WITH cheque_allocations AS (
  SELECT a.* FROM private.finance_incoming_cheque_visible_allocations(p_branch_id,p_as_of) a
), ar_source AS (
  SELECT
    (s.total - COALESCE(s.paid_amount, 0) - COALESCE(s.refunded_amount, 0) - COALESCE(a.allocated,0))::numeric AS open_amount,
    (s.created_at AT TIME ZONE 'Africa/Cairo')::date AS source_date
  FROM public.sales s
  LEFT JOIN cheque_allocations a ON a.document_id=s.id AND a.party_id=s.customer_id
  WHERE s.branch_id = p_branch_id
    AND s.status <> 'returned'
    AND (s.created_at AT TIME ZONE 'Africa/Cairo')::date <= public.history_clamp_as_of(p_as_of)
    AND (s.total - COALESCE(s.paid_amount, 0) - COALESCE(s.refunded_amount, 0) - COALESCE(a.allocated,0)) > 0

  UNION ALL

  SELECT
    (e.amount - e.settled_amount)::numeric AS open_amount,
    (e.occurred_at AT TIME ZONE 'Africa/Cairo')::date AS source_date
  FROM public.employee_receivable_entries e
  JOIN public.customers c ON c.id = e.customer_id
  WHERE e.branch_id = p_branch_id
    AND c.customer_type = 'employee'
    AND (e.occurred_at AT TIME ZONE 'Africa/Cairo')::date <= public.history_clamp_as_of(p_as_of)
    AND (e.amount - e.settled_amount) > 0
), ar AS (
  SELECT
    round(COALESCE(SUM(open_amount), 0), 2) AS open_total,
    round(COALESCE(SUM(CASE WHEN (public.history_clamp_as_of(p_as_of) - source_date) <= 30 THEN open_amount ELSE 0 END), 0), 2) AS bucket_0_30,
    round(COALESCE(SUM(CASE WHEN (public.history_clamp_as_of(p_as_of) - source_date) BETWEEN 31 AND 60 THEN open_amount ELSE 0 END), 0), 2) AS bucket_31_60,
    round(COALESCE(SUM(CASE WHEN (public.history_clamp_as_of(p_as_of) - source_date) BETWEEN 61 AND 90 THEN open_amount ELSE 0 END), 0), 2) AS bucket_61_90,
    round(COALESCE(SUM(CASE WHEN (public.history_clamp_as_of(p_as_of) - source_date) > 90 THEN open_amount ELSE 0 END), 0), 2) AS bucket_90_plus
  FROM ar_source
), ap AS (
  SELECT
    round(COALESCE(SUM(p.total - COALESCE(p.paid_amount, 0) - COALESCE(p.returned_amount, 0)), 0), 2) AS open_total,
    round(COALESCE(SUM(CASE WHEN (public.history_clamp_as_of(p_as_of) - (p.created_at AT TIME ZONE 'Africa/Cairo')::date) <= 30 THEN p.total - COALESCE(p.paid_amount, 0) - COALESCE(p.returned_amount, 0) ELSE 0 END), 0), 2) AS bucket_0_30,
    round(COALESCE(SUM(CASE WHEN (public.history_clamp_as_of(p_as_of) - (p.created_at AT TIME ZONE 'Africa/Cairo')::date) BETWEEN 31 AND 60 THEN p.total - COALESCE(p.paid_amount, 0) - COALESCE(p.returned_amount, 0) ELSE 0 END), 0), 2) AS bucket_31_60,
    round(COALESCE(SUM(CASE WHEN (public.history_clamp_as_of(p_as_of) - (p.created_at AT TIME ZONE 'Africa/Cairo')::date) BETWEEN 61 AND 90 THEN p.total - COALESCE(p.paid_amount, 0) - COALESCE(p.returned_amount, 0) ELSE 0 END), 0), 2) AS bucket_61_90,
    round(COALESCE(SUM(CASE WHEN (public.history_clamp_as_of(p_as_of) - (p.created_at AT TIME ZONE 'Africa/Cairo')::date) > 90 THEN p.total - COALESCE(p.paid_amount, 0) - COALESCE(p.returned_amount, 0) ELSE 0 END), 0), 2) AS bucket_90_plus
  FROM public.purchases p
  WHERE p.branch_id = p_branch_id
    AND p.status = 'completed'
    AND (p.created_at AT TIME ZONE 'Africa/Cairo')::date <= public.history_clamp_as_of(p_as_of)
    AND (p.total - COALESCE(p.paid_amount, 0) - COALESCE(p.returned_amount, 0)) > 0
)
SELECT jsonb_build_object(
  'as_of', public.history_clamp_as_of(p_as_of),
  'ar_open', COALESCE((SELECT open_total FROM ar), 0),
  'ap_open', COALESCE((SELECT open_total FROM ap), 0),
  'ar', jsonb_build_object(
    '0_30', COALESCE((SELECT bucket_0_30 FROM ar), 0),
    '31_60', COALESCE((SELECT bucket_31_60 FROM ar), 0),
    '61_90', COALESCE((SELECT bucket_61_90 FROM ar), 0),
    '90_plus', COALESCE((SELECT bucket_90_plus FROM ar), 0)
  ),
  'ap', jsonb_build_object(
    '0_30', COALESCE((SELECT bucket_0_30 FROM ap), 0),
    '31_60', COALESCE((SELECT bucket_31_60 FROM ap), 0),
    '61_90', COALESCE((SELECT bucket_61_90 FROM ap), 0),
    '90_plus', COALESCE((SELECT bucket_90_plus FROM ap), 0)
  )
);
$function$;
