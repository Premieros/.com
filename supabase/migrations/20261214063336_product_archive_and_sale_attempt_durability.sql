-- Preserve historical references before deciding whether a product can be
-- physically removed. In particular, sale_items.product_id is SET NULL and
-- inventory_ledger.product_id is CASCADE, so a DELETE can succeed while
-- silently detaching or erasing history instead of raising 23503.

CREATE OR REPLACE FUNCTION public.delete_or_archive_product(
  p_product_id uuid,
  p_branch_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $function$
DECLARE
  v_product public.products%ROWTYPE;
  v_fk record;
  v_predicate text;
  v_referenced boolean;
  v_is_service_role boolean := COALESCE(current_setting('role', true), '') = 'service_role';
BEGIN
  IF auth.uid() IS NULL AND NOT v_is_service_role THEN
    RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
  END IF;
  IF NOT v_is_service_role AND NOT public.can_permission('products.delete') THEN
    RETURN jsonb_build_object('success', false, 'error', 'PERMISSION_DENIED', 'permission', 'products.delete');
  END IF;
  IF NOT v_is_service_role AND NOT public.user_may_access_branch(p_branch_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
  END IF;

  SELECT * INTO v_product
  FROM public.products
  WHERE id = p_product_id AND branch_id = p_branch_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'PRODUCT_NOT_FOUND');
  END IF;

  -- Inspect every FK that targets products.id, including composite
  -- (product_id, branch_id) keys and both CASCADE and SET NULL references.
  FOR v_fk IN
    SELECT c.conrelid, c.conkey, c.confkey
    FROM pg_constraint c
    WHERE c.contype = 'f' AND c.confrelid = 'public.products'::regclass
  LOOP
    SELECT string_agg(
      format('src.%I = (SELECT dst.%I FROM public.products dst WHERE dst.id = $1)', src_col.attname, dst_col.attname),
      ' AND ' ORDER BY fk.ordinality
    ) INTO v_predicate
    FROM unnest(v_fk.conkey, v_fk.confkey) WITH ORDINALITY AS fk(src_attnum, dst_attnum, ordinality)
    JOIN pg_attribute src_col ON src_col.attrelid = v_fk.conrelid AND src_col.attnum = fk.src_attnum
    JOIN pg_attribute dst_col ON dst_col.attrelid = 'public.products'::regclass AND dst_col.attnum = fk.dst_attnum;

    IF v_predicate IS NOT NULL THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s src WHERE %s)', v_fk.conrelid::regclass, v_predicate)
      INTO v_referenced USING p_product_id;
      IF v_referenced THEN
        UPDATE public.products
        SET is_active = false, updated_at = now()
        WHERE id = p_product_id AND branch_id = p_branch_id;
        IF NOT FOUND THEN
          RETURN jsonb_build_object('success', false, 'error', 'PRODUCT_NOT_CHANGED');
        END IF;
        RETURN jsonb_build_object('success', true, 'action', 'archived', 'product_id', p_product_id);
      END IF;
    END IF;
  END LOOP;

  DELETE FROM public.products WHERE id = p_product_id AND branch_id = p_branch_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'PRODUCT_NOT_DELETED');
  END IF;
  RETURN jsonb_build_object('success', true, 'action', 'deleted', 'product_id', p_product_id);
