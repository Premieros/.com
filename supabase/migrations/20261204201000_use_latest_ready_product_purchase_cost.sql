-- Store the most recently posted purchase unit cost on ready product records.
-- Receipt quantities, batch costs, historical COGS and journal entries are unchanged.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $migration$
DECLARE
  target record;
  definition text;
  old_block text;
  new_block text;
BEGIN
  FOR target IN
    SELECT * FROM (VALUES
      ('public.process_purchase(text,uuid,uuid,uuid,numeric,numeric,numeric,numeric,numeric,text,text,text,jsonb)'::regprocedure,
        'v_product_id', 'v_unit_cost', 'p_branch_id'),
      ('public.receive_purchase_order(uuid,jsonb)'::regprocedure,
        'v_pitem.product_id', 'v_pitem.unit_cost', 'v_purchase.branch_id')
    ) AS entries(fn, product_expr, unit_cost_expr, branch_expr)
  LOOP
    definition := replace(pg_get_functiondef(target.fn), E'\r\n', E'\n');
    old_block := format($old$SELECT COALESCE(SUM(b.quantity), 0), COALESCE(SUM(b.quantity * b.unit_cost), 0)
        INTO v_stock, v_stock_val
        FROM public.inventory_batches b WHERE b.product_id = %1$s;
        v_new_cost := CASE WHEN v_stock > 0 THEN round(v_stock_val / v_stock, 2) ELSE %2$s END;
        UPDATE public.products SET cost_price = v_new_cost, updated_at = now() WHERE id = %1$s;$old$,
      target.product_expr, target.unit_cost_expr);
    new_block := format($new$UPDATE public.products SET cost_price = round(%2$s, 2), updated_at = now()
        WHERE id = %1$s AND branch_id = %3$s;$new$,
      target.product_expr, target.unit_cost_expr, target.branch_expr);

    IF strpos(definition, new_block)>0 THEN CONTINUE; END IF;
    IF length(definition)-length(replace(definition, old_block, ''))<>length(old_block) THEN
      RAISE EXCEPTION 'LATEST_PRODUCT_PURCHASE_COST_CONTRACT_DRIFT: %', target.fn;
    END IF;
    definition := replace(definition, old_block, new_block);
    definition := regexp_replace(definition, '(?m)^ *v_(stock|stock_val|new_cost) numeric[^;]*;\n', '', 'g');
    definition := regexp_replace(definition, '(?m)^ *-- Weighted-average cost on the product master\n', '');
    EXECUTE definition;
  END LOOP;
END;
$migration$;
COMMIT;
