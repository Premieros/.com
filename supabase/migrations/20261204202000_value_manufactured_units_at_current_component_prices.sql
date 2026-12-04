BEGIN;
SET LOCAL lock_timeout = '3s';

-- Current valuation only. Stored production, inventory and sales evidence is untouched.
CREATE OR REPLACE FUNCTION public.get_current_manufactured_unit_cost(p_unit_id uuid, p_branch_id uuid)
RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT CASE
    WHEN ((SELECT current_setting('role', true)) = 'service_role'
      OR ((SELECT auth.uid()) IS NOT NULL AND public.user_may_access_branch(p_branch_id)))
    AND EXISTS (
      SELECT 1 FROM public.inventory_units u
      WHERE u.id=p_unit_id AND u.branch_id=p_branch_id AND u.unit_type='manufactured'
    )
    THEN coalesce(private.catalog_product_component_cost(p_unit_id,p_branch_id,true),0)
  END;
$function$;

REVOKE ALL ON FUNCTION public.get_current_manufactured_unit_cost(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_current_manufactured_unit_cost(uuid,uuid) TO authenticated, service_role;

CREATE OR REPLACE VIEW public.v_stock_current_costs WITH (security_invoker=true) AS
SELECT 'raw'::text item_type,r.id item_id,r.branch_id,r.name item_name,
  coalesce(c.unit_cost,0::numeric) unit_cost,c.priced_at cost_effective_at,
  CASE WHEN c.price_event_id IS NULL THEN 'no_published_price_zero'::text ELSE 'published_raw_price'::text END cost_source
FROM public.raw_materials r
LEFT JOIN public.raw_material_current_costs c ON c.raw_material_id=r.id AND c.branch_id=r.branch_id
UNION ALL
SELECT 'product'::text,p.id,p.branch_id,p.name,coalesce(p.cost_price,0::numeric),NULL::timestamptz,'product_catalog_cost'::text
FROM public.products p
UNION ALL
SELECT 'manufactured'::text,u.id,u.branch_id,u.name,
  CASE WHEN u.unit_type='manufactured'
    THEN public.get_current_manufactured_unit_cost(u.id,u.branch_id)
    ELSE coalesce(u.cost_price,0::numeric)
  END,
  NULL::timestamptz,
  CASE WHEN u.unit_type='manufactured' THEN 'published_component_prices'::text ELSE 'inventory_unit_catalog_cost'::text END
FROM public.inventory_units u;
-- Keep the costing report on the same current-price source as inventory.
DO $migration$
DECLARE
  definition text := replace(pg_get_functiondef('public.get_costing_overview(uuid)'::regprocedure), E'\r\n', E'\n');
  old_costs constant text := $old$  events AS MATERIALIZED (
    SELECT e.*
    FROM public._raw_cost_events_for_costing(NULL, v_scope) e
    JOIN scoped_branches sb ON sb.branch_id = e.branch_id
  ),
  ranked AS MATERIALIZED (
    SELECT e.*,
      ROW_NUMBER() OVER (
        PARTITION BY e.raw_material_id, e.branch_id
        ORDER BY e.priced_at DESC NULLS LAST, e.source_rank, e.reference_number DESC NULLS LAST, e.event_id DESC
      ) AS rn
    FROM events e
  ),
  inventory_latest AS MATERIALIZED (
    SELECT DISTINCT ON (rmi.raw_material_id, rmi.branch_id)
      rmi.raw_material_id, rmi.branch_id, rmi.avg_cost::numeric AS unit_cost
    FROM public.raw_material_inventory rmi
    JOIN scoped_raw_materials srm ON srm.id = rmi.raw_material_id AND srm.branch_id = rmi.branch_id
    WHERE COALESCE(rmi.avg_cost, 0) > 0
    ORDER BY rmi.raw_material_id, rmi.branch_id, rmi.updated_at DESC NULLS LAST, rmi.id DESC
  ),
  batch_average AS MATERIALIZED (
    SELECT b.raw_material_id, b.branch_id,
      NULLIF(SUM(b.quantity * COALESCE(b.unit_cost, 0)) / NULLIF(SUM(b.quantity), 0), 0)::numeric AS unit_cost
    FROM public.raw_material_batches b
    JOIN scoped_raw_materials srm ON srm.id = b.raw_material_id AND srm.branch_id = b.branch_id
    WHERE b.quantity > 0
    GROUP BY b.raw_material_id, b.branch_id
  ),
  raw_costs AS MATERIALIZED (
    SELECT srm.id AS raw_material_id, srm.branch_id,
      COALESCE(r1.unit_cost, 0)::numeric AS unit_cost
    FROM scoped_raw_materials srm
    LEFT JOIN ranked r1 ON r1.raw_material_id = srm.id AND r1.branch_id = srm.branch_id AND r1.rn = 1
    LEFT JOIN inventory_latest inv ON inv.raw_material_id = srm.id AND inv.branch_id = srm.branch_id
    LEFT JOIN batch_average ba ON ba.raw_material_id = srm.id AND ba.branch_id = srm.branch_id
  ),
  product_wavg AS MATERIALIZED (
    SELECT b.product_id, b.branch_id,
      CASE WHEN SUM(b.quantity) > 0
        THEN round(SUM(b.quantity * b.unit_cost) / SUM(b.quantity), 2)
        ELSE 0
      END::numeric AS unit_cost
    FROM public.inventory_batches b
    JOIN scoped_branches sb ON sb.branch_id = b.branch_id
    WHERE b.quantity > 0
    GROUP BY b.product_id, b.branch_id
  ),
$old$;
  current_costs constant text := $new$  raw_costs AS MATERIALIZED (
    SELECT srm.id AS raw_material_id, srm.branch_id, coalesce(c.unit_cost,0)::numeric AS unit_cost
    FROM scoped_raw_materials srm
    LEFT JOIN public.raw_material_current_costs c
      ON c.raw_material_id=srm.id AND c.branch_id=srm.branch_id
  ),
  product_current_costs AS MATERIALIZED (
    SELECT sp.id AS product_id, sp.branch_id, coalesce(p.cost_price,0)::numeric AS unit_cost
    FROM scoped_products sp
    JOIN public.products p ON p.id=sp.id AND p.branch_id=sp.branch_id
  ),
$new$;
BEGIN
  IF strpos(definition, current_costs)>0 THEN RETURN; END IF;
  IF length(definition)-length(replace(definition,old_costs,''))<>length(old_costs)
     OR strpos(definition,'LEFT JOIN product_wavg pw ON pw.product_id = sp.id AND pw.branch_id = sp.branch_id')=0 THEN
    RAISE EXCEPTION 'CURRENT_COSTING_OVERVIEW_CONTRACT_DRIFT';
  END IF;
  definition := replace(definition,
    'AND (v_scope IS NULL OR p.branch_id = v_scope)',
    'AND (v_scope IS NULL OR p.branch_id = v_scope)
      AND (current_setting(''role'', true) = ''service_role'' OR public.user_may_access_branch(p.branch_id))');
  EXECUTE replace(replace(definition,old_costs,current_costs),
    'LEFT JOIN product_wavg pw ON pw.product_id = sp.id AND pw.branch_id = sp.branch_id',
    'LEFT JOIN product_current_costs pw ON pw.product_id = sp.id AND pw.branch_id = sp.branch_id');
END;
$migration$;
COMMIT;
