-- Authorized read-only guidance for a local strict stock guard before any sale is sent.
-- No reservation, inventory/draft write, invoice allocation, policy override or sale retry.
CREATE OR REPLACE FUNCTION public.preview_strict_direct_raw_shortage(
  p_branch_id uuid,
  p_warehouse_id uuid,
  p_items jsonb
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO pg_catalog
AS $function$
DECLARE v_plan jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.users u WHERE u.id=auth.uid() AND u.is_active IS TRUE
  ) OR public.can_permission('pos.payment.take') IS NOT TRUE THEN
    RETURN jsonb_build_object('success',false,'error','PERMISSION_DENIED');
  END IF;
  IF p_branch_id IS NULL OR public.user_may_access_branch(p_branch_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('success',false,'error','BRANCH_MISMATCH');
  END IF;
  IF p_warehouse_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.warehouses w WHERE w.id=p_warehouse_id AND w.branch_id=p_branch_id AND w.is_active IS TRUE
  ) THEN
    RETURN jsonb_build_object('success',false,'error','WAREHOUSE_BRANCH_MISMATCH');
  END IF;
  -- The server's effective branch policy is authoritative. Unknown also fails closed.
  IF public.effective_allow_negative_stock(p_branch_id) IS NOT FALSE THEN
    RETURN jsonb_build_object('success',false,'error','STRICT_RAW_SHORTAGE_UNAVAILABLE');
  END IF;
  v_plan:=private.plan_strict_direct_raw_cart_v1(p_branch_id,p_warehouse_id,p_items);
  IF COALESCE((v_plan->>'complete')::boolean,false) IS NOT TRUE
     OR COALESCE(jsonb_array_length(v_plan->'shortages'),0)=0 THEN
    RETURN jsonb_build_object('success',false,'error','NO_CONFIRMED_RAW_SHORTAGE');
  END IF;
  RETURN jsonb_build_object('success',true,'preview_only',true,'raw_shortage',v_plan);
EXCEPTION WHEN OTHERS THEN
  -- Never disclose internal details or present a partial/uncertain list.
  RETURN jsonb_build_object('success',false,'error','STRICT_RAW_SHORTAGE_UNAVAILABLE');
END;
$function$;
REVOKE ALL ON FUNCTION public.preview_strict_direct_raw_shortage(uuid,uuid,jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.preview_strict_direct_raw_shortage(uuid,uuid,jsonb) TO authenticated;
