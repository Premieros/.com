-- Cover the invoice lookup in get_supplier_statement and the purchase foreign key.
SET LOCAL lock_timeout = '2s';
CREATE INDEX IF NOT EXISTS idx_supplier_payments_purchase_id
  ON public.supplier_payments (purchase_id);
