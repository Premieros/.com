-- Bounded evidence read. Open dates never call the live close calculation.
CREATE OR REPLACE FUNCTION public.get_period_close_recorded_evidence(
  p_branch_id uuid,
  p_from_date date,
  p_to_date date
)
RETURNS TABLE (business_date date, closed_at timestamptz, snapshot_available boolean, net_sales numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;
  IF (public.can_permission('reports.view') AND public.can_permission('reports.financial')
      AND public.can_permission('history.unlimited')) IS NOT TRUE THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  IF p_branch_id IS NULL OR public.user_may_access_branch(p_branch_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'BRANCH_ACCESS_DENIED';
  END IF;
  IF p_from_date IS NULL OR p_to_date IS NULL OR NOT isfinite(p_from_date) OR NOT isfinite(p_to_date)
     OR p_to_date < p_from_date OR p_to_date - p_from_date > 30 THEN
    RAISE EXCEPTION 'INVALID_DATE_RANGE';
  END IF;

  RETURN QUERY
  SELECT dc.business_date, dc.closed_at,
    COALESCE(dc.report_snapshot->'success' = 'true'::jsonb
      AND jsonb_typeof(dc.report_snapshot->'net_sales') = 'number', false) AS snapshot_available,
    CASE WHEN dc.report_snapshot->'success' = 'true'::jsonb
      AND jsonb_typeof(dc.report_snapshot->'net_sales') = 'number'
      THEN (dc.report_snapshot->>'net_sales')::numeric END AS net_sales
  FROM public.daily_closes dc
  WHERE dc.branch_id = p_branch_id
    AND dc.business_date BETWEEN p_from_date AND p_to_date
    AND dc.status = 'closed'
  ORDER BY dc.business_date;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_period_close_recorded_evidence(uuid,date,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_period_close_recorded_evidence(uuid,date,date) TO authenticated;
