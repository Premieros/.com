-- Read-only recorded raw sales consumption. Leave the legacy stock movement
-- report, with opening positions, transfers and independent waste, unchanged.
CREATE FUNCTION public.get_recorded_raw_consumption_report(
 p_branch_id uuid, p_from_date date, p_to_date date, p_page integer, p_page_size integer
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path TO 'public','pg_temp' AS $function$
DECLARE
 v_from date;
 v_to date;
 v_start timestamptz;
 v_end timestamptz;
 v_result jsonb;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
 IF (public.can_permission('reports.view') AND public.can_permission('reports.costing')) IS NOT TRUE THEN
  RAISE EXCEPTION 'PERMISSION_DENIED:reports.costing';
 END IF;
 IF p_branch_id IS NULL OR public.user_may_access_branch(p_branch_id) IS NOT TRUE THEN
  RAISE EXCEPTION 'BRANCH_ACCESS_DENIED';
 END IF;
 IF p_from_date IS NULL OR p_to_date IS NULL OR NOT isfinite(p_from_date) OR NOT isfinite(p_to_date)
  OR p_to_date<p_from_date OR p_to_date-p_from_date>366 OR p_page IS NULL OR p_page<0
  OR p_page_size IS NULL OR p_page_size NOT BETWEEN 1 AND 5000 THEN
  RAISE EXCEPTION 'INVALID_REPORT_OPTIONS';
 END IF;
 v_from:=public.history_clamp_from(p_from_date);
 v_to:=public.history_clamp_to(p_to_date);
 IF v_from IS NULL OR v_to IS NULL OR v_to<v_from THEN RAISE EXCEPTION 'INVALID_REPORT_OPTIONS'; END IF;
 v_start:=v_from::timestamp AT TIME ZONE 'Africa/Cairo';
 v_end:=(v_to+1)::timestamp AT TIME ZONE 'Africa/Cairo';
 -- The corrected unified writer puts the canonical raw quantity and signed
 -- total in inventory_ledger. The linked private v2 row is not a second move.
 WITH quantities AS MATERIALIZED (
  SELECT il.raw_material_id,
   sum(greatest(-il.quantity,0)) consumed_quantity,
   sum(greatest(il.quantity,0)) returned_quantity,
   -sum(il.quantity) net_quantity,
   sum(CASE WHEN il.quantity<0 THEN abs(il.total_cost) ELSE -abs(il.total_cost) END) consumption_value,
   count(*) FILTER (WHERE il.total_cost=0) zero_cost_movements
  FROM public.inventory_ledger il
  WHERE il.branch_id=p_branch_id AND il.raw_material_id IS NOT NULL
   AND il.created_at>=v_start AND il.created_at<v_end
   AND ((il.entry_type='sale' AND il.reference_type='sale' AND il.quantity<0)
     OR (il.entry_type='kitchen_send' AND il.reference_type='kitchen_send' AND il.quantity<0)
     OR (il.entry_type='refund' AND il.reference_type IN ('sale','refund','sale_refund') AND il.quantity>0)
     OR (il.entry_type='kitchen_void' AND il.reference_type='kitchen_send' AND il.quantity>0))
  GROUP BY il.raw_material_id
 ), rows AS MATERIALIZED (
  SELECT q.*,rm.name raw_material_name,rm.code raw_material_code,coalesce(u.name,'') unit_name
  FROM quantities q
  JOIN public.raw_materials rm ON rm.id=q.raw_material_id AND rm.branch_id=p_branch_id
  LEFT JOIN public.units u ON u.id=rm.unit_id
 ), page AS (
  SELECT * FROM rows ORDER BY raw_material_name,raw_material_id LIMIT p_page_size OFFSET p_page::bigint*p_page_size
 )
 SELECT jsonb_build_object(
  'pricing_basis','recorded_ledger','branch_id',p_branch_id,'from',v_from,'to',v_to,
  'history_unlimited',public.can_permission('history.unlimited'),
  'rows',coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY raw_material_name,raw_material_id) FROM page),'[]'::jsonb),
  'summary',(SELECT jsonb_build_object('count',count(*),'total',coalesce(sum(consumption_value),0),
   'zero_cost_movements',coalesce(sum(zero_cost_movements),0),
   'fingerprint',md5(coalesce(jsonb_agg(to_jsonb(rows) ORDER BY raw_material_id),'[]'::jsonb)::text)) FROM rows)
 ) INTO v_result;
 RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_recorded_raw_consumption_report(uuid,date,date,integer,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_recorded_raw_consumption_report(uuid,date,date,integer,integer) TO authenticated;
