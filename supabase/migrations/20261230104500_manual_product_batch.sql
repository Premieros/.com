-- Additive reviewed manual product batch: explicit per-row category, blank-only
-- server barcode allocation, all-or-none canonical create and durable retry receipt.
-- Requires reviewed branch-scoped pos_barcode_guard migration and explicit branch adoption.
CREATE TABLE IF NOT EXISTS private.manual_product_batch_receipts (
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  created_by uuid NOT NULL,
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(branch_id,created_by,request_id)
);
ALTER TABLE private.manual_product_batch_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.manual_product_batch_receipts FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.manual_batch_barcode_exists(p_branch uuid,p_code text)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $f$
 -- Adoption atomically reserves every existing sellable alias; all later
 -- code-bearing writes use the same branch lock and registry. Its indexed
 -- primary key handles historical aliases as well as current codes.
 SELECT EXISTS(SELECT FROM private.pos_barcode_registry r WHERE r.branch_id=p_branch AND r.code=private.pos_barcode_normalize(p_code));
$f$;
REVOKE ALL ON FUNCTION private.manual_batch_barcode_exists(uuid,text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.create_manual_product_batch(p_branch_id uuid,p_request_id uuid,p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE
 v_actor uuid:=auth.uid();v_hash text;v_receipt private.manual_product_batch_receipts%ROWTYPE;
 v_row jsonb;v_pos integer;v_category uuid;v_code text;v_name text;v_price numeric;
 v_manual text[]:='{}';v_allocated text[]:='{}';v_created jsonb;v_results jsonb:='[]';v_attempt integer;
 v_reply jsonb;
BEGIN
 IF v_actor IS NULL OR p_branch_id IS NULL OR p_request_id IS NULL
    OR NOT EXISTS(SELECT FROM public.users u WHERE u.id=v_actor AND u.is_active)
    OR public.can_permission('products.view') IS NOT TRUE
    OR public.can_permission('products.create') IS NOT TRUE
    OR public.can_permission('products.import') IS NOT TRUE
    OR public.user_may_access_branch(p_branch_id) IS NOT TRUE
    OR NOT EXISTS(SELECT FROM public.branches b WHERE b.id=p_branch_id AND b.is_active)
 THEN RAISE EXCEPTION 'MANUAL_BATCH_NOT_AUTHORIZED' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RETURN jsonb_build_object('success',false,'error','INVALID_ROWS'); END IF;
 IF jsonb_array_length(p_rows) NOT BETWEEN 1 AND 100 OR pg_column_size(p_rows)>150000 THEN
  RETURN jsonb_build_object('success',false,'error','INVALID_ROWS'); END IF;
 -- Same lock as every guarded POS code writer and branch adoption.
 PERFORM private.pos_barcode_lock_branch(p_branch_id);
 v_hash:=encode(sha256(convert_to(p_rows::text,'UTF8')),'hex');
 SELECT * INTO v_receipt FROM private.manual_product_batch_receipts
  WHERE branch_id=p_branch_id AND created_by=v_actor AND request_id=p_request_id;
 IF FOUND THEN
  IF v_receipt.request_hash<>v_hash THEN RETURN jsonb_build_object('success',false,'error','REQUEST_CHANGED'); END IF;
  RETURN v_receipt.response;
 END IF;
 -- Existing receipts may be resolved even when an administrator rolled back activation.
 IF NOT private.pos_barcode_enabled(p_branch_id) THEN RETURN jsonb_build_object('success',false,'error','BARCODE_GUARD_REQUIRED'); END IF;
 FOR v_row,v_pos IN SELECT value,position::integer FROM jsonb_array_elements(p_rows) WITH ORDINALITY r(value,position) ORDER BY position LOOP
  IF jsonb_typeof(v_row) IS DISTINCT FROM 'object' OR (v_row-ARRAY['name','category_id','barcode','price'])<>'{}'::jsonb
    OR jsonb_typeof(v_row->'name') IS DISTINCT FROM 'string' OR char_length(btrim(v_row->>'name')) NOT BETWEEN 1 AND 200
    OR jsonb_typeof(v_row->'price') IS DISTINCT FROM 'number'
    OR jsonb_typeof(v_row->'barcode') NOT IN ('string','null') OR NOT(v_row?'barcode')
  THEN RETURN jsonb_build_object('success',false,'error','INVALID_ROW','row',v_pos); END IF;
  v_price:=(v_row->>'price')::numeric;
  IF v_price<0 OR v_price>9999999999.99 OR v_price<>round(v_price,2) THEN
    RETURN jsonb_build_object('success',false,'error','INVALID_PRICE','row',v_pos); END IF;
  BEGIN v_category:=nullif(btrim(v_row->>'category_id'),'')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN v_category:=NULL; END;
  -- The existing category catalog has no inactive status: an extant category
  -- belonging to the selected active branch is the authoritative valid choice.
  IF v_category IS NULL OR jsonb_typeof(v_row->'category_id') IS DISTINCT FROM 'string' THEN
    RETURN jsonb_build_object('success',false,'error','CATEGORY_REQUIRED','row',v_pos); END IF;
  PERFORM 1 FROM public.categories c WHERE c.id=v_category AND c.branch_id=p_branch_id FOR KEY SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','INVALID_CATEGORY','row',v_pos); END IF;
  v_code:=private.pos_barcode_normalize(v_row->>'barcode');
  IF v_code IS NOT NULL THEN
    IF v_code!~'^[0-9]{1,40}$' THEN RETURN jsonb_build_object('success',false,'error','INVALID_BARCODE','row',v_pos); END IF;
    IF v_code=ANY(v_manual) OR private.manual_batch_barcode_exists(p_branch_id,v_code) THEN
      RETURN jsonb_build_object('success',false,'error','DUPLICATE_BARCODE','row',v_pos); END IF;
    v_manual:=array_append(v_manual,v_code);
  END IF;
 END LOOP;
 BEGIN
  FOR v_row,v_pos IN SELECT value,position::integer FROM jsonb_array_elements(p_rows) WITH ORDINALITY r(value,position) ORDER BY position LOOP
    v_name:=btrim(v_row->>'name');v_category:=(v_row->>'category_id')::uuid;v_price:=(v_row->>'price')::numeric;
    v_code:=private.pos_barcode_normalize(v_row->>'barcode');
    IF v_code IS NULL THEN
      FOR v_attempt IN 1..32 LOOP
        -- Same 13-digit numeric shape as the existing product code generator,
        -- but assigned by the server and checked against all manual rows/units.
        v_code:=(floor(random()*9000000000000)+1000000000000)::bigint::text;
        EXIT WHEN NOT(v_code=ANY(v_manual)) AND NOT(v_code=ANY(v_allocated))
          AND NOT private.manual_batch_barcode_exists(p_branch_id,v_code);
        v_code:=NULL;
      END LOOP;
      IF v_code IS NULL THEN RAISE EXCEPTION 'BARCODE_ALLOCATION_FAILED'; END IF;
    END IF;
    IF private.manual_batch_barcode_exists(p_branch_id,v_code) THEN RAISE EXCEPTION 'DUPLICATE_BARCODE'; END IF;
    v_created:=public.create_product(p_name=>v_name,p_branch_id=>p_branch_id,p_barcode=>v_code,p_category_id=>v_category,
      p_sale_price=>v_price,p_cost_price=>0,p_wholesale_price=>v_price,p_units=>jsonb_build_array(jsonb_build_object(
        'unit_name','قطعة','unit_name_en','piece','is_base',true,'conversion_factor',1,'sale_price',v_price,'cost_price',0)));
    IF v_created->>'success' IS DISTINCT FROM 'true' OR nullif(v_created->>'product_id','') IS NULL THEN
      RAISE EXCEPTION 'CREATE_FAILED'; END IF;
    v_allocated:=array_append(v_allocated,v_code);
    v_results:=v_results||jsonb_build_array(jsonb_build_object('product_id',v_created->>'product_id','barcode',v_code));
  END LOOP;
  v_reply:=jsonb_build_object('success',true,'request_id',p_request_id,'rows',v_results);
  INSERT INTO private.manual_product_batch_receipts(branch_id,created_by,request_id,request_hash,response)
    VALUES(p_branch_id,v_actor,p_request_id,v_hash,v_reply);
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM IN ('BARCODE_ALLOCATION_FAILED','DUPLICATE_BARCODE','CREATE_FAILED') THEN
   RETURN jsonb_build_object('success',false,'error',SQLERRM,'row',v_pos);
  END IF;
  RAISE;
 END;
 RETURN v_reply;
END $f$;
REVOKE ALL ON FUNCTION private.create_manual_product_batch(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.create_manual_product_batch(uuid,uuid,jsonb) TO authenticated;
CREATE FUNCTION public.create_manual_product_batch(p_branch_id uuid,p_request_id uuid,p_rows jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $f$
 SELECT private.create_manual_product_batch(p_branch_id,p_request_id,p_rows);
$f$;
REVOKE ALL ON FUNCTION public.create_manual_product_batch(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_manual_product_batch(uuid,uuid,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
