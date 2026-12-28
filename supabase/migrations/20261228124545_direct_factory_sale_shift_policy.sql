-- Direct online manufacturing sales honor the explicitly configured absence of
-- shifts. Keep branch scope, authorization, accounting, linked-order guards,
-- supplied-shift validation and all other behavior unchanged.
BEGIN;
DO $factory_shift_policy$
DECLARE
  target regprocedure := 'public._process_sale_core(text,uuid,uuid,uuid,uuid,numeric,numeric,text,numeric,numeric,numeric,numeric,text,text,jsonb,uuid,text,uuid,uuid,integer)'::regprocedure;
  original text := pg_get_functiondef(target);
  guard text := 'IF public.can_permission(''pos.payment.take'') AND NOT public.can_permission(''shifts.manage'') AND NOT public.is_pos_admin() THEN';
  replacement text := $guard$IF public.can_permission('pos.payment.take') AND NOT public.can_permission('shifts.manage') AND NOT public.is_pos_admin()
      AND NOT (
        p_shift_id IS NULL AND p_order_id IS NULL AND p_table_id IS NULL AND COALESCE(p_order_type = 'takeaway', false)
        AND EXISTS (
          SELECT 1 FROM public.branches factory_branch
          JOIN public.organizations factory_org ON factory_org.id = factory_branch.organization_id
          WHERE factory_branch.id = p_branch_id AND factory_branch.is_active AND factory_org.is_active
            AND factory_org.business_type IN ('food_manufacturing', 'carton_manufacturing')
            AND CASE WHEN jsonb_typeof(factory_org.business_profile -> 'capabilities') = 'array' THEN
              (factory_org.business_profile -> 'capabilities') ? 'wholesale_sales'
              AND NOT ((factory_org.business_profile -> 'capabilities') ? 'shifts')
              AND NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(factory_org.business_profile -> 'capabilities') AS capability(value)
                WHERE jsonb_typeof(capability.value) <> 'string'
              )
            ELSE FALSE END
        )
      ) THEN$guard$;
BEGIN
  IF length(original) - length(replace(original, guard, '')) <> length(guard) THEN
    RAISE EXCEPTION 'Factory shift policy: expected one exact existing register guard; refusing unexpected definition';
  END IF;
  EXECUTE replace(original, guard, replacement);
END
$factory_shift_policy$;
COMMIT;
