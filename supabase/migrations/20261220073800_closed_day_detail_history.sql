-- Fail closed if a deployed day-close implementation has drifted. Production
-- has a stricter active-state window guard than the blank CI replay; keep it.
DO $guard$
DECLARE
  v_expected record;
  v_body_sha text;
BEGIN
  FOR v_expected IN SELECT * FROM (VALUES
    ('public._build_day_closing_report(uuid,date)', ARRAY[
      'b8e80d02e82b333b3d279679a98c0db7c59a1c855792ead50e40e42b591afe5d',
      '0a261e427501de1b6160fcffe2edfaa4529e7515f182d7c87273cfd4650cc498']),
    ('public._finalize_day_close(uuid,date,uuid)', ARRAY[
      '2b45711a944d2c0e45d4c99b44f4ce819210600b940ba31abd079334f89e3fdc']),
    ('public.rollover_business_day(uuid)', ARRAY[
      '5737dffd5396cc1f671b83447fb7ac8b1cc1e93c3a7514032e9d4f84a4be694b']),
    ('private.run_due_business_day_closes()', ARRAY[
      '8f6842e64ddcf9e8382a875835fbb25dab609bb8ace6a2bad79291459f27bb77'])
  ) AS q(signature, body_hashes) LOOP
    SELECT encode(sha256(convert_to(replace(p.prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')
    INTO v_body_sha FROM pg_catalog.pg_proc p WHERE p.oid=to_regprocedure(v_expected.signature)
      AND p.prosecdef AND p.provolatile='v';
    IF (v_body_sha=ANY(v_expected.body_hashes)) IS NOT TRUE THEN
      RAISE EXCEPTION 'DAY_CLOSE_PREDECESSOR_DRIFT: %',v_expected.signature;
    END IF;
  END LOOP;
END;
$guard$;

-- Freeze detail when a new day is sealed. No backfill: missing historical
-- detail is reported explicitly, never reconstructed from today's settings.
-- Only the sealed day owns these rows. Product/warehouse/account UUIDs in
-- payloads are evidence, not FKs; current definitions are not read by the RPC.
CREATE TABLE private.closed_day_detail_manifests (
  close_id uuid PRIMARY KEY REFERENCES public.daily_closes(id) ON DELETE CASCADE,
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL CHECK (window_end >= window_start),
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE private.closed_day_detail_lines (
  close_id uuid NOT NULL REFERENCES private.closed_day_detail_manifests(close_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('sale_item','stock_movement','journal_line')),
  source_id text NOT NULL,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence)='object'),
  PRIMARY KEY(close_id,kind,source_id)
);
ALTER TABLE private.closed_day_detail_manifests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.closed_day_detail_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.closed_day_detail_manifests,private.closed_day_detail_lines
  FROM PUBLIC,anon,authenticated,service_role;

-- Seals are written only through the existing security-definer close paths,
-- not directly by an authenticated client supplying a fabricated snapshot.
-- Keep normal report SELECT privileges and authorized tenant removal intact.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.daily_closes FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.protect_closed_day_snapshot()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $function$
BEGIN
  IF NEW.report_snapshot IS DISTINCT FROM OLD.report_snapshot
    OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
    OR NEW.business_date IS DISTINCT FROM OLD.business_date
    OR NEW.closed_at IS DISTINCT FROM OLD.closed_at
    OR NEW.status IS DISTINCT FROM OLD.status
  THEN RAISE EXCEPTION 'DAY_CLOSE_SNAPSHOT_IMMUTABLE'; END IF;
  RETURN NEW; -- permits closed_by to be nulled by an authorized account removal
END;
$function$;
REVOKE ALL ON FUNCTION private.protect_closed_day_snapshot() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER protect_closed_day_snapshot_update
BEFORE UPDATE ON public.daily_closes
FOR EACH ROW EXECUTE FUNCTION private.protect_closed_day_snapshot();

-- Resolve the window using the existing path (including any required state
-- initialization) before opening the read-only snapshot. The same report core
-- is used for preview and sealing; only sealing also gathers archive detail.
CREATE FUNCTION private.build_day_closing_report_from_window(p_branch_id uuid, p_business_date date, v_window jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_start timestamptz:=(v_window->>'start_at')::timestamptz;
  v_end timestamptz:=(v_window->>'end_at')::timestamptz;
  v_mode text:=COALESCE(v_window->>'mode','fixed_time');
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
    AND s.created_at<=v_end;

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
    AND e.created_at<=v_end;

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
    AND p.created_at<=v_end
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
    AND s.opened_at<=v_end
    AND COALESCE(s.closed_at,now())>=v_start;

  WITH sale_rows AS (
    SELECT s.id
    FROM public.sales s
    WHERE s.branch_id=p_branch_id
      AND COALESCE(s.is_archived,false)=false
      AND s.created_at>=v_start AND s.created_at<=v_end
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

REVOKE ALL ON FUNCTION private.build_day_closing_report_from_window(uuid,date,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public._build_day_closing_report(p_branch_id uuid, p_business_date date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO public,pg_temp
AS $function$
DECLARE
  v_window jsonb := public._resolve_business_day_window(p_branch_id,p_business_date);
BEGIN
  RETURN private.build_day_closing_report_from_window(p_branch_id,p_business_date,v_window);
END;
$function$;

-- A STABLE read over one PostgreSQL MVCC snapshot: a concurrent checkout
-- is visible in all of invoice, inventory and journal evidence, or none.
-- Window resolution has already run in the calling transaction. This helper
-- does not write, revoke authorizations, or change the original report shape.
CREATE FUNCTION private.prepare_closed_day_seal(p_branch_id uuid,p_business_date date,p_window jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_report jsonb;
  v_start timestamptz;
  v_end timestamptz;
  v_lines jsonb;
  v_captured_at timestamptz := clock_timestamp();
BEGIN
  v_report := private.normalize_day_close_cash(
    private.build_day_closing_report_from_window(p_branch_id,p_business_date,p_window),p_branch_id
  );
  v_start := (v_report->>'window_start')::timestamptz;
  v_end := (v_report->>'window_end')::timestamptz;
  IF v_start IS NULL OR v_end IS NULL OR v_report->'success' IS DISTINCT FROM 'true'::jsonb
    OR NOT (v_report ? 'sales_details') THEN RAISE EXCEPTION 'DAY_CLOSE_ARCHIVE_REPORT_INVALID'; END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('kind',r.kind,'source_id',r.source_id,'evidence',r.evidence)),'[]'::jsonb)
  INTO v_lines
  FROM (
SELECT 'sale_item'::text,si.id::text,jsonb_build_object(
    'sale_id',s.id,'invoice_number',s.invoice_number,'occurred_at',s.created_at,
    'product_id',si.product_id,'product_name',coalesce(si.product_name_snapshot,p.name),
    'product_name_source',CASE WHEN si.product_name_snapshot IS NOT NULL THEN 'posting'
                               WHEN p.name IS NOT NULL THEN 'capture' END,
    'product_code',coalesce(si.product_sku_snapshot,p.sku),
    'warehouse_id',s.warehouse_id,'warehouse_name',w.name,
    'warehouse_name_source',CASE WHEN w.name IS NOT NULL THEN 'capture' END,
    'quantity',si.quantity,'unit',si.unit_name,'unit_price',si.unit_price,
    'discount',si.discount_amount,'total',si.total
  )
  FROM jsonb_array_elements(v_report->'sales_details') AS recorded(sale)
  JOIN public.sales s ON s.id=(recorded.sale->>'sale_id')::uuid AND s.branch_id=p_branch_id
  JOIN public.sale_items si ON si.sale_id=s.id
  LEFT JOIN public.products p ON p.id=si.product_id AND p.branch_id=p_branch_id
  LEFT JOIN public.warehouses w ON w.id=s.warehouse_id AND w.branch_id=p_branch_id
  UNION ALL
  SELECT 'stock_movement'::text,l.id::text,jsonb_build_object(
    'occurred_at',l.created_at,'entry_type',l.entry_type,'reference_number',l.reference_number,
    'product_id',l.product_id,'product_name',coalesce(l.product_name_snapshot,p.name),
    'product_name_source',CASE WHEN l.product_name_snapshot IS NOT NULL THEN 'posting'
                               WHEN p.name IS NOT NULL THEN 'capture' END,
    'raw_material_id',l.raw_material_id,'raw_material_name',coalesce(l.raw_material_name_snapshot,rm.name),
    'raw_material_name_source',CASE WHEN l.raw_material_name_snapshot IS NOT NULL THEN 'posting'
                                    WHEN rm.name IS NOT NULL THEN 'capture' END,
    'warehouse_id',l.warehouse_id,'warehouse_name',w.name,
    'warehouse_name_source',CASE WHEN w.name IS NOT NULL THEN 'capture' END,
    'quantity',l.quantity,'before_quantity',l.before_qty,'after_quantity',l.after_qty,
    'unit',l.unit_name_snapshot,'unit_cost',l.unit_cost,'total_cost',l.total_cost
  )
  FROM public.inventory_ledger l
  LEFT JOIN public.products p ON p.id=l.product_id AND p.branch_id=p_branch_id
  LEFT JOIN public.raw_materials rm ON rm.id=l.raw_material_id AND rm.branch_id=p_branch_id
  LEFT JOIN public.warehouses w ON w.id=l.warehouse_id AND w.branch_id=p_branch_id
  WHERE l.branch_id=p_branch_id AND l.created_at>=v_start AND l.created_at<v_end
  UNION ALL
  SELECT 'journal_line'::text,jl.id::text,jsonb_build_object(
    'journal_id',je.id,'entry_number',je.entry_number,'entry_date',je.entry_date,
    'occurred_at',je.created_at,'reference_number',je.reference_number,
    'account_id',jl.account_id,'account_code',a.code,'account_name',a.name,'account_name_en',a.name_en,
    'account_name_source',CASE WHEN a.name IS NOT NULL THEN 'capture' END,
    'debit',jl.debit,'credit',jl.credit
  )
  FROM public.journal_entries je JOIN public.journal_entry_lines jl ON jl.journal_entry_id=je.id
  LEFT JOIN public.chart_of_accounts a ON a.id=jl.account_id AND a.branch_id=p_branch_id
  WHERE je.branch_id=p_branch_id AND je.entry_date=p_business_date

  ) AS r(kind,source_id,evidence);
  RETURN jsonb_build_object('report',v_report,'window_start',v_start,'window_end',v_end,
    'captured_at',v_captured_at,'lines',v_lines);
END;
$function$;
REVOKE ALL ON FUNCTION private.prepare_closed_day_seal(uuid,date,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Store only after the corresponding daily close won the INSERT. A failure
-- aborts both inserts. A retry reads the existing close without re-archiving it.
CREATE FUNCTION private.persist_closed_day_detail(p_close_id uuid,p_seal jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  INSERT INTO private.closed_day_detail_manifests(close_id,window_start,window_end,captured_at)
  VALUES (p_close_id,(p_seal->>'window_start')::timestamptz,(p_seal->>'window_end')::timestamptz,
    (p_seal->>'captured_at')::timestamptz);
  INSERT INTO private.closed_day_detail_lines(close_id,kind,source_id,evidence)
  SELECT p_close_id,x.kind,x.source_id,x.evidence
  FROM jsonb_to_recordset(p_seal->'lines') AS x(kind text,source_id text,evidence jsonb);
END;
$function$;
REVOKE ALL ON FUNCTION private.persist_closed_day_detail(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public._finalize_day_close(
  p_branch_id uuid,p_business_date date,p_closed_by uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id uuid;
  v_report jsonb;
  v_seal jsonb;
  v_existing jsonb;
  v_window jsonb;
  v_mode text;
BEGIN
  IF p_branch_id IS NULL OR p_business_date IS NULL THEN
    RETURN jsonb_build_object('success',false,'error','INVALID_DAY_CLOSE_SCOPE');
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('day_close:'||p_branch_id::text||':'||p_business_date::text,0)
  );
  SELECT id,report_snapshot INTO v_id,v_existing
  FROM public.daily_closes
  WHERE branch_id=p_branch_id AND business_date=p_business_date;
  IF v_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'success',true,'already_closed',true,'daily_close_id',v_id,
      'report',v_existing
    );
  END IF;

  IF EXISTS(
    SELECT 1 FROM public.shifts
    WHERE branch_id=p_branch_id AND status='open'
  ) THEN
    RETURN jsonb_build_object('success',false,'error','OPEN_SHIFTS_REMAIN');
  END IF;

  v_window := public._resolve_business_day_window(p_branch_id,p_business_date);
  v_mode := COALESCE(v_window->>'mode','fixed_time');
  IF v_mode='shift_span'
     AND COALESCE((v_window->>'has_shifts')::boolean,false) IS NOT TRUE THEN
    RETURN jsonb_build_object('success',false,'error','NO_SHIFTS_FOR_DAY');
  END IF;

  v_seal := private.prepare_closed_day_seal(p_branch_id,p_business_date,v_window);
  v_report := v_seal->'report';
  INSERT INTO public.daily_closes(branch_id,business_date,closed_by,report_snapshot)
  VALUES(p_branch_id,p_business_date,p_closed_by,v_report)
  ON CONFLICT(branch_id,business_date) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT id,report_snapshot INTO v_id,v_existing
    FROM public.daily_closes
    WHERE branch_id=p_branch_id AND business_date=p_business_date;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'DAY_CLOSE_CONCURRENT_INSERT_NOT_VISIBLE';
    END IF;
    RETURN jsonb_build_object(
      'success',true,'already_closed',true,'daily_close_id',v_id,
      'report',v_existing
    );
  END IF;

  PERFORM private.persist_closed_day_detail(v_id,v_seal);
  RETURN jsonb_build_object(
    'success',true,'already_closed',false,'daily_close_id',v_id,'report',v_report
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.rollover_business_day(p_branch_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid:=auth.uid();
  v_state public.business_day_state%ROWTYPE;
  v_shift public.shifts%ROWTYPE;
  v_report jsonb;
  v_seal jsonb;
  v_window jsonb;
  v_close_id uuid;
  v_next_date date;
  v_now timestamptz:=now();
  v_auto boolean:=false;
  v_cutoff timestamptz;
  v_expected numeric(14,2);
  v_shift_preserved boolean:=true;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success',false,'error','AUTH_REQUIRED');
  END IF;
  IF NOT public.is_pos_admin() AND NOT public.can_permission('shifts.day_close') THEN
    RETURN jsonb_build_object('success',false,'error','PERMISSION_DENIED','permission','shifts.day_close');
  END IF;
  IF NOT public.is_pos_admin() AND NOT public.user_may_access_branch(p_branch_id) THEN
    RETURN jsonb_build_object('success',false,'error','BRANCH_MISMATCH');
  END IF;

  -- Serialize against the scheduled day-close runner before taking the state lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('auto_business_day_close:'||p_branch_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('business_day_state:'||p_branch_id::text,0));
  PERFORM public._ensure_business_day_state(p_branch_id);

  SELECT * INTO v_state
  FROM public.business_day_state
  WHERE branch_id=p_branch_id
  FOR UPDATE;

  SELECT COALESCE(bs.business_day_mode='fixed_time' AND bs.auto_close_shift_at_day_end,false)
  INTO v_auto FROM public.branch_settings bs WHERE bs.branch_id=p_branch_id;
  IF COALESCE(v_auto,false) THEN
    PERFORM pg_advisory_xact_lock(hashtext(p_branch_id::text)::bigint);
  END IF;

  SELECT * INTO v_shift
  FROM public.shifts s
  WHERE s.branch_id=p_branch_id AND s.status='open'
  ORDER BY s.opened_at DESC,s.id DESC
  LIMIT 1 FOR UPDATE;

  IF v_shift.id IS NULL THEN
    RETURN jsonb_build_object('success',false,'error','NO_OPEN_SHIFT_FOR_ROLLOVER');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.daily_closes dc
    WHERE dc.branch_id=p_branch_id AND dc.business_date=v_state.business_date
  ) THEN
    RETURN jsonb_build_object('success',false,'error','CURRENT_BUSINESS_DAY_ALREADY_CLOSED');
  END IF;

  IF COALESCE(v_auto,false) THEN
    -- Before the scheduled cutoff an explicit authorized manual close is allowed.
    -- A due or historic cutoff belongs to the scheduled/reconciliation path;
    -- never substitute the current timestamp for a past cutoff.
    v_cutoff:=private.business_day_fixed_cutoff(p_branch_id,v_state.business_date);
    IF v_cutoff IS NULL OR v_cutoff < v_now-interval '24 hours' THEN
      RETURN jsonb_build_object('success',false,'error','HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW');
    END IF;
    IF v_cutoff<=v_now THEN
      RETURN jsonb_build_object('success',false,'error','SCHEDULED_DAY_CLOSE_DUE');
    END IF;
    IF NOT public.is_pos_admin() AND (NOT public.can_permission('shifts.close')
      OR (v_shift.cashier_id<>v_uid AND NOT public.can_permission('shifts.manage'))) THEN
      RETURN jsonb_build_object('success',false,'error','SHIFT_CLOSE_DENIED','permission','shifts.close');
    END IF;
    IF v_shift.opened_at<v_state.started_at OR v_shift.opened_at>v_now OR v_state.started_at IS NULL
      OR (SELECT count(*) FROM public.shifts WHERE branch_id=p_branch_id AND status='open')<>1 THEN
      RETURN jsonb_build_object('success',false,'error','SHIFT_DAY_BOUNDARY_REVIEW_REQUIRED');
    END IF;
  END IF;

  -- Normalize exactly once at sealing, not on each read of a closed date.
  -- Build while the shift is open so the live reporting window is retained.
  v_window:=public._resolve_business_day_window(p_branch_id,v_state.business_date);
  v_seal:=private.prepare_closed_day_seal(p_branch_id,v_state.business_date,v_window);
  v_report:=v_seal->'report';

  IF COALESCE(v_auto,false) THEN
    IF NOT COALESCE((v_report->>'success')::boolean,false) OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(v_report->'shifts','[]'::jsonb)) s
      WHERE s->>'shift_id'=v_shift.id::text
    ) THEN RAISE EXCEPTION 'SHIFT_DAY_REPORT_MISSING'; END IF;
    v_expected:=public._compute_shift_expected_cash(v_shift.id);
    IF v_expected IS NULL THEN RAISE EXCEPTION 'SHIFT_EXPECTED_CASH_MISSING'; END IF;
    UPDATE public.shifts SET status='closed',closed_at=v_now,expected_amount=v_expected,
      actual_amount=NULL,difference=NULL,
      notes=concat_ws(E'\\n',NULLIF(notes,''),'AUTO_CLOSED_WITH_MANUAL_DAY_ROLLOVER')
    WHERE id=v_shift.id AND branch_id=p_branch_id AND status='open';
    IF NOT FOUND THEN RAISE EXCEPTION 'SHIFT_CONCURRENT_CLOSE'; END IF;
    -- Refresh the sealed shift row only; keep the original report time range and totals.
    v_report:=jsonb_set(v_report,'{shifts}',(
      SELECT jsonb_agg(CASE WHEN x.value->>'shift_id'=v_shift.id::text THEN
        x.value||jsonb_build_object('status','closed','closed_at',v_now,'expected_amount',v_expected,
          'actual_amount',NULL,'difference',NULL) ELSE x.value END ORDER BY x.ordinality)
      FROM jsonb_array_elements(v_report->'shifts') WITH ORDINALITY AS x(value,ordinality)
    ));
    v_shift_preserved:=false;
  END IF;

  INSERT INTO public.daily_closes(branch_id,business_date,closed_by,report_snapshot)
  VALUES(p_branch_id,v_state.business_date,v_uid,v_report)
  RETURNING id INTO v_close_id;
  PERFORM private.persist_closed_day_detail(v_close_id,v_seal);

  v_next_date:=public._next_unclosed_business_date(p_branch_id,v_state.business_date+1);

  UPDATE public.business_day_state
  SET business_date=v_next_date,
      started_at=v_now,
      updated_at=v_now
  WHERE branch_id=p_branch_id;

  PERFORM public.log_audit_action(
    p_branch_id,
    'business_day_rollover',
    'daily_close',
    v_close_id,
    jsonb_build_object(
      'closed_business_date',v_state.business_date,
      'next_business_date',v_next_date,
      'shift_id',v_shift.id,
      'shift_preserved',v_shift_preserved,
      'boundary_at',v_now
    )
  );

  RETURN jsonb_build_object(
    'success',true,
    'rolled_over',true,
    'daily_close_id',v_close_id,
    'closed_business_date',v_state.business_date,
    'next_business_date',v_next_date,
    'shift_id',v_shift.id,
    'shift_preserved',v_shift_preserved,
    'boundary_at',v_now,
    'report',v_report
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION private.run_due_business_day_closes()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  v_branch record;
  v_state jsonb;
  v_state_date date;
  v_last_close date;
  v_candidate date;
  v_cutoff timestamptz;
  v_report jsonb;
  v_seal jsonb;
  v_window jsonb;
  v_existing_status text;
  v_branch_closed jsonb;
  v_close_id uuid;
  v_closed_count integer := 0;
  v_errors jsonb := '[]'::jsonb;
  v_closed jsonb := '[]'::jsonb;
BEGIN
  FOR v_branch IN
    SELECT b.id AS branch_id
    FROM public.branches b
    JOIN public.organizations o ON o.id=b.organization_id
    JOIN public.branch_settings bs ON bs.branch_id=b.id
    WHERE b.is_active=true
      AND o.is_active=true
      AND COALESCE(bs.business_day_mode,'fixed_time')='fixed_time'
    ORDER BY b.id
  LOOP
    v_branch_closed:='[]'::jsonb;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('auto_business_day_close:'||v_branch.branch_id::text,0));

      v_state:=public._ensure_business_day_state(v_branch.branch_id);
      v_state_date:=NULLIF(v_state->>'business_date','')::date;

      SELECT max(dc.business_date)
      INTO v_last_close
      FROM public.daily_closes dc
      WHERE dc.branch_id=v_branch.branch_id
        AND dc.status='closed';

      -- A legacy close can leave the live state on a date already recorded.
      -- Start no later than the live date so the cutoff check can recover it.
      v_candidate:=LEAST(COALESCE(v_last_close+1,v_state_date),v_state_date);

      WHILE v_candidate IS NOT NULL
        AND v_state_date IS NOT NULL
        AND v_candidate<=v_state_date
      LOOP
        v_cutoff:=private.business_day_fixed_cutoff(v_branch.branch_id,v_candidate);
        EXIT WHEN v_cutoff IS NULL OR now()<v_cutoff;

        SELECT dc.status INTO v_existing_status
        FROM public.daily_closes dc
        WHERE dc.branch_id=v_branch.branch_id AND dc.business_date=v_candidate;

        IF FOUND THEN
          IF v_state_date=v_candidate AND v_existing_status='closed' THEN
            -- The immutable snapshot stays untouched; only its stale live
            -- pointer moves, at this date's actual cutoff. No shift handoff.
            UPDATE public.business_day_state
            SET business_date=v_candidate+1,
                started_at=v_cutoff,
                updated_at=now()
            WHERE branch_id=v_branch.branch_id;
            v_state_date:=v_candidate+1;
          END IF;
          v_candidate:=v_candidate+1;
          CONTINUE;
        END IF;

        -- When closing the currently active state, advance it first at the exact
        -- configured cutoff. The function call is transactional; any later error
        -- rolls the state change back with the snapshot insert.
        IF v_state_date=v_candidate THEN
          -- Do not skip future pre-existing snapshots: each subsequent
          -- date must pass its own cutoff before the live pointer advances.
          UPDATE public.business_day_state
          SET business_date=v_candidate+1,
              started_at=v_cutoff,
              updated_at=now()
          WHERE branch_id=v_branch.branch_id;

          v_state_date:=v_candidate+1;
        END IF;

        -- The shift and day-close snapshot are committed together, or both roll back.
        -- Manual-close configuration blocks day-close when an eligible shift is still open.
        IF EXISTS(
          SELECT 1 FROM public.shifts s
          WHERE s.branch_id=v_branch.branch_id AND s.status='open'
            AND s.opened_at<v_cutoff
        ) THEN
          IF NOT COALESCE((
            SELECT bs.auto_close_shift_at_day_end
            FROM public.branch_settings bs WHERE bs.branch_id=v_branch.branch_id
          ),false) THEN
            RAISE EXCEPTION 'SHIFT_CLOSE_REQUIRED_BY_BRANCH_SETTINGS';
          END IF;
          PERFORM private.close_shift_at_business_day_cutoff(v_branch.branch_id,v_cutoff);
        END IF;

        v_window:=public._resolve_business_day_window(v_branch.branch_id,v_candidate);
        v_seal:=private.prepare_closed_day_seal(v_branch.branch_id,v_candidate,v_window);
        v_report:=v_seal->'report';

        INSERT INTO public.daily_closes(
          branch_id,
          business_date,
          status,
          closed_at,
          closed_by,
          report_snapshot
        )
        VALUES(
          v_branch.branch_id,
          v_candidate,
          'closed',
          v_cutoff,
          NULL,
          v_report
        )
        ON CONFLICT DO NOTHING
        RETURNING id INTO v_close_id;

        IF v_close_id IS NOT NULL THEN
          PERFORM private.persist_closed_day_detail(v_close_id,v_seal);
          v_branch_closed:=v_branch_closed || jsonb_build_array(jsonb_build_object(
            'branch_id',v_branch.branch_id,
            'business_date',v_candidate,
            'closed_at',v_cutoff,
            'daily_close_id',v_close_id
          ));
        END IF;

        v_close_id:=NULL;
        v_candidate:=v_candidate+1;
      END LOOP;
      -- Report only durable snapshots; a failure rolls back the whole branch.
      v_closed_count:=v_closed_count+jsonb_array_length(v_branch_closed);
      v_closed:=v_closed || v_branch_closed;
    EXCEPTION WHEN OTHERS THEN
      v_errors:=v_errors || jsonb_build_array(jsonb_build_object(
        'branch_id',v_branch.branch_id,
        'error',SQLERRM,
        'sqlstate',SQLSTATE
      ));
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'success',jsonb_array_length(v_errors)=0,
    'closed_count',v_closed_count,
    'closed',v_closed,
    'errors',v_errors,
    'checked_at',now()
  );
END;
$function$;

CREATE FUNCTION public.get_closed_day_detail(
  p_branch_id uuid, p_business_date date, p_kind text, p_after text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_close_id uuid;
  v_manifest private.closed_day_detail_manifests%ROWTYPE;
  v_rows jsonb;
  v_count integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF (public.can_permission('reports.view') AND public.can_permission('reports.financial')
      AND public.can_permission('history.unlimited')) IS NOT TRUE
    THEN RAISE EXCEPTION 'PERMISSION_DENIED'; END IF;
  IF p_branch_id IS NULL OR public.user_may_access_branch(p_branch_id) IS NOT TRUE
    THEN RAISE EXCEPTION 'BRANCH_ACCESS_DENIED'; END IF;
  IF p_business_date IS NULL OR NOT isfinite(p_business_date) OR p_kind IS NULL
    OR p_kind NOT IN ('sale_item','stock_movement','journal_line') OR length(p_after)>64
    THEN RAISE EXCEPTION 'INVALID_CLOSED_DAY_DETAIL_REQUEST'; END IF;
  SELECT d.id INTO v_close_id FROM public.daily_closes d
    WHERE d.branch_id=p_branch_id AND d.business_date=p_business_date AND d.status='closed';
  IF NOT FOUND THEN RETURN jsonb_build_object('status','day_not_closed'); END IF;
  SELECT * INTO v_manifest FROM private.closed_day_detail_manifests m WHERE m.close_id=v_close_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('status','historical_detail_unavailable'); END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('source_id',x.source_id,'evidence',x.evidence) ORDER BY x.source_id)
           FILTER(WHERE x.position<=20),'[]'::jsonb),count(*)
  INTO v_rows,v_count FROM (
    SELECT l.source_id,l.evidence,row_number() OVER (ORDER BY l.source_id) AS position
    FROM private.closed_day_detail_lines l
    WHERE l.close_id=v_close_id AND l.kind=p_kind AND l.source_id>coalesce(p_after,'')
    ORDER BY l.source_id LIMIT 21
  ) x;
  RETURN jsonb_build_object('status','recorded','window_start',v_manifest.window_start,
    'window_end',v_manifest.window_end,'captured_at',v_manifest.captured_at,
    'rows',v_rows,'next_cursor',CASE WHEN v_count>20 THEN v_rows->19->>'source_id' END);
END;
$function$;
REVOKE ALL ON FUNCTION public.get_closed_day_detail(uuid,date,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_closed_day_detail(uuid,date,text,text) TO authenticated;
