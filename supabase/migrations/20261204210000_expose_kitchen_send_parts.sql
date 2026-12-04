-- Expose recorded send quantities without changing order/station rows or state transitions.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $migration$
DECLARE
  definition text := replace(pg_get_functiondef('public.get_kitchen_queue(text,uuid)'::regprocedure), E'\r\n', E'\n');
  item_anchor constant text := '''sent_at'', ai.original_sent_at,';
  source_anchor constant text := E'FROM allowed_items ai\n  GROUP BY';
  parts constant text := $parts$FROM allowed_items ai
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('sent_at', sent.created_at, 'quantity', sent.pending)
             ORDER BY sent.created_at, sent.id) FILTER (WHERE sent.pending > 0) AS items
    FROM (
      SELECT e.id, e.created_at,
        sum(e.quantity) OVER () AS recorded_total,
        least(e.quantity, greatest(0,
          ai.quantity - coalesce(sum(e.quantity) OVER (
            ORDER BY e.created_at DESC, e.id DESC
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
          ), 0)
        )) AS pending
      FROM (
        SELECT k.id, k.created_at, k.sent_quantity - k.voided_quantity AS quantity
        FROM public.order_kitchen_inventory_events k
        WHERE k.branch_id = p_branch_id AND k.order_id = ai.oid AND k.order_item_id = ai.item_id
          AND k.sent_quantity > k.voided_quantity
      ) e
    ) sent
    JOIN public.order_kitchen_sends s ON s.order_item_id = ai.item_id
      AND s.order_id = ai.oid AND s.branch_id = p_branch_id
      AND s.sent_quantity = sent.recorded_total
  ) send_parts ON true
  GROUP BY$parts$;
BEGIN
  IF strpos(definition, '''send_parts'', send_parts.items') > 0 THEN RETURN; END IF;
  IF length(definition) - length(replace(definition, item_anchor, '')) <> length(item_anchor)
     OR length(definition) - length(replace(definition, source_anchor, '')) <> length(source_anchor)
     OR strpos(definition, 'user_may_access_branch(p_branch_id)') = 0
     OR strpos(definition, 'user_kitchen_station_assignments') = 0 THEN
    RAISE EXCEPTION 'PREMIER_KDS_SEND_PARTS_CONTRACT_DRIFT';
  END IF;
  EXECUTE replace(replace(definition, item_anchor,
    item_anchor || E'\n          ''send_parts'', send_parts.items,'), source_anchor, parts);
END;
$migration$;
COMMIT;
