-- Keep this ledger independent of deployment rollbacks: it is evidence of payments,
-- not a queue. Never expire operation UUIDs while a client may still hold one.
CREATE SCHEMA IF NOT EXISTS private;
CREATE TABLE private.accounting_payment_attempts (
  operation_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('ar', 'ap')),
  party_id uuid NOT NULL,
  input jsonb,
  result jsonb NOT NULL CHECK (result->>'status' IN ('posted', 'rejected', 'cancelled'))
);
ALTER TABLE private.accounting_payment_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_payment_attempts FROM PUBLIC, anon, authenticated;

-- Take the same transaction lock for submit and resolve. Resolve never moves
-- money: it returns the committed outcome or prevents a late submit for this UUID.
CREATE FUNCTION public.guard_accounting_payment(
  p_operation_id uuid, p_actor_id uuid, p_branch_id uuid, p_kind text, p_party_id uuid,
  p_action text, p_input jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_previous private.accounting_payment_attempts%ROWTYPE;
  v_payment jsonb;
  v_result jsonb;
BEGIN
  IF p_operation_id IS NULL OR p_party_id IS NULL OR p_branch_id IS NULL
     OR p_kind IS NULL OR p_kind NOT IN ('ar', 'ap')
     OR p_action IS NULL OR p_action NOT IN ('submit', 'resolve') THEN
    RETURN jsonb_build_object('status', 'unavailable', 'error', 'INVALID_REQUEST');
  END IF;
  IF auth.uid() IS NULL OR p_actor_id IS DISTINCT FROM auth.uid()
     OR public.user_may_access_branch(p_branch_id) IS NOT TRUE
     OR public.can_permission(CASE WHEN p_kind = 'ar' THEN 'sales.payment.receive'
                                   ELSE 'procurement.payment.create' END) IS NOT TRUE THEN
    RETURN jsonb_build_object('status', 'unavailable', 'error', 'NOT_ALLOWED');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_operation_id::text, 6172));
  SELECT * INTO v_previous FROM private.accounting_payment_attempts WHERE operation_id = p_operation_id;
  IF FOUND THEN
    IF (v_previous.actor_id, v_previous.branch_id, v_previous.kind, v_previous.party_id)
        IS DISTINCT FROM (p_actor_id, p_branch_id, p_kind, p_party_id) THEN
      RETURN jsonb_build_object('status', 'unavailable', 'error', 'NOT_ALLOWED');
    END IF;
    IF p_action = 'submit' AND v_previous.result->>'status' <> 'cancelled'
       AND v_previous.input IS DISTINCT FROM p_input THEN
      RETURN jsonb_build_object('status', 'unavailable', 'error', 'OPERATION_MISMATCH');
    END IF;
    RETURN v_previous.result;
  END IF;

  IF p_action = 'resolve' THEN
    v_result := jsonb_build_object('status', 'cancelled');
  ELSE
    BEGIN
      IF p_kind = 'ar' THEN
        v_payment := public.receive_payment(p_party_id, p_branch_id, (p_input->>'amount')::numeric,
          p_input->>'method', (p_input->>'invoice_id')::uuid, p_input->>'notes');
      ELSE
        v_payment := public.pay_supplier_from_treasury(p_party_id, p_branch_id, (p_input->>'amount')::numeric,
          (p_input->>'account_id')::uuid, (p_input->>'invoice_id')::uuid, p_input->>'notes');
      END IF;

      IF v_payment->>'success' IS DISTINCT FROM 'true' OR v_payment->>'payment_id' IS NULL
         OR NULLIF(v_payment->>'reference_number', '') IS NULL THEN
        -- Roll back all side effects for any rejection, even if an underlying
        -- function returned false after doing partial work.
        RAISE SQLSTATE 'PZ001';
      END IF;
      v_result := jsonb_build_object('status', 'posted', 'reference_number', v_payment->>'reference_number');
    EXCEPTION WHEN SQLSTATE 'PZ001' THEN
      v_result := jsonb_build_object('status', 'rejected',
        'error', COALESCE(v_payment->>'error', 'PAYMENT_NOT_CONFIRMED'));
    END;
  END IF;

  INSERT INTO private.accounting_payment_attempts (operation_id, actor_id, branch_id, kind, party_id, input, result)
  VALUES (p_operation_id, p_actor_id, p_branch_id, p_kind, p_party_id,
    CASE WHEN p_action = 'submit' THEN p_input ELSE NULL END, v_result);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_accounting_payment(uuid,uuid,uuid,text,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_accounting_payment(uuid,uuid,uuid,text,uuid,text,jsonb) TO authenticated;
