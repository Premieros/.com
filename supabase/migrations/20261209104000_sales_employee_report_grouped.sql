-- Return one row per branch/cashier for the existing employee sales report.
CREATE OR REPLACE FUNCTION public.get_sales_by_employee_report(
  p_branch_ids uuid[],
  p_from timestamptz,
  p_to timestamptz,
  p_warehouse_id uuid,
  p_cashier_id uuid,
  p_customer_id uuid,
  p_order_type text,
  p_payment_method text,
  p_status text,
  p_table_id uuid
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL
    OR NOT (COALESCE(public.can_permission('reports.view'), false) OR COALESCE(public.can_permission('reports.financial'), false))
    OR EXISTS (SELECT 1 FROM unnest(p_branch_ids) b(id) WHERE b.id IS NULL OR public.user_may_access_branch(b.id) IS NOT TRUE)
  THEN
    RAISE EXCEPTION 'EMPLOYEE_SALES_REPORT_FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(cardinality(p_branch_ids), 0) = 0 OR p_from IS NULL OR p_to IS NULL OR p_from >= p_to THEN
    RAISE EXCEPTION 'EMPLOYEE_SALES_REPORT_INVALID_SCOPE' USING ERRCODE = '22023';
  END IF;

  RETURN (
    WITH grouped AS (
      SELECT s.branch_id, s.cashier_id, count(*) AS invoice_count,
        sum(greatest(COALESCE(s.total, 0) - COALESCE(s.refunded_amount, 0), 0)) AS net_sales
      FROM public.sales s
      WHERE s.branch_id = ANY(p_branch_ids)
        AND s.created_at >= p_from AND s.created_at < p_to
        AND (p_warehouse_id IS NULL OR s.warehouse_id = p_warehouse_id)
        AND (p_cashier_id IS NULL OR s.cashier_id = p_cashier_id)
        AND (p_customer_id IS NULL OR s.customer_id = p_customer_id)
        AND (p_order_type IS NULL OR s.order_type::text = p_order_type)
        AND (p_payment_method IS NULL OR s.payment_method::text = p_payment_method)
        AND (p_status IS NULL OR s.status::text = p_status)
        AND (p_table_id IS NULL OR s.table_id = p_table_id)
      GROUP BY s.branch_id, s.cashier_id
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'branch_id', g.branch_id, 'cashier_name', COALESCE(NULLIF(u.full_name, ''), NULLIF(u.email, '')),
      'invoice_count', g.invoice_count, 'net_sales', g.net_sales
    ) ORDER BY g.branch_id, g.cashier_id), '[]'::jsonb)
    FROM grouped g
    LEFT JOIN public.users u ON u.id = g.cashier_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_sales_by_employee_report(uuid[], timestamptz, timestamptz, uuid, uuid, uuid, text, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sales_by_employee_report(uuid[], timestamptz, timestamptz, uuid, uuid, uuid, text, text, text, uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
