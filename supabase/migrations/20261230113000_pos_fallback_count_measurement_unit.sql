-- Future POS fallback count unit only; no update of existing raw records.
CREATE OR REPLACE FUNCTION public._ensure_pos_fallback_product_raw(
  p_product_id uuid,
  p_branch_id uuid
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_name text;
  v_raw_id uuid;
  v_count_unit uuid;
  v_recipe_id uuid;
  v_code text := 'AUTO-PROD-' || replace(p_product_id::text,'-','');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('pos-fallback-product:'||p_branch_id::text||':'||p_product_id::text,0));

  SELECT p.name INTO v_name
  FROM public.products p
  WHERE p.id=p_product_id AND p.branch_id=p_branch_id AND p.is_active=true;
  IF v_name IS NULL THEN RAISE EXCEPTION 'PRODUCT_NOT_IN_BRANCH'; END IF;

  SELECT rm.id INTO v_raw_id
  FROM public.raw_materials rm
  WHERE rm.code=v_code AND rm.branch_id=p_branch_id
  LIMIT 1;

  IF v_raw_id IS NULL THEN
    -- Fallback quantity is exactly one count per sold item / selected option.
    -- Do not reinterpret a configured or historical raw material.
    SELECT mu.id INTO v_count_unit FROM public.measurement_units mu
    WHERE mu.code='UNIT' AND mu.is_active IS TRUE;
    IF v_count_unit IS NULL THEN
      RAISE EXCEPTION 'POS_FALLBACK_COUNT_UNIT_NOT_CONFIGURED';
    END IF;
    INSERT INTO public.raw_materials(code,name,unit_id,category,min_stock,default_cost,description,is_active,branch_id)
    VALUES(v_code,v_name,v_count_unit,'POS_AUTO',0,0,'Auto-created from POS sale because the product had no inventory output mapping.',true,p_branch_id)
    RETURNING id INTO v_raw_id;
  END IF;

  SELECT r.id INTO v_recipe_id
  FROM public.recipes r
  WHERE r.product_id=p_product_id AND r.branch_id=p_branch_id
  ORDER BY r.created_at DESC
  LIMIT 1;

  IF v_recipe_id IS NULL THEN
    INSERT INTO public.recipes(product_id,branch_id,name,yield_quantity,notes,is_active)
    VALUES(p_product_id,p_branch_id,'AUTO POS - '||v_name,1,'AUTO_POS_FALLBACK',true)
    RETURNING id INTO v_recipe_id;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.recipe_items ri WHERE ri.recipe_id=v_recipe_id) THEN
    INSERT INTO public.recipe_items(recipe_id,raw_material_id,quantity,wastage_percent,note)
    VALUES(v_recipe_id,v_raw_id,1,0,'AUTO_POS_FALLBACK');
  END IF;

  RETURN v_raw_id;
END;
$function$;

REVOKE ALL ON FUNCTION public._ensure_pos_fallback_product_raw(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._ensure_pos_fallback_product_raw(uuid,uuid) TO service_role, postgres;

CREATE OR REPLACE FUNCTION public._ensure_pos_fallback_modifier_raw(
  p_option_id uuid,
  p_branch_id uuid
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_name text;
  v_price numeric;
  v_raw_id uuid;
  v_count_unit uuid;
  v_code text := 'AUTO-MOD-' || replace(p_option_id::text,'-','');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('pos-fallback-modifier:'||p_branch_id::text||':'||p_option_id::text,0));

  SELECT o.name,o.price_delta INTO v_name,v_price
  FROM public.product_modifier_options o
  WHERE o.id=p_option_id AND o.branch_id=p_branch_id AND o.is_active=true
  FOR UPDATE;

  IF v_name IS NULL OR COALESCE(v_price,0)<=0 THEN RETURN NULL; END IF;

  IF EXISTS (
    SELECT 1
    FROM public.product_modifier_inventory_effects e
    WHERE e.option_id=p_option_id AND e.branch_id=p_branch_id AND e.quantity_delta>0
  ) THEN
    RETURN NULL;
  END IF;

  SELECT rm.id INTO v_raw_id
  FROM public.raw_materials rm
  WHERE rm.code=v_code AND rm.branch_id=p_branch_id
  LIMIT 1;

  IF v_raw_id IS NULL THEN
    -- Fallback quantity is exactly one count per sold item / selected option.
    -- Do not reinterpret a configured or historical raw material.
    SELECT mu.id INTO v_count_unit FROM public.measurement_units mu
    WHERE mu.code='UNIT' AND mu.is_active IS TRUE;
    IF v_count_unit IS NULL THEN
      RAISE EXCEPTION 'POS_FALLBACK_COUNT_UNIT_NOT_CONFIGURED';
    END IF;
    INSERT INTO public.raw_materials(code,name,unit_id,category,min_stock,default_cost,description,is_active,branch_id)
    VALUES(v_code,v_name,v_count_unit,'POS_AUTO_MODIFIER',0,0,'Auto-created from a priced POS modifier with no positive inventory output mapping.',true,p_branch_id)
    RETURNING id INTO v_raw_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.product_modifier_inventory_effects e
    WHERE e.option_id=p_option_id AND e.branch_id=p_branch_id AND e.quantity_delta>0
  ) THEN
    INSERT INTO public.product_modifier_inventory_effects(branch_id,option_id,target_type,raw_material_id,quantity_delta)
    VALUES(p_branch_id,p_option_id,'raw_material',v_raw_id,1);
  END IF;

  RETURN v_raw_id;
END;
$function$;

REVOKE ALL ON FUNCTION public._ensure_pos_fallback_modifier_raw(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._ensure_pos_fallback_modifier_raw(uuid,uuid) TO service_role, postgres;
