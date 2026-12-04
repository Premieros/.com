-- Use the same branch-scoped, published price order for current and as-of readers.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '45s';

CREATE OR REPLACE FUNCTION private.raw_published_unit_cost_at_v2(p_raw_material_id uuid, p_branch_id uuid, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
 SELECT CASE
 WHEN rm.id IS NULL THEN jsonb_build_object('success',false,'error','MATERIAL_BRANCH_MISMATCH')
 ELSE jsonb_build_object(
 'success',true,
 'unit_cost',coalesce(pe.unit_cost,0),
 'source',CASE WHEN pe.id IS NULL THEN 'no_published_price' ELSE 'published_price' END,
 'price_event_id',pe.id,
 'priced_at',pe.priced_at)
 END
 FROM (SELECT 1) seed
 LEFT JOIN public.raw_materials rm ON rm.id=p_raw_material_id AND rm.branch_id=p_branch_id
 LEFT JOIN LATERAL (
  SELECT e.id,e.unit_cost,e.priced_at
  FROM public.raw_material_price_events e
  WHERE e.raw_material_id=rm.id AND e.branch_id=rm.branch_id
   AND e.priced_at<=p_at
  ORDER BY e.priced_at DESC,e.id DESC LIMIT 1
 ) pe ON true;
$function$;

CREATE OR REPLACE FUNCTION public._refresh_one_raw_current_cost(p_raw_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_branch uuid; v_cost numeric; v_id uuid; v_at timestamptz;
BEGIN
 SELECT branch_id INTO v_branch FROM public.raw_materials WHERE id=p_raw_id;
 IF v_branch IS NULL THEN
   DELETE FROM public.raw_material_current_costs WHERE raw_material_id=p_raw_id;
   RETURN;
 END IF;
 SELECT e.id, e.unit_cost, e.priced_at INTO v_id, v_cost, v_at
 FROM public.raw_material_price_events e
 WHERE e.raw_material_id=p_raw_id AND e.branch_id=v_branch AND e.priced_at<=clock_timestamp()
 ORDER BY e.priced_at DESC,e.id DESC LIMIT 1;
 INSERT INTO public.raw_material_current_costs(raw_material_id,branch_id,unit_cost,price_event_id,priced_at,updated_at)
 VALUES (p_raw_id,v_branch,coalesce(v_cost,0),v_id,v_at,now())
 ON CONFLICT(raw_material_id) DO UPDATE SET branch_id=excluded.branch_id,
 unit_cost=excluded.unit_cost,price_event_id=excluded.price_event_id,priced_at=excluded.priced_at,updated_at=now();
END $$;
-- Publish in the stock unit, even if the invoice uses a different unit.
CREATE OR REPLACE FUNCTION public._publish_completed_purchase_raw_price()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_purchase record; v_normalized jsonb;
BEGIN
 IF NEW.raw_material_id IS NULL OR NEW.unit_cost IS NULL OR NEW.unit_cost < 0 THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.raw_material_id IS NOT DISTINCT FROM OLD.raw_material_id
  AND NEW.unit_cost IS NOT DISTINCT FROM OLD.unit_cost THEN RETURN NEW; END IF;
 SELECT id,branch_id,invoice_number,status INTO v_purchase FROM public.purchases WHERE id=NEW.purchase_id;
 IF v_purchase.status IS DISTINCT FROM 'completed' THEN RETURN NEW; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.raw_materials r WHERE r.id=NEW.raw_material_id AND r.branch_id=v_purchase.branch_id) THEN
   RAISE EXCEPTION 'RAW_PURCHASE_BRANCH_MISMATCH';
 END IF;
 v_normalized := public._normalize_raw_purchase_uom(NEW.raw_material_id,NEW.quantity,NEW.unit_cost,NEW.unit_name);
 IF (v_normalized->>'success')::boolean IS NOT TRUE THEN RETURN NEW; END IF;
 INSERT INTO public.raw_material_price_events(raw_material_id,branch_id,unit_cost,source,reference_number,detail,priced_at,created_by)
 VALUES (NEW.raw_material_id,v_purchase.branch_id,(v_normalized->>'stock_unit_cost')::numeric,'purchase',
  coalesce(v_purchase.invoice_number,v_purchase.id::text),
  'purchase_item:'||NEW.id::text,clock_timestamp(),NULL);
 RETURN NEW;
END $$;

-- Receipt workflows may create lines while the purchase is still pending.
CREATE OR REPLACE FUNCTION public._publish_raw_prices_on_purchase_completion()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  INSERT INTO public.raw_material_price_events(
    raw_material_id, branch_id, unit_cost, source, reference_number, detail, priced_at, created_by
  )
  SELECT i.raw_material_id, NEW.branch_id, (normalized.price->>'stock_unit_cost')::numeric, 'purchase',
    coalesce(NEW.invoice_number, NEW.id::text), 'purchase_item:' || i.id::text, clock_timestamp(), auth.uid()
  FROM public.purchase_items i
  JOIN public.raw_materials r ON r.id=i.raw_material_id AND r.branch_id=NEW.branch_id
  CROSS JOIN LATERAL (
    SELECT public._normalize_raw_purchase_uom(i.raw_material_id,i.received_quantity,i.unit_cost,i.unit_name) AS price
  ) normalized
  WHERE i.purchase_id=NEW.id AND i.received_quantity>0 AND i.unit_cost>=0
    AND (normalized.price->>'success')::boolean IS TRUE
    AND NOT EXISTS (
      SELECT 1 FROM public.raw_material_price_events e
      WHERE e.raw_material_id=i.raw_material_id AND e.branch_id=NEW.branch_id
        AND e.source='purchase' AND e.detail='purchase_item:' || i.id::text
    )
  ORDER BY i.raw_material_id, i.created_at, i.id;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._publish_raw_prices_on_purchase_completion() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_publish_raw_prices_on_purchase_completion ON public.purchases;
CREATE TRIGGER trg_publish_raw_prices_on_purchase_completion
AFTER UPDATE OF status ON public.purchases
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status='completed')
EXECUTE FUNCTION public._publish_raw_prices_on_purchase_completion();

-- Reconcile only the derived cache. Historical movements and posted journals stay recorded.
WITH latest AS (
  SELECT r.id, r.branch_id, e.id AS event_id, e.priced_at, coalesce(e.unit_cost,0) AS unit_cost
  FROM public.raw_materials r
  LEFT JOIN LATERAL (
    SELECT p.id,p.priced_at,p.unit_cost
    FROM public.raw_material_price_events p
    WHERE p.raw_material_id=r.id AND p.branch_id=r.branch_id AND p.priced_at<=statement_timestamp()
    ORDER BY p.priced_at DESC,p.id DESC LIMIT 1
  ) e ON true
)
INSERT INTO public.raw_material_current_costs(raw_material_id,branch_id,unit_cost,price_event_id,priced_at)
SELECT id,branch_id,unit_cost,event_id,priced_at FROM latest
ON CONFLICT (raw_material_id) DO UPDATE SET
  branch_id=excluded.branch_id, unit_cost=excluded.unit_cost, price_event_id=excluded.price_event_id,
  priced_at=excluded.priced_at, updated_at=statement_timestamp()
WHERE raw_material_current_costs.branch_id IS DISTINCT FROM excluded.branch_id
   OR raw_material_current_costs.price_event_id IS DISTINCT FROM excluded.price_event_id
   OR raw_material_current_costs.unit_cost IS DISTINCT FROM excluded.unit_cost;
COMMIT;
