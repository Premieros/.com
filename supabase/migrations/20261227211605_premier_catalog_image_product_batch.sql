-- Candidate: written catalogue image rows, explicitly reviewed before this RPC.
-- Reuse existing create_product permission and accounting contract. No stock or
-- financial records changed, no price/cost guessed, no update existing items.
-- Serialize this import with existing numeric-barcode imports in the branch.
CREATE FUNCTION public.create_catalog_image_product_batch(
 p_branch_id uuid,p_category_id uuid,p_rows jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE
 v_row jsonb;v_code text;v_unit text;v_name text;v_price numeric;v_new jsonb;
 v_results jsonb:='[]'::jsonb;
BEGIN
 IF auth.uid() IS NULL OR p_branch_id IS NULL
    OR public.can_permission('products.view') IS NOT TRUE
    OR public.can_permission('products.import') IS NOT TRUE
    OR public.can_permission('products.create') IS NOT TRUE
    OR public.user_may_access_branch(p_branch_id) IS NOT TRUE THEN
  RAISE EXCEPTION 'CATALOG_IMAGE_NOT_AUTHORIZED' USING ERRCODE='42501';
 END IF;
 IF p_category_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM public.categories c WHERE c.id=p_category_id AND c.branch_id=p_branch_id
 ) THEN RAISE EXCEPTION 'CATALOG_IMAGE_INVALID_CATEGORY' USING ERRCODE='22023'; END IF;
 IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'CATALOG_IMAGE_INVALID_ROWS' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(p_rows) NOT BETWEEN 1 AND 200 OR pg_column_size(p_rows)>150000 THEN
  RAISE EXCEPTION 'CATALOG_IMAGE_INVALID_ROWS' USING ERRCODE='22023';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE
    jsonb_typeof(r.value) IS DISTINCT FROM 'object'
    OR (r.value-ARRAY['name','code','unit','price'])<>'{}'::jsonb
    OR jsonb_typeof(r.value->'name') IS DISTINCT FROM 'string'
    OR char_length(btrim(r.value->>'name')) NOT BETWEEN 1 AND 200
    OR jsonb_typeof(r.value->'code') IS DISTINCT FROM 'string'
    OR char_length(btrim(r.value->>'code')) NOT BETWEEN 1 AND 64
    OR btrim(r.value->>'code') ~ '[[:space:][:cntrl:]]'
    OR jsonb_typeof(r.value->'unit') IS DISTINCT FROM 'string'
    OR r.value->>'unit' NOT IN ('piece','carton','box','pack','kg','liter','meter','gram')
    OR jsonb_typeof(r.value->'price') IS DISTINCT FROM 'number'
 ) THEN RAISE EXCEPTION 'CATALOG_IMAGE_INVALID_ROW' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE (r.value->>'price')::numeric<0 OR (r.value->>'price')::numeric>999999999999)
 OR (SELECT count(DISTINCT lower(btrim(r.value->>'code'))) FROM jsonb_array_elements(p_rows) r)<>jsonb_array_length(p_rows)
 THEN RAISE EXCEPTION 'CATALOG_IMAGE_INVALID_PRICE_OR_DUPLICATE' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('premier:barcode-import:'||p_branch_id::text,0));
 FOR v_row IN SELECT value FROM jsonb_array_elements(p_rows) WITH ORDINALITY r(value,position) ORDER BY position LOOP
  v_code:=btrim(v_row->>'code');v_name:=btrim(v_row->>'name');v_unit:=v_row->>'unit';v_price:=(v_row->>'price')::numeric;
  IF EXISTS(SELECT 1 FROM public.products p WHERE p.branch_id=p_branch_id AND (
    lower(btrim(p.sku))=lower(v_code) OR lower(btrim(p.barcode))=lower(v_code)
  )) THEN
   v_results:=v_results||jsonb_build_array(jsonb_build_object('code',v_code,'status','existing'));
  ELSE
   v_new:=public.create_product(p_name=>v_name,p_branch_id=>p_branch_id,p_sku=>v_code,p_category_id=>p_category_id,
    p_sale_price=>v_price,p_cost_price=>0,p_wholesale_price=>v_price,p_units=>jsonb_build_array(jsonb_build_object(
    'unit_name',v_unit,'unit_name_en',v_unit,'is_base',true,'conversion_factor',1,'sale_price',v_price,'cost_price',0)));
   IF v_new->>'success' IS DISTINCT FROM 'true' OR nullif(v_new->>'product_id','') IS NULL THEN
    RAISE EXCEPTION 'CATALOG_IMAGE_CREATE_FAILED' USING ERRCODE='22023';
   END IF;
   v_results:=v_results||jsonb_build_array(jsonb_build_object('code',v_code,'status','added','product_id',v_new->>'product_id'));
  END IF;
 END LOOP;
 RETURN v_results;
END
$fn$;
REVOKE ALL ON FUNCTION public.create_catalog_image_product_batch(uuid,uuid,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.create_catalog_image_product_batch(uuid,uuid,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
