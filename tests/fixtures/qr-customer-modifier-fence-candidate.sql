-- TEST ONLY, installed and restored in a disposable committed integration test.
-- One branch-local fence: intake/approval shares, authorized modifier/config writers
-- take exclusive before checking in-flight orders. No new public privilege.
CREATE FUNCTION qr_private.customer_modifier_fence_candidate(p_branch uuid,p_exclusive boolean)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE k bigint;
BEGIN
  IF p_branch IS NULL OR p_exclusive IS NULL THEN RAISE EXCEPTION 'QR_MODIFIER_SCOPE_REQUIRED'; END IF;
  k:=hashtextextended('premier_qr_modifiers_v1:'||p_branch::text,0);
  IF p_exclusive THEN PERFORM pg_advisory_xact_lock(k);
  ELSE PERFORM pg_advisory_xact_lock_shared(k); END IF;
END $$;
REVOKE ALL ON FUNCTION qr_private.customer_modifier_fence_candidate(uuid,boolean)
 FROM PUBLIC,anon,authenticated,service_role;

-- Change only already-authorized functions within this fixture. An unexpected
-- source anchor aborts; exact original functions/ACL are captured and restored.
DO $candidate_fence$
DECLARE spec record; def text;
BEGIN
 FOR spec IN SELECT * FROM (VALUES
  ('qr_private.submit_selected_core(text,uuid,jsonb,uuid)'::regprocedure,
    $anchor$  FOR i IN SELECT value FROM jsonb_array_elements(canonical) ORDER BY value->>'product_id' LOOP$anchor$,
    $replacement$  PERFORM qr_private.customer_modifier_fence_candidate(t.branch_id,false);
  FOR i IN SELECT value FROM jsonb_array_elements(canonical) ORDER BY value->>'product_id' LOOP$replacement$),
  ('qr_private.guest_place(text,text,uuid,jsonb,uuid)'::regprocedure,
    $anchor$ IF v.order_type='dine_in' THEN$anchor$,
    $replacement$ PERFORM qr_private.customer_modifier_fence_candidate(v.branch_id,false);
 IF v.order_type='dine_in' THEN$replacement$),
  ('qr_private.decide(uuid,boolean)'::regprocedure,
    $anchor$  IF p_accept THEN$anchor$,
    $replacement$  IF p_accept THEN
    PERFORM qr_private.customer_modifier_fence_candidate(r.branch_id,false);$replacement$),
  ('qr_private.decide_delivery(uuid,boolean)'::regprocedure,
    $anchor$  IF p_accept THEN$anchor$,
    $replacement$  IF p_accept THEN
    PERFORM qr_private.customer_modifier_fence_candidate(r.branch_id,false);$replacement$),
  ('public.save_modifier_group(uuid,uuid,jsonb,jsonb)'::regprocedure,
    $anchor$  IF jsonb_typeof(v_group) <> 'object'$anchor$,
    $replacement$  PERFORM qr_private.customer_modifier_fence_candidate(p_branch_id,true);
  IF jsonb_typeof(v_group) <> 'object'$replacement$),
  ('public.archive_modifier_group(uuid)'::regprocedure,
    $anchor$  IF EXISTS (
    SELECT 1
    FROM public.product_modifier_group_products gp$anchor$,
    $replacement$  PERFORM qr_private.customer_modifier_fence_candidate(v_branch_id,true);
  IF EXISTS (
    SELECT 1
    FROM public.product_modifier_group_products gp$replacement$),
  ('public.save_product_modifiers(uuid,jsonb)'::regprocedure,
    $anchor$  IF EXISTS (
    SELECT 1
    FROM public.order_items oi$anchor$,
    $replacement$  PERFORM qr_private.customer_modifier_fence_candidate(v_branch_id,true);
  IF EXISTS (
    SELECT 1
    FROM public.order_items oi$replacement$),
  ('public.set_modifier_group_product_link(uuid,uuid,uuid,boolean)'::regprocedure,
    $anchor$  -- Share the existing group row lock used by the central group editor.$anchor$,
    $replacement$  PERFORM qr_private.customer_modifier_fence_candidate(p_branch_id,true);
  -- Share the existing group row lock used by the central group editor.$replacement$),
  ('qr_private.configure(uuid,uuid[])'::regprocedure,
    $anchor$  PERFORM qr_private.require_settings(p_branch);$anchor$,
    $replacement$  PERFORM qr_private.require_settings(p_branch);
  PERFORM qr_private.customer_modifier_fence_candidate(p_branch,true);$replacement$),
  ('qr_private.save_settings(uuid,boolean,jsonb,text[])'::regprocedure,
    $anchor$  PERFORM qr_private.require_settings(p_branch);$anchor$,
    $replacement$  PERFORM qr_private.require_settings(p_branch);
  PERFORM qr_private.customer_modifier_fence_candidate(p_branch,true);$replacement$)
 ) v(fn,anchor,replacement) LOOP
  SELECT pg_get_functiondef(spec.fn) INTO def;
  IF (length(def)-length(replace(def,spec.anchor,'')))/length(spec.anchor)<>1 THEN
    RAISE EXCEPTION 'QR_MODIFIER_DRAFT_FENCE_SOURCE_DRIFT: %',spec.fn; END IF;
  EXECUTE replace(def,spec.anchor,spec.replacement);
 END LOOP;
 -- Existing central editor checks previously linked products. A group edit
 -- must not attach a newly required selection to a product with an open bill.
 SELECT pg_get_functiondef('public.save_modifier_group(uuid,uuid,jsonb,jsonb)'::regprocedure) INTO def;
 IF position('  -- Validate options/effects before mutation.' IN def)=0 THEN RAISE EXCEPTION 'QR_MODIFIER_DRAFT_GROUP_GUARD_DRIFT'; END IF;
 EXECUTE replace(def,'  -- Validate options/effects before mutation.',$guard$
  IF p_group_id IS NOT NULL AND v_min>0 AND EXISTS (
    SELECT 1 FROM public.order_items oi JOIN public.orders ord ON ord.id=oi.order_id
    WHERE oi.product_id=ANY(v_seen_products) AND ord.branch_id=p_branch_id AND ord.status IN ('open','held')
      AND NOT EXISTS (SELECT 1 FROM public.product_modifier_group_products gp
                      WHERE gp.group_id=p_group_id AND gp.product_id=oi.product_id AND gp.branch_id=p_branch_id)
  ) THEN RETURN jsonb_build_object('success',false,'error','REQUIRED_MODIFIER_HAS_OPEN_ORDERS'); END IF;
  -- Validate options/effects before mutation.$guard$);
END $candidate_fence$;
