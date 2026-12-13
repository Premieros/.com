-- Existing branches keep the legacy numbering. Only an actual branch INSERT
-- enrolls the branch; there is no backfill, cutover by timestamp, or reset.
CREATE TABLE private.branch_sale_invoice_counters (
  branch_id uuid PRIMARY KEY REFERENCES public.branches(id) ON DELETE CASCADE,
  last_number bigint NOT NULL DEFAULT 100 CHECK (last_number >= 100)
);
ALTER TABLE private.branch_sale_invoice_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.branch_sale_invoice_counters FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE private.branch_sale_offline_aliases (
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  offline_invoice text NOT NULL CHECK (offline_invoice LIKE 'INV-OFF-%'),
  sale_id uuid NOT NULL UNIQUE REFERENCES public.sales(id) ON DELETE CASCADE,
  PRIMARY KEY (branch_id, offline_invoice)
);
ALTER TABLE private.branch_sale_offline_aliases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.branch_sale_offline_aliases FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.enroll_branch_sale_invoice_counter()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
BEGIN
  INSERT INTO private.branch_sale_invoice_counters (branch_id) VALUES (NEW.id);
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION private.enroll_branch_sale_invoice_counter() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER enroll_branch_sale_invoice_counter
AFTER INSERT ON public.branches
FOR EACH ROW EXECUTE FUNCTION private.enroll_branch_sale_invoice_counter();

DO $patch$
DECLARE
  def text;
  marker text;
  core regprocedure := 'public._process_sale_core(text,uuid,uuid,uuid,uuid,numeric,numeric,text,numeric,numeric,numeric,numeric,text,text,jsonb,uuid,text,uuid,uuid,integer)'::regprocedure;
  split regprocedure := 'public.process_sale_split(text,uuid,uuid,uuid,uuid,numeric,numeric,text,numeric,numeric,numeric,jsonb,text,jsonb,uuid,text,uuid,uuid,integer)'::regprocedure;
  reconcile regprocedure := 'public.reconcile_offline_sale(text,uuid,numeric,text)'::regprocedure;
BEGIN
  -- Allocate in the sale write subtransaction, not in the preview or a
  -- standalone RPC. Rollback of a failed payment also rolls back the counter.
  def := pg_get_functiondef(core);
  marker := E'  v_order_table uuid;\n';
  IF strpos(def, marker)=0 THEN RAISE EXCEPTION 'Unexpected sale declarations'; END IF;
  def := replace(def, marker, marker || E'  v_branch_serial bigint;\n  v_input_invoice text;\n');
  marker := '    INSERT INTO sales (invoice_number, branch_id, warehouse_id, customer_id, cashier_id, salesperson_id,';
  IF strpos(def, marker)=0 OR strpos(def, 'EXCEPTION WHEN OTHERS')=0 THEN
    RAISE EXCEPTION 'Unexpected sale write contract';
  END IF;
  def := replace(def, marker, $new$    UPDATE private.branch_sale_invoice_counters
       SET last_number=last_number+1
     WHERE branch_id=p_branch_id
    RETURNING last_number INTO v_branch_serial;
    IF FOUND THEN
      v_input_invoice := p_invoice_number;
      p_invoice_number := '#' || v_branch_serial::text;
      -- Preserve the proven discount approval, bound to this transaction,
      -- actor, branch and original input; never create or broaden approval.
      UPDATE private.discount_settlement_context
         SET invoice_number=p_invoice_number
       WHERE transaction_id=txid_current() AND actor_id=auth.uid()
         AND branch_id=p_branch_id AND invoice_number=v_input_invoice;
    END IF;
$new$ || marker);
  marker := '    RETURNING id INTO v_sale_id;';
  IF strpos(def, marker)=0 THEN RAISE EXCEPTION 'Unexpected sale ID contract'; END IF;
  def := replace(def, marker, marker || $new$
    IF v_branch_serial IS NOT NULL AND v_input_invoice LIKE 'INV-OFF-%' THEN
      INSERT INTO private.branch_sale_offline_aliases (branch_id, offline_invoice, sale_id)
      VALUES (p_branch_id, v_input_invoice, v_sale_id);
    END IF;
$new$);
  EXECUTE def;

  def := pg_get_functiondef(split);
  marker := '    v_sale_id := (v_core->>''sale_id'')::uuid;';
  IF strpos(def, marker)=0 THEN RAISE EXCEPTION 'Unexpected split sale result contract'; END IF;
  EXECUTE replace(def, marker, marker ||
    E'\n    p_invoice_number := COALESCE(NULLIF(v_core->>''invoice_number'',''''),p_invoice_number);');

  def := pg_get_functiondef(reconcile);
  marker := '    AND s.invoice_number = p_invoice_number';
  IF strpos(def, marker)=0 THEN RAISE EXCEPTION 'Unexpected offline reconciliation contract'; END IF;
  EXECUTE replace(def, marker, $new$    AND (s.invoice_number = p_invoice_number OR s.id = (
      SELECT a.sale_id FROM private.branch_sale_offline_aliases a
      WHERE a.branch_id=p_branch_id AND a.offline_invoice=p_invoice_number
    ))$new$);
END;
$patch$;
