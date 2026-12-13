-- Aggregate the existing product sales report on the server, without granting
-- broader visibility. Allocate the invoice's net amount in integer cents.
CREATE OR REPLACE FUNCTION public.get_sales_by_product_report(
  p_branch_ids uuid[], p_from timestamptz, p_to timestamptz,
  p_warehouse_id uuid, p_cashier_id uuid, p_customer_id uuid,
  p_order_type text, p_payment_method text, p_status text,
  p_product_id uuid, p_category_id uuid
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
DECLARE report_result jsonb;
DECLARE has_orphan_revenue boolean;
BEGIN
  IF COALESCE(cardinality(p_branch_ids), 0) = 0 OR p_from IS NULL OR p_to IS NULL OR p_from >= p_to THEN
    RAISE EXCEPTION 'PRODUCT_SALES_REPORT_INVALID_SCOPE' USING ERRCODE = '22023';
  END IF;
  IF auth.uid() IS NULL
    OR NOT (COALESCE(public.can_permission('reports.view'), false) OR COALESCE(public.can_permission('reports.financial'), false))
    OR EXISTS (SELECT 1 FROM unnest(p_branch_ids) b(id) WHERE b.id IS NULL OR public.user_may_access_branch(b.id) IS NOT TRUE)
  THEN
    RAISE EXCEPTION 'PRODUCT_SALES_REPORT_FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  WITH invoices AS MATERIALIZED (
    SELECT s.id, s.branch_id,
      round(greatest(COALESCE(s.total, 0) - COALESCE(s.refunded_amount, 0), 0) * 100) AS net_cents
    FROM public.sales s
    WHERE s.branch_id = ANY(p_branch_ids) AND s.created_at >= p_from AND s.created_at < p_to
      AND (p_warehouse_id IS NULL OR s.warehouse_id = p_warehouse_id)
      AND (p_cashier_id IS NULL OR s.cashier_id = p_cashier_id)
      AND (p_customer_id IS NULL OR s.customer_id = p_customer_id)
      AND (p_order_type IS NULL OR s.order_type::text = p_order_type)
      AND (p_payment_method IS NULL OR s.payment_method::text = p_payment_method)
      AND (p_status IS NULL OR s.status::text = p_status)
  ), lines AS MATERIALIZED (
    SELECT i.id, i.sale_id, i.product_id, inv.branch_id, inv.net_cents,
      greatest(COALESCE(i.quantity, 0) - COALESCE(i.refunded_quantity, 0), 0) AS quantity,
      greatest(COALESCE(i.total, 0) - COALESCE(i.refunded_amount, 0), 0) AS line_base
    FROM invoices inv JOIN public.sale_items i ON i.sale_id = inv.id
  ), weights AS (
    SELECT l.*, sum(line_base) OVER (PARTITION BY sale_id) AS invoice_base
    FROM lines l
  ), shares AS (
    SELECT w.*,
      COALESCE(div(net_cents * line_base, NULLIF(invoice_base, 0)), 0) AS whole_cents,
      COALESCE(mod(net_cents * line_base, NULLIF(invoice_base, 0)), 0) AS remainder
    FROM weights w
  ), ranked AS (
    SELECT a.*,
      row_number() OVER (PARTITION BY sale_id ORDER BY remainder DESC, id) AS remainder_rank,
      sum(whole_cents) OVER (PARTITION BY sale_id) AS allocated_floor
    FROM shares a
  ), grouped AS (
    SELECT r.branch_id, r.product_id, p.name,
      sum(r.quantity) AS quantity,
      sum(r.whole_cents + CASE
        WHEN r.invoice_base > 0 AND remainder_rank <= r.net_cents - allocated_floor THEN 1 ELSE 0 END) AS net_cents
    FROM ranked r
    LEFT JOIN public.products p ON p.id = r.product_id
    -- Product/category criteria filter the completed allocation, not its denominator.
    WHERE (p_product_id IS NULL OR r.product_id = p_product_id)
      AND (p_category_id IS NULL OR p.category_id = p_category_id)
    GROUP BY r.branch_id, r.product_id, p.name
  )
  SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'branch_id', g.branch_id, 'product_id', g.product_id, 'product_name', g.name,
      'quantity', g.quantity, 'net_cents', g.net_cents
    ) ORDER BY g.net_cents DESC, g.branch_id, g.product_id) FROM grouped g), '[]'::jsonb),
    EXISTS (SELECT 1 FROM invoices inv
      WHERE inv.net_cents > 0 AND NOT EXISTS (SELECT 1 FROM lines l WHERE l.sale_id = inv.id AND l.line_base > 0))
  INTO report_result, has_orphan_revenue;

  IF has_orphan_revenue THEN
    RAISE EXCEPTION 'FINANCIAL_REPORT_INCOMPLETE:sales_by_product:UNALLOCATED_INVOICE_REVENUE';
  END IF;
  RETURN report_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_sales_by_product_report(uuid[], timestamptz, timestamptz, uuid, uuid, uuid, text, text, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sales_by_product_report(uuid[], timestamptz, timestamptz, uuid, uuid, uuid, text, text, text, uuid, uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
