-- Assemble the active KDS cards from one station-authorized queue read.
CREATE OR REPLACE FUNCTION public.get_kitchen_display_queue(
  p_station text,
  p_branch_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_service boolean := coalesce(current_setting('role', true), '') = 'service_role';
BEGIN
  IF p_branch_id IS NULL OR (
    NOT v_service AND (
      auth.uid() IS NULL
      OR public.user_may_access_branch(p_branch_id) IS NOT TRUE
      OR public.can_permission('pos.kds_view') IS NOT TRUE
    )
  ) THEN
    RETURN '[]'::jsonb;
  END IF;

  RETURN (
    SELECT coalesce(jsonb_agg(
      to_jsonb(q) || jsonb_build_object('display_context', jsonb_build_object(
        'table_name', dt.name,
        'operator_name', coalesce(nullif(btrim(u.full_name), ''), nullif(btrim(u.email), '')),
        'order_type', o.order_type
      )) ORDER BY q.created_at, q.order_number, q.station
    ), '[]'::jsonb)
    FROM public.get_kitchen_queue(p_station, p_branch_id) q
    JOIN public.orders o ON o.id = q.order_id AND o.branch_id = p_branch_id
    LEFT JOIN public.dining_tables dt ON dt.id = o.table_id AND dt.branch_id = o.branch_id
    LEFT JOIN public.users u ON u.id = o.cashier_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_kitchen_display_queue(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_kitchen_display_queue(text, uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
