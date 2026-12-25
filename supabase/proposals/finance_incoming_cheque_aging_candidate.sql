-- ISOLATED read adapter only. Apply inside disposable canonical baseline test.
-- The public aging reader stays SECURITY INVOKER, with native sales/customer RLS.
-- The private adapter is narrowly privileged for the hidden instrument table:
-- verify precisely the sale's branch and current financial row visibility before
-- exposing any allocation. No direct grant in this proposal.
CREATE FUNCTION private.finance_incoming_cheque_visible_allocations(p_branch uuid,p_as_of date)
RETURNS TABLE(document_id uuid,party_id uuid,allocated numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE service_context boolean := COALESCE(current_setting('role',true),'')='service_role';
BEGIN
  IF NOT service_context AND (
    auth.uid() IS NULL OR public.user_may_access_branch(p_branch) IS NOT TRUE
    OR (public.is_platform_admin() IS NOT TRUE AND public.can_permission('sales.view') IS NOT TRUE)
  ) THEN RETURN; END IF;
  RETURN QUERY
    SELECT a.document_id,a.party_id,a.allocated
    FROM private.finance_incoming_cheque_allocations_as_of(p_branch,p_as_of) a
    JOIN public.sales s ON s.id=a.document_id AND s.branch_id=p_branch AND s.customer_id=a.party_id
    JOIN public.customers c ON c.id=s.customer_id AND c.branch_id=p_branch
    WHERE (service_context OR private.sale_read_visible(s.id,s.branch_id,s.created_at))
      AND (s.created_at AT TIME ZONE 'Africa/Cairo')::date <= public.history_clamp_as_of(p_as_of);
END $$;
REVOKE ALL ON FUNCTION private.finance_incoming_cheque_visible_allocations(uuid,date)
FROM public,anon,authenticated,service_role;

-- This changes the disposable public reader only. Do not promote to a migration
-- until all invoice/statement/collection readers and historic native-paid
-- projections are aligned and grants are independently approved.
CREATE OR REPLACE FUNCTION public.get_ar_aging(p_branch_id uuid, p_as_of date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
WITH cheque_allocations AS (
  SELECT a.* FROM private.finance_incoming_cheque_visible_allocations(p_branch_id,p_as_of) a
), source_rows AS (
  SELECT
    s.customer_id,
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
    e.customer_id,
    (e.amount - e.settled_amount)::numeric AS open_amount,
    (e.occurred_at AT TIME ZONE 'Africa/Cairo')::date AS source_date
  FROM public.employee_receivable_entries e
  JOIN public.customers c ON c.id = e.customer_id
  WHERE e.branch_id = p_branch_id
    AND c.customer_type = 'employee'
    AND (e.occurred_at AT TIME ZONE 'Africa/Cairo')::date <= public.history_clamp_as_of(p_as_of)
    AND (e.amount - e.settled_amount) > 0
), aggregated AS (
  SELECT
    c.id AS customer_id,
    c.name,
    c.phone,
    round(SUM(sr.open_amount), 2) AS open_amount,
    round(SUM(CASE WHEN (public.history_clamp_as_of(p_as_of) - sr.source_date) <= 30 THEN sr.open_amount ELSE 0 END), 2) AS bucket_0_30,
    round(SUM(CASE WHEN (public.history_clamp_as_of(p_as_of) - sr.source_date) BETWEEN 31 AND 60 THEN sr.open_amount ELSE 0 END), 2) AS bucket_31_60,
    round(SUM(CASE WHEN (public.history_clamp_as_of(p_as_of) - sr.source_date) BETWEEN 61 AND 90 THEN sr.open_amount ELSE 0 END), 2) AS bucket_61_90,
    round(SUM(CASE WHEN (public.history_clamp_as_of(p_as_of) - sr.source_date) > 90 THEN sr.open_amount ELSE 0 END), 2) AS bucket_90_plus
  FROM source_rows sr
  JOIN public.customers c ON c.id = sr.customer_id
  WHERE c.branch_id = p_branch_id
  GROUP BY c.id, c.name, c.phone
)
SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.open_amount DESC, a.name), '[]'::jsonb)
FROM aggregated a;
$function$;
