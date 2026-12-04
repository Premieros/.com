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
COMMIT;
