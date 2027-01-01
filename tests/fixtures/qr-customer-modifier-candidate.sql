-- TEST-ONLY CONTRACT CANDIDATE. Loaded only inside disposable integration transactions.
-- Not a migration or a route. Neither helper is granted to guest/staff/service roles.
-- Callers in a future activation must derive branch from existing validated QR token/visit;
-- never accept a branch coordinate supplied by a public client.
CREATE FUNCTION qr_private.customer_modifier_catalog_candidate(p_branch uuid,p_product uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT CASE WHEN NOT EXISTS (
   SELECT 1 FROM public.products p
   JOIN qr_private.menu_products m ON m.branch_id=p.branch_id AND m.product_id=p.id
   JOIN public.branches b ON b.id=p.branch_id AND b.is_active
   WHERE p.branch_id=p_branch AND p.id=p_product AND p.is_active AND p.sale_price>=0
   AND COALESCE((SELECT s.enabled FROM qr_private.branch_settings s WHERE s.branch_id=p_branch),true)
 ) THEN NULL ELSE COALESCE((
   SELECT jsonb_agg(jsonb_build_object(
      'id',g.id,'name',g.name,'name_en',g.name_en,
      'min_selections',g.min_selections,'max_selections',g.max_selections,
      'options',COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id',o.id,'name',o.name,'name_en',o.name_en,
             'price_delta',o.price_delta,'is_default',o.is_default)
             ORDER BY o.sort_order,o.created_at,o.id)
        FROM public.product_modifier_options o
        WHERE o.group_id=g.id AND o.branch_id=p_branch AND o.is_active
      ),'[]'::jsonb)
   ) ORDER BY gp.sort_order,g.sort_order,g.created_at,g.id)
   FROM public.product_modifier_group_products gp
   JOIN public.product_modifier_groups g ON g.id=gp.group_id AND g.branch_id=gp.branch_id
   WHERE gp.branch_id=p_branch AND gp.product_id=p_product AND g.is_active
 ),'[]'::jsonb) END
$$;

CREATE FUNCTION qr_private.customer_modifier_quote_candidate(p_branch uuid,p_product uuid,p_options jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE groups jsonb; ids uuid[]; selected integer; group_value jsonb;
  base_price numeric(14,2); delta numeric(14,2); snapshot jsonb;
BEGIN
  groups:=qr_private.customer_modifier_catalog_candidate(p_branch,p_product);
  IF groups IS NULL THEN RETURN jsonb_build_object('success',false,'error','QR_PRODUCT_UNAVAILABLE'); END IF;
  IF p_options IS NULL OR jsonb_typeof(p_options) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('success',false,'error','INVALID_MODIFIER_SELECTION');
  END IF;
  IF jsonb_array_length(p_options)>30 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_options) e
    WHERE jsonb_typeof(e.value) IS DISTINCT FROM 'string'
       OR (e.value #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) THEN RETURN jsonb_build_object('success',false,'error','INVALID_MODIFIER_SELECTION'); END IF;
  SELECT COALESCE(array_agg(value::uuid ORDER BY value::uuid),'{}'::uuid[]) INTO ids
     FROM jsonb_array_elements_text(p_options);
  IF cardinality(ids)<>(SELECT count(DISTINCT value) FROM unnest(ids) AS u(value)) THEN
    RETURN jsonb_build_object('success',false,'error','DUPLICATE_MODIFIER_OPTION'); END IF;
  IF EXISTS(SELECT 1 FROM unnest(ids) u(id) WHERE NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(groups) g
    CROSS JOIN LATERAL jsonb_array_elements(g.value->'options') o
    WHERE (o.value->>'id')::uuid=u.id
  )) THEN RETURN jsonb_build_object('success',false,'error','INVALID_MODIFIER_OPTION'); END IF;
  FOR group_value IN SELECT value FROM jsonb_array_elements(groups) LOOP
    IF jsonb_array_length(group_value->'options')<(group_value->>'min_selections')::int THEN
      RETURN jsonb_build_object('success',false,'error','QR_PRODUCT_UNAVAILABLE');
    END IF;
    SELECT count(*)::int INTO selected FROM jsonb_array_elements(group_value->'options') o
      WHERE (o.value->>'id')::uuid=ANY(ids);
    IF selected<(group_value->>'min_selections')::int THEN
      RETURN jsonb_build_object('success',false,'error','MODIFIER_SELECTION_REQUIRED');
    END IF;
    IF selected>(group_value->>'max_selections')::int THEN
      RETURN jsonb_build_object('success',false,'error','TOO_MANY_MODIFIER_OPTIONS');
    END IF;
  END LOOP;
  SELECT sale_price INTO base_price FROM public.products WHERE id=p_product AND branch_id=p_branch AND is_active;
  SELECT COALESCE(sum(o.price_delta),0),COALESCE(jsonb_agg(jsonb_build_object(
      'group_id',g.id,'group_name',g.name,'group_name_en',g.name_en,'option_id',o.id,
      'option_name',o.name,'option_name_en',o.name_en,'price_delta',o.price_delta)
      ORDER BY g.sort_order,o.sort_order,o.created_at,o.id),'[]'::jsonb) INTO delta,snapshot
  FROM public.product_modifier_options o JOIN public.product_modifier_groups g ON g.id=o.group_id
  JOIN public.product_modifier_group_products gp ON gp.group_id=g.id
  WHERE gp.product_id=p_product AND gp.branch_id=p_branch AND g.branch_id=p_branch
    AND o.branch_id=p_branch AND g.is_active AND o.is_active AND o.id=ANY(ids);
  RETURN jsonb_build_object('success',true,'modifier_option_ids',to_jsonb(ids),
    'price_delta',delta,'snapshot',snapshot,'price',round(greatest(base_price+delta,0),2));
END $$;

REVOKE ALL ON FUNCTION qr_private.customer_modifier_catalog_candidate(uuid,uuid),
 qr_private.customer_modifier_quote_candidate(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
