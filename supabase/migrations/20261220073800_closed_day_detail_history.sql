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

CREATE FUNCTION private.capture_closed_day_detail()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_start timestamptz;
  v_end timestamptz;
BEGIN
  IF NEW.status<>'closed' OR NEW.report_snapshot->'success' IS DISTINCT FROM 'true'::jsonb
    OR NOT (NEW.report_snapshot ?& ARRAY['window_start','window_end','sales_details'])
  THEN RETURN NEW; END IF;
  v_start := (NEW.report_snapshot->>'window_start')::timestamptz;
  v_end := (NEW.report_snapshot->>'window_end')::timestamptz;
  IF v_start IS NULL OR v_end IS NULL THEN RETURN NEW; END IF;
  INSERT INTO private.closed_day_detail_manifests(close_id,window_start,window_end)
    VALUES (NEW.id,v_start,v_end);

  -- Use the report's exact invoice set, including any branch-specific time rules.
  INSERT INTO private.closed_day_detail_lines(close_id,kind,source_id,evidence)
  SELECT NEW.id,'sale_item',si.id::text,jsonb_build_object(
    'sale_id',s.id,'invoice_number',s.invoice_number,'occurred_at',s.created_at,
    'product_id',si.product_id,'product_name',coalesce(si.product_name_snapshot,p.name),
    'product_name_source',CASE WHEN si.product_name_snapshot IS NOT NULL THEN 'posting'
                               WHEN p.name IS NOT NULL THEN 'close' END,
    'product_code',coalesce(si.product_sku_snapshot,p.sku),
    'warehouse_id',s.warehouse_id,'warehouse_name',w.name,
    'quantity',si.quantity,'unit',si.unit_name,'unit_price',si.unit_price,
    'discount',si.discount_amount,'total',si.total
  )
  FROM jsonb_array_elements(NEW.report_snapshot->'sales_details') AS recorded(sale)
  JOIN public.sales s ON s.id=(recorded.sale->>'sale_id')::uuid AND s.branch_id=NEW.branch_id
  JOIN public.sale_items si ON si.sale_id=s.id
  LEFT JOIN public.products p ON p.id=si.product_id AND p.branch_id=NEW.branch_id
  LEFT JOIN public.warehouses w ON w.id=s.warehouse_id AND w.branch_id=NEW.branch_id;

  INSERT INTO private.closed_day_detail_lines(close_id,kind,source_id,evidence)
  SELECT NEW.id,'stock_movement',l.id::text,jsonb_build_object(
    'occurred_at',l.created_at,'entry_type',l.entry_type,'reference_number',l.reference_number,
    'product_id',l.product_id,'product_name',coalesce(l.product_name_snapshot,p.name),
    'product_name_source',CASE WHEN l.product_name_snapshot IS NOT NULL THEN 'posting'
                               WHEN p.name IS NOT NULL THEN 'close' END,
    'raw_material_id',l.raw_material_id,'raw_material_name',coalesce(l.raw_material_name_snapshot,rm.name),
    'warehouse_id',l.warehouse_id,'warehouse_name',w.name,
    'quantity',l.quantity,'before_quantity',l.before_qty,'after_quantity',l.after_qty,
    'unit',l.unit_name_snapshot,'unit_cost',l.unit_cost,'total_cost',l.total_cost
  )
  FROM public.inventory_ledger l
  LEFT JOIN public.products p ON p.id=l.product_id AND p.branch_id=NEW.branch_id
  LEFT JOIN public.raw_materials rm ON rm.id=l.raw_material_id AND rm.branch_id=NEW.branch_id
  LEFT JOIN public.warehouses w ON w.id=l.warehouse_id AND w.branch_id=NEW.branch_id
  WHERE l.branch_id=NEW.branch_id AND l.created_at>=v_start AND l.created_at<v_end;

  -- Journals use their posted accounting date, not the POS shift's UTC interval.
  INSERT INTO private.closed_day_detail_lines(close_id,kind,source_id,evidence)
  SELECT NEW.id,'journal_line',jl.id::text,jsonb_build_object(
    'journal_id',je.id,'entry_number',je.entry_number,'entry_date',je.entry_date,
    'occurred_at',je.created_at,'reference_number',je.reference_number,
    'account_id',jl.account_id,'account_code',a.code,'account_name',a.name,'account_name_en',a.name_en,
    'debit',jl.debit,'credit',jl.credit
  )
  FROM public.journal_entries je JOIN public.journal_entry_lines jl ON jl.journal_entry_id=je.id
  LEFT JOIN public.chart_of_accounts a ON a.id=jl.account_id AND a.branch_id=NEW.branch_id
  WHERE je.branch_id=NEW.branch_id AND je.entry_date=NEW.business_date;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.capture_closed_day_detail() FROM PUBLIC,anon,authenticated,service_role;

-- AFTER INSERT runs for both manual and automatic seals, but not for a
-- repeated INSERT ON CONFLICT DO NOTHING. Failure aborts the original seal.
CREATE TRIGGER capture_closed_day_detail_after_seal
AFTER INSERT ON public.daily_closes
FOR EACH ROW EXECUTE FUNCTION private.capture_closed_day_detail();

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
