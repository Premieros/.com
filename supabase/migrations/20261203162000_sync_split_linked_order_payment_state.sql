-- Preserve the current Premier split settlement, tender and append-only journal
-- implementations. Synchronize only the linked order payment header after the
-- successful settlement, using the same settled-sale evidence as normal checkout.
-- No history repair, printing, KDS state changes or new public capability.
BEGIN;
SET LOCAL lock_timeout = '2s';
DO $migration$
DECLARE
  target constant regprocedure :=
    'public.process_sale_split(text,uuid,uuid,uuid,uuid,numeric,numeric,text,numeric,numeric,numeric,jsonb,text,jsonb,uuid,text,uuid,uuid,integer)'::regprocedure;
  definition text := replace(pg_get_functiondef(target),E'\r\n',E'\n');
  marker constant text := '-- PREMIER_SPLIT_LINKED_ORDER_PAYMENT_STATE';
  anchor constant text := $anchor$    RETURN v_core || jsonb_build_object(
      'split', true,$anchor$;
  sync constant text := $sync$    -- PREMIER_SPLIT_LINKED_ORDER_PAYMENT_STATE
    IF p_order_id IS NOT NULL THEN
      UPDATE public.orders AS o
      SET payment_status = CASE
            WHEN totals.total > 0 AND totals.paid >= totals.total THEN
              CASE WHEN o.status = 'completed'
                AND NOT EXISTS (
                  SELECT 1 FROM public.order_kitchen_inventory_events pending
                  WHERE pending.order_id=o.id AND pending.branch_id=o.branch_id
                    AND pending.settled_sale_id IS NULL
                    AND pending.sent_quantity>pending.voided_quantity+0.000001
                )
                AND NOT EXISTS (
                  SELECT 1 FROM public.order_items item
                  LEFT JOIN public.order_kitchen_sends sent ON sent.order_item_id=item.id
                    AND sent.order_id=o.id AND sent.branch_id=o.branch_id
                  WHERE item.order_id=o.id
                    AND item.quantity>COALESCE(sent.sent_quantity,0)+0.000001
                )
              THEN 'paid' ELSE 'partial' END
            WHEN totals.paid > 0 THEN 'partial'
            ELSE 'unpaid'
          END,
          payment_at = CASE WHEN totals.paid > 0 THEN now() ELSE o.payment_at END,
          updated_at = now()
      FROM (
        SELECT COALESCE(sum(s.paid_amount),0) AS paid, COALESCE(sum(s.total),0) AS total
        FROM (
          SELECT DISTINCT e.settled_sale_id
          FROM public.order_kitchen_inventory_events e
          WHERE e.order_id = p_order_id AND e.branch_id = p_branch_id
            AND e.settled_sale_id IS NOT NULL
        ) AS bill
        JOIN public.sales s ON s.id = bill.settled_sale_id AND s.branch_id = p_branch_id
      ) AS totals
      WHERE o.id = p_order_id AND o.branch_id = p_branch_id;
    END IF;

$sync$;
BEGIN
  IF strpos(definition,marker)>0 THEN RETURN; END IF;
  IF strpos(definition,'SPLIT_TENDER_RECLASS_JOURNAL_MISSING')=0
     OR strpos(definition,'_finalize_kitchen_sale_settlement')=0
     OR strpos(definition,'APPROVAL_CONSUMED')=0
     OR (length(definition)-length(replace(definition,anchor,'')))<>length(anchor) THEN
    RAISE EXCEPTION 'PREMIER_SPLIT_SETTLEMENT_CONTRACT_DRIFT';
  END IF;

  EXECUTE replace(definition,anchor,sync||anchor);
END;
$migration$;
COMMIT;
