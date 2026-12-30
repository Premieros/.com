-- Shift report only: canonical signed movement quantities and recorded cost.
-- The existing gross/estimated RPC is unchanged for every other consumer.
-- Never derive cost from today's recipe, current price or historical estimate.
BEGIN;
CREATE FUNCTION public.get_shift_raw_net_consumption(
  p_branch_id uuid, p_from timestamptz, p_to timestamptz
)
RETURNS TABLE (
  raw_material_id uuid,
  raw_material_name text,
  raw_material_code text,
  unit_name text,
  consumed_quantity numeric,
  returned_quantity numeric,
  net_quantity numeric,
  recorded_issue_cost numeric,
  recorded_return_cost numeric,
  net_recorded_cost numeric,
  zero_cost_issued_quantity numeric,
  zero_cost_returned_quantity numeric,
  cost_unknown boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_branch_id IS NULL OR public.user_may_access_branch(p_branch_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'BRANCH_MISMATCH';
  END IF;
  IF (public.can_permission('reports.costing')
      OR public.can_permission('shifts.report.shift')
      OR public.can_permission('shifts.day_close')) IS NOT TRUE THEN
    RAISE EXCEPTION 'NOT_ALLOWED';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_to<p_from THEN
    RAISE EXCEPTION 'INVALID_RANGE';
  END IF;

  RETURN QUERY
  WITH movements AS MATERIALIZED (
    SELECT il.raw_material_id AS material_id, il.quantity, il.total_cost
    FROM public.inventory_ledger il
    WHERE il.branch_id=p_branch_id AND il.raw_material_id IS NOT NULL
      -- Preserve the original shift's exact inclusive timestamptz interval.
      -- No calendar truncation, cross-branch scan, or historical price lookup.
      AND il.created_at>=p_from AND il.created_at<=p_to
      AND (
        (il.entry_type='sale' AND il.reference_type='sale' AND il.quantity<0)
        OR (il.entry_type='kitchen_send' AND il.reference_type='kitchen_send' AND il.quantity<0)
        OR (il.entry_type='refund' AND il.reference_type IN ('sale','refund','sale_refund') AND il.quantity>0)
        OR (il.entry_type='kitchen_void' AND il.reference_type='kitchen_send' AND il.quantity>0)
      )
      AND private.financial_reference_visible(il.reference_type,il.reference_id,(md5(il.id::text))::uuid,il.branch_id,il.created_at)
    -- The canonical ledger row is the event; never join a second private
    -- movement table or allocate reversals to current product recipes.
  ), totals AS (
    SELECT m.material_id,
      sum(greatest(-m.quantity,0)) AS issued,
      sum(greatest(m.quantity,0)) AS returned,
      -sum(m.quantity) AS net,
      CASE WHEN count(*) FILTER(WHERE m.quantity<0 AND m.total_cost IS NULL)>0 THEN NULL
           ELSE coalesce(sum(abs(m.total_cost)) FILTER(WHERE m.quantity<0),0) END AS issue_cost,
      CASE WHEN count(*) FILTER(WHERE m.quantity>0 AND m.total_cost IS NULL)>0 THEN NULL
           ELSE coalesce(sum(abs(m.total_cost)) FILTER(WHERE m.quantity>0),0) END AS return_cost,
      coalesce(sum(-m.quantity) FILTER(WHERE m.quantity<0 AND m.total_cost=0),0) AS zero_issue,
      coalesce(sum(m.quantity) FILTER(WHERE m.quantity>0 AND m.total_cost=0),0) AS zero_return,
      bool_or(m.total_cost IS NULL) AS unknown_cost
    FROM movements m
    GROUP BY m.material_id
  )
  SELECT rm.id,rm.name::text,rm.code::text,coalesce(mu.symbol,mu.code,mu.name,'')::text,
    round(t.issued,6),round(t.returned,6),round(t.net,6),
    round(t.issue_cost,2),round(t.return_cost,2),round(t.issue_cost-t.return_cost,2),
    round(t.zero_issue,6),round(t.zero_return,6),t.unknown_cost
  FROM totals t
  JOIN public.raw_materials rm ON rm.id=t.material_id AND rm.branch_id=p_branch_id
  LEFT JOIN public.measurement_units mu ON mu.id=rm.unit_id
  ORDER BY rm.name,rm.id;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_shift_raw_net_consumption(uuid,timestamptz,timestamptz) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.get_shift_raw_net_consumption(uuid,timestamptz,timestamptz) TO authenticated;
COMMENT ON FUNCTION public.get_shift_raw_net_consumption(uuid,timestamptz,timestamptz) IS
 'Branch-authorized shift movement interval, net of posted sale refunds and kitchen voids. Cost is recorded ledger magnitudes with quantity direction, never estimated. Zero costs remain recorded zero; NULL costs remain unknown; negative net return-only periods are retained.';
NOTIFY pgrst,'reload schema';
COMMIT;
