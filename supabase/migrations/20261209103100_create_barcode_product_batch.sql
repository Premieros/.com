-- Import at most 200 products per call, using the existing product creation contract.
CREATE OR REPLACE FUNCTION public.create_barcode_product_batch(
  p_branch_id uuid, p_category_id uuid, p_rows jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_codes text[];
  v_existing text[];
  v_row jsonb;
  v_code text;
  v_name text;
  v_price numeric;
  v_cost numeric;
  v_created jsonb;
  v_result text[] := '{}';
BEGIN
  IF auth.uid() IS NULL
     OR public.can_permission('products.import') IS NOT TRUE
     OR public.can_permission('products.create') IS NOT TRUE
     OR public.user_may_access_branch(p_branch_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'BARCODE_IMPORT_NOT_AUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'BARCODE_IMPORT_INVALID_ROWS' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) NOT BETWEEN 1 AND 200 OR NOT EXISTS (
    SELECT 1 FROM public.categories WHERE id = p_category_id AND branch_id = p_branch_id
  ) THEN
    RAISE EXCEPTION 'BARCODE_IMPORT_INVALID_BATCH_OR_CATEGORY' USING ERRCODE = '22023';
  END IF;

  -- Serialize imports for this branch. Other branches can import concurrently.
  PERFORM pg_advisory_xact_lock(hashtextextended('premier:barcode-import:' || p_branch_id::text, 0));
  SELECT array_agg(value->>'barcode') INTO v_codes FROM jsonb_array_elements(p_rows);
  SELECT coalesce(array_agg(DISTINCT c.code), '{}') INTO v_existing
  FROM public.products p
  CROSS JOIN LATERAL (VALUES (p.barcode), (p.sku)) c(code)
  WHERE p.branch_id = p_branch_id AND c.code = ANY (v_codes);

  FOR v_row IN SELECT value FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS r(value, position) ORDER BY position
  LOOP
    v_code := v_row->>'barcode';
    v_name := btrim(coalesce(v_row->>'name', ''));
    IF v_code IS NULL OR v_code !~ '^[0-9]{1,40}$' OR v_name = ''
       OR jsonb_typeof(v_row->'price') IS DISTINCT FROM 'number'
       OR jsonb_typeof(v_row->'cost') IS DISTINCT FROM 'number' THEN
      v_result := array_append(v_result, 'save');
    ELSIF v_code = ANY (v_existing) THEN
      v_result := array_append(v_result, 'existing');
    ELSE
      BEGIN
        v_price := (v_row->>'price')::numeric;
        v_cost := (v_row->>'cost')::numeric;
        v_created := public.create_product(
          p_name => v_name, p_branch_id => p_branch_id, p_barcode => v_code, p_category_id => p_category_id,
          p_sale_price => v_price, p_cost_price => v_cost, p_wholesale_price => v_price,
          p_units => jsonb_build_array(jsonb_build_object(
            'unit_name', 'قطعة', 'unit_name_en', 'piece', 'is_base', true, 'sale_price', v_price, 'cost_price', v_cost
          ))
        );
        IF v_created->>'success' = 'true' AND nullif(v_created->>'product_id', '') IS NOT NULL THEN
          v_existing := array_append(v_existing, v_code);
          v_result := array_append(v_result, 'added');
        ELSE
          v_result := array_append(v_result, 'save');
        END IF;
      EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN
        v_result := array_append(v_result, 'save');
      END;
    END IF;
  END LOOP;
  RETURN to_jsonb(v_result);
END;
$function$;

REVOKE ALL ON FUNCTION public.create_barcode_product_batch(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_barcode_product_batch(uuid, uuid, jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
