-- Restore precisely scoped SELECT lanes for authorized secondary branches.
-- The normal permissions, tenant/branch grant resolver, and restrictive
-- history policies still apply. No existing policy, grant, or transaction changes.
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';

DO $guard$
BEGIN
  IF (SELECT count(*) FROM pg_policies
      WHERE schemaname='public' AND cmd='SELECT' AND permissive='RESTRICTIVE'
        AND roles='{authenticated}'::name[]
        AND (tablename,policyname) IN (
          ('expenses','financial_visibility_expenses'),
          ('expenses','premier_expenses_financial_select_gate'),
          ('sales','financial_visibility_sales'),
          ('sales','premier_sales_financial_select_gate'),
          ('sale_items','financial_visibility_sale_items'),
          ('sale_items','premier_sale_items_financial_select_gate')
        ))<>6
  THEN RAISE EXCEPTION 'PREMIER_SECONDARY_REPORT_VISIBILITY_BASELINE_DRIFT';
  END IF;
END;
$guard$;

-- Same expense permission as primary-branch reads. Existing restrictive
-- temporal sampling still decides which older rows the caller may see.
CREATE POLICY premier_expenses_authorized_secondary_select
ON public.expenses AS PERMISSIVE FOR SELECT TO authenticated
USING (
  branch_id<>(SELECT public.get_branch_id())
  AND (SELECT public.can_permission('expenses.view'))
  AND public.user_may_access_branch(branch_id)
  AND (public.resolve_feature_access(NULL,branch_id,'expenses',NULL)->>'allowed')='true'
);

-- A report reader's history/costing permissions apply to the sale's own
-- branch, not the active UI branch. Parent sale RLS also remains in effect.
CREATE POLICY premier_sale_items_secondary_costing_select
ON public.sale_items AS PERMISSIVE FOR SELECT TO authenticated
USING (
  (SELECT public.can_permission('reports.view'))
  AND (SELECT public.can_permission('reports.costing'))
  AND (SELECT public.can_permission('sales.view'))
  AND (SELECT public.can_permission('history.unlimited'))
  AND EXISTS (
    SELECT 1 FROM public.sales s
    WHERE s.id=sale_items.sale_id
      AND s.branch_id<>(SELECT public.get_branch_id())
      AND public.user_may_access_branch(s.branch_id)
      AND (public.resolve_feature_access(NULL,s.branch_id,'costing',NULL)->>'allowed')='true'
  )
);

-- The unit and product-unit link already have canonical multibranch reads.
-- These two recipe edges must land in the same authorized branch at both ends.
CREATE POLICY premier_unit_raw_recipe_secondary_costing_select
ON public.inventory_unit_recipes AS PERMISSIVE FOR SELECT TO authenticated
USING (
  (SELECT public.can_permission('reports.view'))
  AND (SELECT public.can_permission('reports.costing'))
  AND (SELECT public.can_permission('sales.view'))
  AND (SELECT public.can_permission('history.unlimited'))
  AND EXISTS (
    SELECT 1
    FROM public.inventory_units parent
    JOIN public.raw_materials ingredient
      ON ingredient.id=inventory_unit_recipes.raw_material_id AND ingredient.branch_id=parent.branch_id
    WHERE parent.id=inventory_unit_recipes.unit_id
      AND parent.branch_id<>(SELECT public.get_branch_id())
      AND public.user_may_access_branch(parent.branch_id)
      AND (public.resolve_feature_access(NULL,parent.branch_id,'costing',NULL)->>'allowed')='true'
  )
);

CREATE POLICY premier_unit_nested_recipe_secondary_costing_select
ON public.inventory_unit_recipe_units AS PERMISSIVE FOR SELECT TO authenticated
USING (
  (SELECT public.can_permission('reports.view'))
  AND (SELECT public.can_permission('reports.costing'))
  AND (SELECT public.can_permission('sales.view'))
  AND (SELECT public.can_permission('history.unlimited'))
  AND EXISTS (
    SELECT 1
    FROM public.inventory_units parent
    JOIN public.inventory_units child
      ON child.id=inventory_unit_recipe_units.component_unit_id AND child.branch_id=parent.branch_id
    WHERE parent.id=inventory_unit_recipe_units.unit_id
      AND parent.branch_id<>(SELECT public.get_branch_id())
      AND public.user_may_access_branch(parent.branch_id)
      AND (public.resolve_feature_access(NULL,parent.branch_id,'costing',NULL)->>'allowed')='true'
  )
);
