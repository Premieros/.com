-- ISOLATED ONLY: same invoker open-invoices reader; AP unchanged.
-- Native paid is not a cheque, and physical tender values are never overwritten.
CREATE OR REPLACE FUNCTION public.get_open_invoices(p_branch_id uuid, p_side text DEFAULT 'ar'::text, p_as_of date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
SELECT CASE
  WHEN COALESCE(p_side, 'ar') = 'ap' THEN (
    SELECT COALESCE(jsonb_agg(row ORDER BY row.invoice_date, row.invoice_number), '[]'::jsonb)
    FROM (
      SELECT p.id AS invoice_id, p.invoice_number, p.supplier_id AS party_id,
             sup.name AS party_name, sup.phone AS party_phone,
             p.created_at::date AS invoice_date,
             (p.created_at::date + 30) AS due_date,
             GREATEST(p_as_of - p.created_at::date, 0) AS days_overdue,
             round(p.total, 2) AS invoice_total,
             round(COALESCE(p.paid_amount, 0), 2) AS paid,
             round(COALESCE(p.returned_amount, 0), 2) AS returned,
             round(p.total - COALESCE(p.paid_amount, 0) - COALESCE(p.returned_amount, 0), 2) AS open_amount
      FROM public.purchases p
      JOIN public.suppliers sup ON sup.id = p.supplier_id
      WHERE p.branch_id = p_branch_id AND p.status = 'completed'
        AND (p.total - COALESCE(p.paid_amount, 0) - COALESCE(p.returned_amount, 0)) > 0
    ) row
  ) ELSE (
    SELECT COALESCE(jsonb_agg(row ORDER BY row.invoice_date, row.invoice_number), '[]'::jsonb)
    FROM (
      SELECT s.id AS invoice_id, s.invoice_number, s.customer_id AS party_id,
             c.name AS party_name, c.phone AS party_phone,
             (s.created_at AT TIME ZONE 'Africa/Cairo')::date AS invoice_date,
             ((s.created_at AT TIME ZONE 'Africa/Cairo')::date + 30) AS due_date,
             GREATEST(public.history_clamp_as_of(p_as_of) - (s.created_at AT TIME ZONE 'Africa/Cairo')::date, 0) AS days_overdue,
             round(s.total, 2) AS invoice_total,
             round(COALESCE(s.paid_amount, 0) + COALESCE(a.allocated,0), 2) AS paid,
             round(COALESCE(s.paid_amount, 0), 2) AS native_paid,
             round(COALESCE(a.allocated,0), 2) AS instrument_paid,
             round(COALESCE(s.refunded_amount, 0), 2) AS returned,
             round(s.total - COALESCE(s.paid_amount, 0) - COALESCE(s.refunded_amount, 0) - COALESCE(a.allocated,0), 2) AS open_amount
      FROM public.sales s
      JOIN public.customers c ON c.id = s.customer_id
      LEFT JOIN private.finance_incoming_cheque_visible_allocations(p_branch_id,p_as_of) a
        ON a.document_id=s.id AND a.party_id=s.customer_id
      WHERE s.branch_id = p_branch_id AND s.status <> 'returned'
        AND (s.created_at AT TIME ZONE 'Africa/Cairo')::date <= public.history_clamp_as_of(p_as_of)
        AND (s.total - COALESCE(s.paid_amount, 0) - COALESCE(s.refunded_amount, 0) - COALESCE(a.allocated,0)) > 0
    ) row
  ) END;
$function$;
