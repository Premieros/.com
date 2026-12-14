-- Keep the existing receiver/permissions/transaction. Only repair the exact
-- selected-invoice record projection: downstream code reads all four names.
DO $migration$
DECLARE
  source text := pg_get_functiondef('public.receive_payment(uuid,uuid,numeric,text,uuid,text)'::regprocedure);
  old_projection constant text := 'SELECT total, COALESCE(paid_amount, 0), COALESCE(refunded_amount, 0) INTO v_sale';
  new_projection constant text := 'SELECT id, total, COALESCE(paid_amount, 0) AS paid_amount, COALESCE(refunded_amount, 0) AS refunded_amount INTO v_sale';
BEGIN
  IF strpos(source, new_projection) > 0 THEN RETURN; END IF;
  IF length(source)-length(replace(source,old_projection,'')) <> length(old_projection) THEN
    RAISE EXCEPTION 'RECEIVE_PAYMENT_SELECTED_INVOICE_CONTRACT_CHANGED';
  END IF;
  EXECUTE replace(source,old_projection,new_projection);
END
$migration$;
