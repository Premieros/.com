-- Configured fixed-time reports use [start,end), matching archived stock.
-- Future captures only; do not rewrite historical daily_closes or detail seals.
-- Preserve active-window/shift-span endpoint semantics and existing function ACLs.
BEGIN;

CREATE OR REPLACE FUNCTION private.build_day_closing_report_from_window(p_branch_id uuid, p_business_date date, v_window jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_start timestamptz:=(v_window->>'start_at')::timestamptz;
  v_end timestamptz:=(v_window->>'end_at')::timestamptz;
  v_mode text:=COALESCE(v_window->>'mode','fixed_time');
  -- Canonical fixed windows are half-open. A live snapshot ends at now(),
  -- and shift-span ends at the actual last close, so preserve their endpoint.
  v_end_inclusive boolean := v_mode='shift_span' OR COALESCE((v_window->>'active_state')::boolean,false);
  v_branch_name text;
  v_sales jsonb:='[]'::jsonb;
  v_expenses jsonb:='[]'::jsonb;
  v_purchases jsonb:='[]'::jsonb;
  v_shifts jsonb:='[]'::jsonb;
  v_users jsonb:='[]'::jsonb;
  v_payments jsonb:='[]'::jsonb;
  v_gross numeric:=0; v_discounts numeric:=0; v_taxes numeric:=0; v_returns numeric:=0;
  v_net_sales numeric:=0; v_expense_total numeric:=0; v_cash_purchases numeric:=0;
  v_cash_sales numeric:=0; v_cash_expenses numeric:=0;
  v_active_shift public.shifts%ROWTYPE;
  v_start_time time:='00:00';
  v_active_business_date date;
BEGIN
  SELECT COALESCE(b.name,b.name_en,'-') INTO v_branch_name
  FROM public.branches b WHERE b.id=p_branch_id;

  -- Live workday = currently open shift, for both fixed_time and shift_span.
  -- Historical/final day close remains on the canonical configured window
  -- because this override disappears as soon as no shift is open.
  SELECT * INTO v_active_shift
  FROM public.shifts s
  WHERE s.branch_id=p_branch_id AND s.status='open'
  ORDER BY s.opened_at DESC,s.id DESC
  LIMIT 1;

  IF v_active_shift.id IS NOT NULL THEN
    SELECT COALESCE(bs.business_day_start,'00:00'::time)
    INTO v_start_time
    FROM public.branch_settings bs
    WHERE bs.branch_id=p_branch_id;

    v_active_business_date := (v_active_shift.opened_at AT TIME ZONE 'Africa/Cairo')::date;
    IF (v_active_shift.opened_at AT TIME ZONE 'Africa/Cairo')::time < v_start_time THEN
      v_active_business_date := v_active_business_date - 1;
    END IF;

    IF v_active_business_date=p_business_date AND COALESCE((v_window->>'active_state')::boolean,false) THEN
      v_start := v_active_shift.opened_at;
      v_end := now();
    END IF;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'sale_id',s.id,'invoice_number',s.invoice_number,'user_id',s.cashier_id,
    'user_name',COALESCE(u.full_name,u.email,'-'),
    'subtotal',s.subtotal,'discount_amount',s.discount_amount,'tax_amount',s.tax_amount,'total',s.total,
    'paid_amount',s.paid_amount,'refunded_amount',COALESCE(s.refunded_amount,0),
    'payment_method',s.payment_method,
    'payments',COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'method',st.method,
        'amount',round(st.amount,2)
      ) ORDER BY st.method)
      FROM private.report_sale_settlement_lines(s.id) st
      WHERE st.amount>0
    ),'[]'::jsonb),
    'order_type',s.order_type,'status',s.status,'created_at',s.created_at
  ) ORDER BY s.created_at,s.invoice_number),'[]'::jsonb)
  INTO v_sales
  FROM public.sales s
  LEFT JOIN public.users u ON u.id=s.cashier_id
  WHERE s.branch_id=p_branch_id
    AND COALESCE(s.is_archived,false)=false
    AND s.created_at>=v_start
    AND (s.created_at<v_end OR (v_end_inclusive AND s.created_at=v_end));

  SELECT
    COALESCE(sum((x->>'subtotal')::numeric),0),
    COALESCE(sum((x->>'discount_amount')::numeric),0),
    COALESCE(sum((x->>'tax_amount')::numeric),0),
    COALESCE(sum((x->>'refunded_amount')::numeric),0),
    COALESCE(sum((x->>'total')::numeric-(x->>'refunded_amount')::numeric),0)
  INTO v_gross,v_discounts,v_taxes,v_returns,v_net_sales
  FROM jsonb_array_elements(v_sales) x;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'expense_id',e.id,'category',e.category,'description',e.description,'amount',e.amount,
    'payment_method',COALESCE(e.payment_method,'cash'),'expense_date',e.expense_date,'notes',e.notes,
    'created_at',e.created_at,'created_by',e.created_by,'created_by_name',COALESCE(u.full_name,u.email,'-'),
    'shift_id',e.shift_id
  ) ORDER BY e.created_at,e.id),'[]'::jsonb)
  INTO v_expenses
  FROM public.expenses e
  LEFT JOIN public.users u ON u.id=e.created_by
  WHERE e.branch_id=p_branch_id
    AND e.status='posted'
    AND e.created_at>=v_start
    AND (e.created_at<v_end OR (v_end_inclusive AND e.created_at=v_end));

  SELECT
    COALESCE(sum((x->>'amount')::numeric),0),
    COALESCE(sum(CASE WHEN COALESCE(x->>'payment_method','cash')='cash' THEN (x->>'amount')::numeric ELSE 0 END),0)
  INTO v_expense_total,v_cash_expenses
  FROM jsonb_array_elements(v_expenses) x;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'purchase_id',p.id,'invoice_number',p.invoice_number,'supplier_id',p.supplier_id,
    'supplier_name',COALESCE(sup.name,'-'),'buyer_id',p.buyer_id,'buyer_name',COALESCE(u.full_name,u.email,'-'),
    'subtotal',p.subtotal,'discount_amount',p.discount_amount,'tax_amount',p.tax_amount,'total',p.total,
    'paid_amount',p.paid_amount,'returned_amount',COALESCE(p.returned_amount,0),
    'cash_outflow',GREATEST(COALESCE(p.paid_amount,0)-COALESCE(p.returned_amount,0),0),
    'payment_method',p.payment_method,'status',p.status,'created_at',p.created_at
  ) ORDER BY p.created_at,p.invoice_number),'[]'::jsonb)
  INTO v_purchases
  FROM public.purchases p
  LEFT JOIN public.suppliers sup ON sup.id=p.supplier_id
  LEFT JOIN public.users u ON u.id=p.buyer_id
  WHERE p.branch_id=p_branch_id
    AND COALESCE(p.payment_method,'cash')='cash'
    AND p.created_at>=v_start
    AND (p.created_at<v_end OR (v_end_inclusive AND p.created_at=v_end))
    AND COALESCE(p.status,'completed') IN ('completed','returned');

  SELECT COALESCE(sum((x->>'cash_outflow')::numeric),0)
  INTO v_cash_purchases
  FROM jsonb_array_elements(v_purchases) x;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'shift_id',s.id,'cashier_id',s.cashier_id,'cashier_name',COALESCE(u.full_name,u.email,'-'),
    'opened_at',s.opened_at,'closed_at',s.closed_at,'opening_amount',s.opening_amount,
    'expected_amount',s.expected_amount,'actual_amount',s.actual_amount,'difference',s.difference,'status',s.status
  ) ORDER BY s.opened_at,s.id),'[]'::jsonb)
  INTO v_shifts
  FROM public.shifts s
  LEFT JOIN public.users u ON u.id=s.cashier_id
  WHERE s.branch_id=p_branch_id
    AND (s.opened_at<v_end OR (v_end_inclusive AND s.opened_at=v_end))
    AND (COALESCE(s.closed_at,now())>v_start
      OR (COALESCE(s.closed_at,now())=v_start AND (v_mode='shift_span' OR s.closed_at IS NULL)));

  WITH sale_rows AS (
    SELECT s.id
    FROM public.sales s
    WHERE s.branch_id=p_branch_id
      AND COALESCE(s.is_archived,false)=false
      AND s.created_at>=v_start AND (s.created_at<v_end OR (v_end_inclusive AND s.created_at=v_end))
  ),
  tenders AS (
    SELECT sr.id sale_id,st.method,st.amount,st.source
    FROM sale_rows sr
    CROSS JOIN LATERAL private.report_sale_settlement_lines(sr.id) st
    WHERE st.amount>0
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'method',q.method,
    'invoice_count',q.invoice_count,
    'sales_total',q.sales_total,
    'source_quality',q.source_quality
  ) ORDER BY q.method),'[]'::jsonb),
  COALESCE(sum(CASE WHEN q.method='cash' THEN q.sales_total ELSE 0 END),0)
  INTO v_payments,v_cash_sales
  FROM (
    SELECT
      method,
      count(DISTINCT sale_id)::int invoice_count,
      round(sum(amount),2) sales_total,
      CASE
        WHEN bool_or(source='journal_legacy_split') THEN 'legacy_journal_fallback'
        WHEN bool_or(source='receivable') THEN 'receivable'
        ELSE 'canonical'
      END source_quality
    FROM tenders
    GROUP BY method
  ) q;

  WITH ids AS (
    SELECT DISTINCT id FROM (
      SELECT NULLIF(x->>'user_id','')::uuid id FROM jsonb_array_elements(v_sales) x
      UNION ALL SELECT NULLIF(x->>'created_by','')::uuid FROM jsonb_array_elements(v_expenses) x
      UNION ALL SELECT NULLIF(x->>'buyer_id','')::uuid FROM jsonb_array_elements(v_purchases) x
      UNION ALL SELECT NULLIF(x->>'cashier_id','')::uuid FROM jsonb_array_elements(v_shifts) x
    ) z WHERE id IS NOT NULL
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'user_id',u.id,'display_name',COALESCE(u.full_name,u.email,'-'),
    'invoice_count',(SELECT count(*) FROM jsonb_array_elements(v_sales) x WHERE x->>'user_id'=u.id::text),
    'sales_total',COALESCE((SELECT sum((x->>'total')::numeric) FROM jsonb_array_elements(v_sales) x WHERE x->>'user_id'=u.id::text),0),
    'discounts',COALESCE((SELECT sum((x->>'discount_amount')::numeric) FROM jsonb_array_elements(v_sales) x WHERE x->>'user_id'=u.id::text),0),
    'returns',COALESCE((SELECT sum((x->>'refunded_amount')::numeric) FROM jsonb_array_elements(v_sales) x WHERE x->>'user_id'=u.id::text),0),
    'expenses',COALESCE((SELECT sum((x->>'amount')::numeric) FROM jsonb_array_elements(v_expenses) x WHERE x->>'created_by'=u.id::text),0),
    'cash_purchases',COALESCE((SELECT sum((x->>'cash_outflow')::numeric) FROM jsonb_array_elements(v_purchases) x WHERE x->>'buyer_id'=u.id::text),0),
    'sales',(SELECT COALESCE(jsonb_agg(x),'[]'::jsonb) FROM jsonb_array_elements(v_sales) x WHERE x->>'user_id'=u.id::text),
    'expenses_detail',(SELECT COALESCE(jsonb_agg(x),'[]'::jsonb) FROM jsonb_array_elements(v_expenses) x WHERE x->>'created_by'=u.id::text),
    'cash_purchases_detail',(SELECT COALESCE(jsonb_agg(x),'[]'::jsonb) FROM jsonb_array_elements(v_purchases) x WHERE x->>'buyer_id'=u.id::text)
  ) ORDER BY COALESCE(u.full_name,u.email)),'[]'::jsonb)
  INTO v_users
  FROM ids JOIN public.users u ON u.id=ids.id;

  RETURN jsonb_build_object(
    'success',true,
    'branch_id',p_branch_id,'branch_name',v_branch_name,'business_date',p_business_date,
    'business_day_mode',v_mode,'window_start',v_start,'window_end',v_end,
    'window_end_inclusive',v_end_inclusive,
    'gross_sales',round(v_gross,2),'discounts',round(v_discounts,2),'taxes',round(v_taxes,2),'returns',round(v_returns,2),
    'net_sales',round(v_net_sales,2),'expenses',round(v_expense_total,2),'cash_purchases',round(v_cash_purchases,2),
    'net_after_expenses',round(v_net_sales-v_expense_total,2),
    'net_after_expenses_and_cash_purchases',round(v_net_sales-v_expense_total-v_cash_purchases,2),
    'cash_sales',round(v_cash_sales,2),'cash_expenses',round(v_cash_expenses,2),
    'cash_after_outflows',round(v_cash_sales-v_cash_expenses-v_cash_purchases,2),
    'invoice_count',jsonb_array_length(v_sales),'shift_count',jsonb_array_length(v_shifts),
    'payment_methods',v_payments,'shifts',v_shifts,'sales_details',v_sales,'expense_details',v_expenses,
    'cash_purchase_details',v_purchases,'users',v_users
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.normalize_day_close_cash(
  p_report jsonb,
  p_branch_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $function$
DECLARE
  v_start timestamptz := NULLIF(p_report->>'window_start','')::timestamptz;
  v_end timestamptz := NULLIF(p_report->>'window_end','')::timestamptz;
  -- Older callers without endpoint metadata retain their previous behavior.
  -- New reports explicitly declare the same boundary used by the builder.
  v_end_inclusive boolean := COALESCE((p_report->>'window_end_inclusive')::boolean,true);
  v_cash_expenses numeric := 0;
  v_cash_sales numeric := COALESCE(NULLIF(p_report->>'cash_sales','')::numeric,0);
  v_cash_purchases numeric := COALESCE(NULLIF(p_report->>'cash_purchases','')::numeric,0);
  v_snapshot_cash_expenses numeric := COALESCE(NULLIF(p_report->>'cash_expenses','')::numeric,0);
  v_snapshot_cash_after numeric := COALESCE(NULLIF(p_report->>'cash_after_outflows','')::numeric,0);
  v_normalized_cash_after numeric := 0;
  v_reconciled boolean := false;
BEGIN
  IF p_report IS NULL OR p_report='{}'::jsonb OR v_start IS NULL OR v_end IS NULL THEN
    RETURN COALESCE(p_report,'{}'::jsonb);
  END IF;

  SELECT COALESCE(round(sum(e.amount),2),0)
  INTO v_cash_expenses
  FROM public.expenses e
  WHERE e.branch_id=p_branch_id
    AND e.status='posted'
    AND e.created_at>=v_start
    AND (e.created_at<v_end OR (v_end_inclusive AND e.created_at=v_end))
    AND private.treasury_affects_shift_cash(e.treasury_account_id,e.branch_id);

  v_normalized_cash_after := round(v_cash_sales-v_cash_expenses-v_cash_purchases,2);
  v_reconciled :=
    round(v_snapshot_cash_expenses,2) <> round(v_cash_expenses,2)
    OR round(v_snapshot_cash_after,2) <> v_normalized_cash_after;

  RETURN p_report || jsonb_build_object(
    'cash_expenses',round(v_cash_expenses,2),
    'cash_after_outflows',v_normalized_cash_after,
    'cash_source_rule','branch_cash_only',
    'historical_reconciled',v_reconciled,
    'snapshot_cash_expenses',round(v_snapshot_cash_expenses,2),
    'snapshot_cash_after_outflows',round(v_snapshot_cash_after,2),
    'reconciliation_cash_expense_delta',round(v_cash_expenses-v_snapshot_cash_expenses,2),
    'reconciliation_cash_after_delta',round(v_normalized_cash_after-v_snapshot_cash_after,2)
  );
END;
$function$;

COMMIT;
