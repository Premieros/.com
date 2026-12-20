-- A purchase attempt and its inventory/financial effects commit together.
-- The legacy purchase RPC remains available to existing clients.
CREATE TABLE private.purchase_save_attempts (
  operation_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  invoice_number text NOT NULL,
  input jsonb,
  result jsonb NOT NULL
);
ALTER TABLE private.purchase_save_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.purchase_save_attempts FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.guard_purchase_save(
  p_operation_id uuid, p_actor_id uuid, p_branch_id uuid, p_invoice_number text,
  p_action text, p_input jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_previous private.purchase_save_attempts%ROWTYPE;
  v_purchase jsonb;
  v_result jsonb;
BEGIN
  IF p_operation_id IS NULL OR p_branch_id IS NULL
      OR NULLIF(btrim(p_invoice_number), '') IS NULL OR length(p_invoice_number) > 128
      OR p_action IS NULL OR p_action NOT IN ('submit', 'resolve') THEN
    RETURN jsonb_build_object('status', 'unavailable', 'error', 'INVALID_REQUEST');
  END IF;
  IF auth.uid() IS NULL OR p_actor_id IS DISTINCT FROM auth.uid()
     OR public.can_permission('purchases.manage') IS NOT TRUE
     OR public.user_may_access_branch(p_branch_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('status', 'unavailable', 'error', 'NOT_ALLOWED');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_operation_id::text, 6173));
  SELECT * INTO v_previous FROM private.purchase_save_attempts WHERE operation_id = p_operation_id;
  IF FOUND THEN
    IF (v_previous.actor_id, v_previous.branch_id, v_previous.invoice_number)
       IS DISTINCT FROM (p_actor_id, p_branch_id, p_invoice_number) THEN
      RETURN jsonb_build_object('status', 'unavailable', 'error', 'NOT_ALLOWED');
    END IF;
    IF p_action = 'submit' AND v_previous.result->>'status' <> 'cancelled'
       AND v_previous.input IS DISTINCT FROM p_input THEN
      RETURN jsonb_build_object('status', 'unavailable', 'error', 'OPERATION_MISMATCH');
    END IF;
    RETURN v_previous.result;
  END IF;

  IF p_action = 'resolve' THEN
    -- Fences a delayed write without opening a new invoice or touching stock.
    v_result := jsonb_build_object('status', 'cancelled');
  ELSE
    BEGIN
      v_purchase := public.process_purchase(p_invoice_number, (p_input->>'supplier_id')::uuid,
        p_branch_id, (p_input->>'warehouse_id')::uuid, (p_input->>'subtotal')::numeric,
        (p_input->>'discount_amount')::numeric, (p_input->>'tax_amount')::numeric,
        (p_input->>'total')::numeric, (p_input->>'paid_amount')::numeric,
        p_input->>'payment_method', 'completed', p_input->>'notes', p_input->'items');
      IF v_purchase->>'success' IS DISTINCT FROM 'true' OR v_purchase->>'purchase_id' IS NULL THEN
        -- A business rejection rolls back any inner side effects before it is recorded.
        RAISE SQLSTATE 'PZ001';
      END IF;
      v_result := jsonb_build_object('status', 'posted', 'purchase_id', v_purchase->>'purchase_id',
                                    'invoice_number', p_invoice_number);
    EXCEPTION WHEN SQLSTATE 'PZ001' THEN
      v_result := jsonb_build_object('status', 'rejected',
        'error', COALESCE(v_purchase->>'error', 'PURCHASE_NOT_CONFIRMED'),
        'detail', v_purchase->>'detail');
    END;
  END IF;

  INSERT INTO private.purchase_save_attempts (operation_id, actor_id, branch_id, invoice_number, input, result)
  VALUES (p_operation_id, p_actor_id, p_branch_id, p_invoice_number,
    CASE WHEN p_action = 'submit' THEN p_input ELSE NULL END, v_result);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_purchase_save(uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_purchase_save(uuid,uuid,uuid,text,text,jsonb) TO authenticated;
