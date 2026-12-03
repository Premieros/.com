-- Follow-up to the split payment-header migration. Mirror Premier's native
-- normal checkout: the sale core must not close a linked order before the
-- authoritative sent-event queue is finalized. Never reopen a closed order.
BEGIN;
SET LOCAL lock_timeout = '2s';
DO $migration$
DECLARE
  target constant regprocedure :=
    'public.process_sale_split(text,uuid,uuid,uuid,uuid,numeric,numeric,text,numeric,numeric,numeric,jsonb,text,jsonb,uuid,text,uuid,uuid,integer)'::regprocedure;
  definition text := replace(pg_get_functiondef(target),E'\r\n',E'\n');
  marker constant text := '-- PREMIER_SPLIT_DEFER_LINKED_ORDER_COMPLETION';
  core_arg constant text := $arg$      p_shift_id,
      p_order_type,
      p_table_id,
      p_order_id,
      p_guest_count
    );$arg$;
  core_arg_replacement constant text := $arg$      p_shift_id,
      p_order_type,
      p_table_id,
      NULL,
      p_guest_count
    );$arg$;
  anchor constant text := '    -- PREMIER_SPLIT_LINKED_ORDER_PAYMENT_STATE';
  completion constant text := $completion$    -- PREMIER_SPLIT_DEFER_LINKED_ORDER_COMPLETION
    IF p_order_id IS NOT NULL THEN
        -- The existing split wrapper has already locked the order in this
        -- branch, finalized these exact kitchen events, and posted the tender.
        -- The native order-status trigger reconciles table occupancy.
        UPDATE public.orders AS o
        SET status='completed', completed_at=now(), updated_at=now()
        WHERE o.id=p_order_id AND o.branch_id=p_branch_id
          AND o.status IN ('open','held')
          AND NOT EXISTS (
            SELECT 1 FROM public.order_kitchen_inventory_events e
            WHERE e.order_id=o.id AND e.branch_id=o.branch_id
              AND e.settled_sale_id IS NULL AND e.sent_quantity>e.voided_quantity+0.000001
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.order_items i
            LEFT JOIN public.order_kitchen_sends s ON s.order_item_id=i.id
              AND s.order_id=o.id AND s.branch_id=o.branch_id
            WHERE i.order_id=o.id AND i.quantity>COALESCE(s.sent_quantity,0)+0.000001
          );
    END IF;

$completion$;
BEGIN
  IF strpos(definition,marker)>0 THEN RETURN; END IF;
  IF strpos(definition,'SPLIT_TENDER_RECLASS_JOURNAL_MISSING')=0
     OR strpos(definition,'_finalize_kitchen_sale_settlement')=0
     OR strpos(definition,'PERFORM 1 FROM public.orders WHERE id=p_order_id AND branch_id=p_branch_id FOR UPDATE;')=0
     OR (length(definition)-length(replace(definition,core_arg,'')))<>length(core_arg)
     OR (length(definition)-length(replace(definition,anchor,'')))<>length(anchor) THEN
    RAISE EXCEPTION 'PREMIER_SPLIT_LINKED_COMPLETION_CONTRACT_DRIFT';
  END IF;
  EXECUTE replace(replace(definition,core_arg,core_arg_replacement),anchor,completion||anchor);
END;
$migration$;
COMMIT;