EXCEPTION WHEN foreign_key_violation THEN
  -- A reference can be added after the scan. The failed DELETE statement is
  -- rolled back atomically; keep the product and archive it instead.
  UPDATE public.products
  SET is_active = false, updated_at = now()
  WHERE id = p_product_id AND branch_id = p_branch_id;
  IF FOUND THEN
    RETURN jsonb_build_object('success', true, 'action', 'archived', 'product_id', p_product_id);
  END IF;
  RETURN jsonb_build_object('success', false, 'error', 'PRODUCT_NOT_CHANGED');
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_or_archive_product(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_or_archive_product(uuid, uuid) TO authenticated, service_role;

-- These values are snapshots of the item identity at the time it is sold.
-- Do not backfill them from today's product records: legacy rows stay explicitly
-- incomplete instead of being rewritten with guessed historical data.
ALTER TABLE public.sale_items
  ADD COLUMN IF NOT EXISTS product_name_snapshot text,
  ADD COLUMN IF NOT EXISTS product_sku_snapshot text,
  ADD COLUMN IF NOT EXISTS product_barcode_snapshot text,
  ADD COLUMN IF NOT EXISTS product_category_id_snapshot uuid,
  ADD COLUMN IF NOT EXISTS category_name_snapshot text,
  ADD COLUMN IF NOT EXISTS category_name_en_snapshot text;

ALTER TABLE public.inventory_ledger
  ADD COLUMN IF NOT EXISTS product_name_snapshot text,
  ADD COLUMN IF NOT EXISTS product_sku_snapshot text,
  ADD COLUMN IF NOT EXISTS product_barcode_snapshot text,
  ADD COLUMN IF NOT EXISTS product_category_id_snapshot uuid,
  ADD COLUMN IF NOT EXISTS category_name_snapshot text,
  ADD COLUMN IF NOT EXISTS category_name_en_snapshot text,
  ADD COLUMN IF NOT EXISTS unit_name_snapshot text,
  ADD COLUMN IF NOT EXISTS unit_name_en_snapshot text,
  ADD COLUMN IF NOT EXISTS raw_material_name_snapshot text,
  ADD COLUMN IF NOT EXISTS raw_material_code_snapshot text,
  ADD COLUMN IF NOT EXISTS raw_material_unit_name_snapshot text,
  ADD COLUMN IF NOT EXISTS raw_material_unit_name_en_snapshot text;
ALTER TABLE public.stock_transactions
  ADD COLUMN IF NOT EXISTS product_name_snapshot text,
  ADD COLUMN IF NOT EXISTS product_sku_snapshot text,
  ADD COLUMN IF NOT EXISTS product_barcode_snapshot text,
  ADD COLUMN IF NOT EXISTS product_category_id_snapshot uuid,
  ADD COLUMN IF NOT EXISTS category_name_snapshot text,
  ADD COLUMN IF NOT EXISTS category_name_en_snapshot text,
  ADD COLUMN IF NOT EXISTS unit_name_snapshot text,
  ADD COLUMN IF NOT EXISTS unit_name_en_snapshot text;
ALTER TABLE public.inventory_movements
  ADD COLUMN IF NOT EXISTS product_name_snapshot text,
  ADD COLUMN IF NOT EXISTS product_sku_snapshot text,
  ADD COLUMN IF NOT EXISTS product_barcode_snapshot text,
  ADD COLUMN IF NOT EXISTS product_category_id_snapshot uuid,
  ADD COLUMN IF NOT EXISTS category_name_snapshot text,
  ADD COLUMN IF NOT EXISTS category_name_en_snapshot text,
  ADD COLUMN IF NOT EXISTS unit_name_snapshot text,
  ADD COLUMN IF NOT EXISTS unit_name_en_snapshot text;

ALTER TABLE public.waste_entries
  ADD COLUMN IF NOT EXISTS product_name_snapshot text,
  ADD COLUMN IF NOT EXISTS product_sku_snapshot text,
  ADD COLUMN IF NOT EXISTS product_barcode_snapshot text,
  ADD COLUMN IF NOT EXISTS product_category_id_snapshot uuid,
  ADD COLUMN IF NOT EXISTS category_name_snapshot text,
  ADD COLUMN IF NOT EXISTS category_name_en_snapshot text,
  ADD COLUMN IF NOT EXISTS raw_material_name_snapshot text,
  ADD COLUMN IF NOT EXISTS raw_material_code_snapshot text,
  ADD COLUMN IF NOT EXISTS inventory_unit_name_snapshot text;

CREATE OR REPLACE FUNCTION public.capture_sale_item_product_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO public
AS $function$
BEGIN
  IF NEW.product_id IS NULL THEN RETURN NEW; END IF;
  SELECT p.name, p.sku, p.barcode, p.category_id, c.name, c.name_en
  INTO NEW.product_name_snapshot, NEW.product_sku_snapshot, NEW.product_barcode_snapshot,
       NEW.product_category_id_snapshot, NEW.category_name_snapshot, NEW.category_name_en_snapshot
  FROM public.products p
  LEFT JOIN public.categories c ON c.id = p.category_id AND c.branch_id = p.branch_id
  WHERE p.id = NEW.product_id;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_sale_item_product_snapshot ON public.sale_items;
CREATE TRIGGER trg_sale_item_product_snapshot
BEFORE INSERT ON public.sale_items
FOR EACH ROW EXECUTE FUNCTION public.capture_sale_item_product_snapshot();

CREATE OR REPLACE FUNCTION public.capture_inventory_ledger_product_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO public
AS $function$
BEGIN
  IF NEW.product_id IS NOT NULL THEN
    SELECT p.name, p.sku, p.barcode, p.category_id, c.name, c.name_en
    INTO NEW.product_name_snapshot, NEW.product_sku_snapshot, NEW.product_barcode_snapshot,
         NEW.product_category_id_snapshot, NEW.category_name_snapshot, NEW.category_name_en_snapshot
    FROM public.products p
    LEFT JOIN public.categories c ON c.id = p.category_id AND c.branch_id = p.branch_id
    WHERE p.id = NEW.product_id;
    SELECT pu.unit_name, pu.unit_name_en INTO NEW.unit_name_snapshot, NEW.unit_name_en_snapshot
    FROM public.product_units pu
    WHERE pu.product_id = NEW.product_id AND pu.is_base = true
    ORDER BY pu.id LIMIT 1;
  ELSIF NEW.raw_material_id IS NOT NULL THEN
    SELECT rm.name, rm.code, u.name, NULL::text
    INTO NEW.raw_material_name_snapshot, NEW.raw_material_code_snapshot,
         NEW.raw_material_unit_name_snapshot, NEW.raw_material_unit_name_en_snapshot
    FROM public.raw_materials rm LEFT JOIN public.units u ON u.id = rm.unit_id
    WHERE rm.id = NEW.raw_material_id;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.capture_product_movement_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO public
AS $function$
BEGIN
  IF NEW.product_id IS NULL THEN RETURN NEW; END IF;
  SELECT p.name, p.sku, p.barcode, p.category_id, c.name, c.name_en
  INTO NEW.product_name_snapshot, NEW.product_sku_snapshot, NEW.product_barcode_snapshot,
       NEW.product_category_id_snapshot, NEW.category_name_snapshot, NEW.category_name_en_snapshot
  FROM public.products p
  LEFT JOIN public.categories c ON c.id = p.category_id AND c.branch_id = p.branch_id
  WHERE p.id = NEW.product_id;
  SELECT pu.unit_name, pu.unit_name_en INTO NEW.unit_name_snapshot, NEW.unit_name_en_snapshot
  FROM public.product_units pu
  WHERE pu.product_id = NEW.product_id AND pu.is_base = true
  ORDER BY pu.id LIMIT 1;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_inventory_ledger_product_snapshot ON public.inventory_ledger;
CREATE TRIGGER trg_inventory_ledger_product_snapshot BEFORE INSERT ON public.inventory_ledger
FOR EACH ROW EXECUTE FUNCTION public.capture_inventory_ledger_product_snapshot();
DROP TRIGGER IF EXISTS trg_stock_transaction_product_snapshot ON public.stock_transactions;
CREATE TRIGGER trg_stock_transaction_product_snapshot BEFORE INSERT ON public.stock_transactions
FOR EACH ROW EXECUTE FUNCTION public.capture_product_movement_snapshot();
DROP TRIGGER IF EXISTS trg_inventory_movement_product_snapshot ON public.inventory_movements;
CREATE TRIGGER trg_inventory_movement_product_snapshot BEFORE INSERT ON public.inventory_movements
FOR EACH ROW EXECUTE FUNCTION public.capture_product_movement_snapshot();

CREATE OR REPLACE FUNCTION public.capture_waste_identity_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO public
AS $function$
BEGIN
  IF NEW.product_id IS NOT NULL THEN
    SELECT p.name, p.sku, p.barcode, p.category_id, c.name, c.name_en
    INTO NEW.product_name_snapshot, NEW.product_sku_snapshot, NEW.product_barcode_snapshot,
         NEW.product_category_id_snapshot, NEW.category_name_snapshot, NEW.category_name_en_snapshot
    FROM public.products p
    LEFT JOIN public.categories c ON c.id = p.category_id AND c.branch_id = p.branch_id
    WHERE p.id = NEW.product_id;
  ELSIF NEW.raw_material_id IS NOT NULL THEN
    SELECT name, code INTO NEW.raw_material_name_snapshot, NEW.raw_material_code_snapshot
    FROM public.raw_materials WHERE id = NEW.raw_material_id;
  ELSIF NEW.inventory_unit_id IS NOT NULL THEN
    SELECT name INTO NEW.inventory_unit_name_snapshot
    FROM public.inventory_units WHERE id = NEW.inventory_unit_id;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_waste_identity_snapshot ON public.waste_entries;
CREATE TRIGGER trg_waste_identity_snapshot BEFORE INSERT ON public.waste_entries
FOR EACH ROW EXECUTE FUNCTION public.capture_waste_identity_snapshot();

CREATE INDEX IF NOT EXISTS idx_sale_items_snapshot_search ON public.sale_items(product_name_snapshot);

-- Manual-transfer settlement also needs a durable replay contract. The
-- approval is consumed by the underlying RPC, so a lost response currently
-- prevents duplication but cannot return the committed invoice to the cashier.
CREATE TABLE IF NOT EXISTS private.pos_manual_sale_idempotency (
  branch_id uuid NOT NULL REFERENCES public.branches(id),
  operation_key text NOT NULL CHECK (char_length(operation_key) BETWEEN 16 AND 128),
  request_hash text NOT NULL,
  approval_request_id uuid NOT NULL,
  sale_id uuid NOT NULL UNIQUE REFERENCES public.sales(id),
  response jsonb NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, operation_key)
);
ALTER TABLE private.pos_manual_sale_idempotency ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.pos_manual_sale_idempotency FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.process_sale_manual_payment_idempotent(
  p_client_operation_key text,
  p_approval_request_id uuid,
  p_manual_reference text,
  p_invoice_number text,
  p_branch_id uuid,
  p_warehouse_id uuid,
  p_customer_id uuid,
  p_salesperson_id uuid,
  p_subtotal numeric,
  p_discount_amount numeric,
  p_discount_type text,
  p_tax_amount numeric,
  p_bonus_amount numeric,
  p_total numeric,
  p_payment_method text,
  p_status text,
  p_items jsonb,
  p_shift_id uuid DEFAULT NULL,
  p_order_type text DEFAULT 'takeaway',
  p_table_id uuid DEFAULT NULL,
  p_order_id uuid DEFAULT NULL,
  p_guest_count integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_key text := btrim(COALESCE(p_client_operation_key, ''));
  v_hash text;
  v_existing private.pos_manual_sale_idempotency%ROWTYPE;
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED'); END IF;
  IF char_length(v_key) < 16 OR char_length(v_key) > 128 OR v_key !~ '^[A-Za-z0-9:_-]+$' THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_CLIENT_OPERATION_KEY');
  END IF;
  IF NOT public.can_permission('pos.payment.take') THEN
    RETURN jsonb_build_object('success', false, 'error', 'PERMISSION_DENIED', 'permission', 'pos.payment.take');
  END IF;
  IF NOT public.user_may_access_branch(p_branch_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
  END IF;

  v_hash := md5(jsonb_build_object(
    'approval_request_id', p_approval_request_id,
    'manual_reference', p_manual_reference,
    'branch_id', p_branch_id, 'warehouse_id', p_warehouse_id,
    'customer_id', p_customer_id, 'salesperson_id', p_salesperson_id,
    'subtotal', p_subtotal, 'discount_amount', p_discount_amount,
    'discount_type', p_discount_type, 'tax_amount', p_tax_amount,
    'bonus_amount', p_bonus_amount, 'total', p_total,
    'payment_method', p_payment_method, 'status', p_status,
    'items', COALESCE(p_items, '[]'::jsonb), 'shift_id', p_shift_id,
    'order_type', p_order_type, 'table_id', p_table_id,
    'order_id', p_order_id, 'guest_count', p_guest_count
  )::text);

  PERFORM pg_advisory_xact_lock(hashtextextended('pos-manual-sale:' || p_branch_id::text || ':' || v_key, 0));
  SELECT * INTO v_existing FROM private.pos_manual_sale_idempotency
  WHERE branch_id = p_branch_id AND operation_key = v_key;
  IF FOUND THEN
    IF v_existing.request_hash <> v_hash OR v_existing.created_by <> v_uid THEN
      RETURN jsonb_build_object('success', false, 'error', 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');
    END IF;
    RETURN v_existing.response || jsonb_build_object('idempotent_replay', true);
  END IF;

  v_result := public.process_sale_manual_payment(
    p_approval_request_id := p_approval_request_id,
    p_manual_reference := p_manual_reference,
    p_invoice_number := p_invoice_number,
    p_branch_id := p_branch_id,
    p_warehouse_id := p_warehouse_id,
    p_customer_id := p_customer_id,
    p_salesperson_id := p_salesperson_id,
    p_subtotal := p_subtotal,
    p_discount_amount := p_discount_amount,
    p_discount_type := p_discount_type,
    p_tax_amount := p_tax_amount,
    p_bonus_amount := p_bonus_amount,
    p_total := p_total,
    p_payment_method := p_payment_method,
    p_status := p_status,
    p_items := p_items,
    p_shift_id := p_shift_id,
    p_order_type := p_order_type,
    p_table_id := p_table_id,
    p_order_id := p_order_id,
    p_guest_count := p_guest_count
  );
  IF COALESCE((v_result->>'success')::boolean, false) THEN
    INSERT INTO private.pos_manual_sale_idempotency(branch_id, operation_key, request_hash, approval_request_id, sale_id, response, created_by)
    VALUES (p_branch_id, v_key, v_hash, p_approval_request_id,
      NULLIF(v_result->>'sale_id', '')::uuid,
      v_result || jsonb_build_object('client_operation_key', v_key, 'idempotent_replay', false), v_uid);
    RETURN v_result || jsonb_build_object('client_operation_key', v_key, 'idempotent_replay', false);
  END IF;
  RETURN COALESCE(v_result, '{}'::jsonb) || jsonb_build_object('client_operation_key', v_key, 'idempotent_replay', false);
END;
$function$;

REVOKE ALL ON FUNCTION public.process_sale_manual_payment_idempotent(
  text, uuid, text, text, uuid, uuid, uuid, uuid, numeric, numeric, text, numeric, numeric,
  numeric, text, text, jsonb, uuid, text, uuid, uuid, integer
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_sale_manual_payment_idempotent(
  text, uuid, text, text, uuid, uuid, uuid, uuid, numeric, numeric, text, numeric, numeric,
  numeric, text, text, jsonb, uuid, text, uuid, uuid, integer
) TO authenticated, service_role;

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
  IF p_category_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.sales s JOIN public.sale_items i ON i.sale_id = s.id
    WHERE s.branch_id = ANY(p_branch_ids) AND s.created_at >= p_from AND s.created_at < p_to
      AND (p_warehouse_id IS NULL OR s.warehouse_id = p_warehouse_id)
      AND (p_cashier_id IS NULL OR s.cashier_id = p_cashier_id)
      AND (p_customer_id IS NULL OR s.customer_id = p_customer_id)
      AND (p_order_type IS NULL OR s.order_type::text = p_order_type)
      AND (p_payment_method IS NULL OR s.payment_method::text = p_payment_method)
      AND (p_status IS NULL OR s.status::text = p_status)
      AND i.product_id IS NOT NULL AND i.product_category_id_snapshot IS NULL
  ) THEN
    RAISE EXCEPTION 'FINANCIAL_REPORT_INCOMPLETE:sales_by_product:HISTORICAL_CATEGORY_NOT_RECORDED';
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
    SELECT i.id, i.sale_id, i.product_id, i.product_name_snapshot, i.product_category_id_snapshot,
      inv.branch_id, inv.net_cents,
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
    SELECT r.branch_id, r.product_id, r.product_name_snapshot AS name,
      sum(r.quantity) AS quantity,
      sum(r.whole_cents + CASE
        WHEN r.invoice_base > 0 AND remainder_rank <= r.net_cents - allocated_floor THEN 1 ELSE 0 END) AS net_cents
    FROM ranked r
    WHERE (p_product_id IS NULL OR r.product_id = p_product_id)
      AND (p_category_id IS NULL OR r.product_category_id_snapshot = p_category_id)
    GROUP BY r.branch_id, r.product_id, r.product_name_snapshot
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
