-- Report posted movements only. Leave writers, permissions and raw totals unchanged.
CREATE FUNCTION public.get_recorded_consumption_breakdown(
 p_branch_id uuid, p_from_date date, p_to_date date, p_group_by text,
 p_page integer, p_page_size integer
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
  OR p_to_date<p_from_date OR p_to_date-p_from_date>366 OR p_group_by IS NULL
  OR p_group_by NOT IN ('product','unit') OR p_page IS NULL OR p_page<0
  OR p_page_size IS NULL OR p_page_size NOT BETWEEN 1 AND 5000 THEN
  RAISE EXCEPTION 'INVALID_REPORT_OPTIONS';
 END IF;
 v_from:=public.history_clamp_from(p_from_date);
 v_to:=public.history_clamp_to(p_to_date);
 IF v_from IS NULL OR v_to IS NULL OR v_to<v_from THEN RAISE EXCEPTION 'INVALID_REPORT_OPTIONS'; END IF;
 v_start:=v_from::timestamp AT TIME ZONE 'Africa/Cairo';
 v_end:=(v_to+1)::timestamp AT TIME ZONE 'Africa/Cairo';

 WITH moves AS MATERIALIZED (
  SELECT il.raw_material_id AS item_id, il.quantity, abs(il.total_cost) AS cost,
    CASE WHEN il.reference_type='kitchen_send' THEN il.reference_id END AS event_id
  FROM public.inventory_ledger il
  WHERE p_group_by='product' AND il.branch_id=p_branch_id AND il.raw_material_id IS NOT NULL
    AND il.created_at>=v_start AND il.created_at<v_end
    AND ((il.entry_type='sale' AND il.reference_type='sale' AND il.quantity<0)
      OR (il.entry_type='kitchen_send' AND il.reference_type='kitchen_send' AND il.quantity<0)
      OR (il.entry_type='refund' AND il.reference_type IN ('sale','refund','sale_refund') AND il.quantity>0)
      OR (il.entry_type='kitchen_void' AND il.reference_type='kitchen_send' AND il.quantity>0))
  UNION ALL
  SELECT iue.unit_id, iue.quantity, abs(iue.quantity*iue.unit_cost), NULL::uuid
  FROM public.inventory_unit_entries iue
  WHERE p_group_by='unit' AND iue.branch_id=p_branch_id
    AND iue.created_at>=v_start AND iue.created_at<v_end
    AND ((iue.entry_type='sale' AND iue.reference_type='sale' AND iue.quantity<0)
      OR (iue.entry_type='kitchen_send' AND iue.reference_type='kitchen_send' AND iue.quantity<0)
      OR (iue.entry_type='refund' AND iue.reference_type IN ('sale','refund','sale_refund') AND iue.quantity>0)
      OR (iue.entry_type='kitchen_void' AND iue.reference_type='kitchen_send' AND iue.quantity>0))
 ), quantities AS MATERIALIZED (
  -- A sale-level reference is not a recorded sale line. A live recipe,
  -- single-item invoice or remaining visible line never establishes attribution.
  SELECT m.item_id,p.id AS product_id,p.name AS product_name,
    sum(greatest(-m.quantity,0)) AS consumed_quantity,
    sum(greatest(m.quantity,0)) AS returned_quantity,
    -sum(m.quantity) AS net_quantity,
    sum(CASE WHEN m.quantity<0 THEN m.cost ELSE -m.cost END) AS consumption_value,
    count(*) FILTER (WHERE m.cost=0) AS zero_cost_movements
  FROM moves m
  LEFT JOIN public.order_kitchen_inventory_events e ON e.id=m.event_id AND e.branch_id=p_branch_id
  LEFT JOIN public.order_items oi ON oi.id=e.order_item_id AND oi.order_id=e.order_id
  LEFT JOIN public.products p ON p.id=oi.product_id AND (p.branch_id=p_branch_id OR p.branch_id IS NULL)
  GROUP BY m.item_id,p.id,p.name
 ), rows AS MATERIALIZED (
  SELECT q.*,rm.name AS item_name,coalesce(rm.code,'') AS item_code,coalesce(u.name,'') AS unit_name
  FROM quantities q
  JOIN public.raw_materials rm ON p_group_by='product' AND rm.id=q.item_id AND rm.branch_id=p_branch_id
  LEFT JOIN public.units u ON u.id=rm.unit_id
  UNION ALL
  SELECT q.*,iu.name,iu.code,''::text
  FROM quantities q
  JOIN public.inventory_units iu ON p_group_by='unit' AND iu.id=q.item_id
    AND (iu.branch_id=p_branch_id OR iu.branch_id IS NULL) AND iu.unit_type='manufactured'
 ), page AS (
  SELECT * FROM rows ORDER BY product_name NULLS FIRST,item_name,product_id NULLS FIRST,item_id
  LIMIT p_page_size OFFSET p_page::bigint*p_page_size
 )
 SELECT jsonb_build_object(
  'pricing_basis','recorded_ledger','branch_id',p_branch_id,'group_by',p_group_by,'from',v_from,'to',v_to,
  'history_unlimited',public.can_permission('history.unlimited'),
  'rows',coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY product_name NULLS FIRST,item_name,product_id NULLS FIRST,item_id) FROM page),'[]'::jsonb),
  'summary',(SELECT jsonb_build_object('count',count(*),'total',coalesce(sum(consumption_value),0),
   'zero_cost_movements',coalesce(sum(zero_cost_movements),0),
   'unattributed_count',count(*) FILTER (WHERE p_group_by='product' AND product_id IS NULL),
   'fingerprint',md5(coalesce(jsonb_agg(to_jsonb(rows) ORDER BY product_id NULLS FIRST,item_id),'[]'::jsonb)::text)) FROM rows)
 ) INTO v_result;
 RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_recorded_consumption_breakdown(uuid,date,date,text,integer,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_recorded_consumption_breakdown(uuid,date,date,text,integer,integer) TO authenticated;
