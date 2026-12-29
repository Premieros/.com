-- Stamp only NEW kitchen print payloads with the name of the exact branch
-- already resolved and locked by the canonical order send. Do not accept a
-- branch label from the caller or rewrite already-enqueued ticket snapshots.
DO $migration$
DECLARE
  v_definition text;
  v_marker text;
  v_brand_expression text := $expr$coalesce((SELECT nullif(btrim(b.name),'') FROM public.branches b WHERE b.id=v_branch),'Premier')$expr$;
BEGIN
  v_definition := pg_get_functiondef('public.send_to_kitchen_with_branch_print(uuid,uuid,boolean)'::regprocedure);
  -- Refuse drift rather than overwrite the current branch print switch, order
  -- scope, station routing, or other canonical print checks.
  IF position('kitchen_receipt_print_enabled' in v_definition)=0 OR
     position('public.user_may_access_branch(v_branch)' in v_definition)=0 OR
     position('public.branches b WHERE b.id=v_branch FOR UPDATE' in v_definition)=0
  THEN RAISE EXCEPTION 'KITCHEN_PRINT_WRAPPER_CHANGED'; END IF;

  v_marker := $marker$'storeName','','storeSubtitle',''$marker$;
  IF (length(v_definition)-length(replace(v_definition,v_marker,'')))<>length(v_marker)
  THEN RAISE EXCEPTION 'KITCHEN_PRINT_BRAND_MARKER_CHANGED'; END IF;
  v_definition := replace(v_definition, v_marker,
    $marker$'storeName',$marker$ || v_brand_expression || $marker$,'storeSubtitle',''$marker$);

  v_marker := $marker$concat_ws(E'\n',v_title,v_entry.station,v_order,nullif(v_result->>'table_name',''),v_entry.text_rows)$marker$;
  IF (length(v_definition)-length(replace(v_definition,v_marker,'')))<>length(v_marker)
  THEN RAISE EXCEPTION 'KITCHEN_PRINT_TEXT_MARKER_CHANGED'; END IF;
  v_definition := replace(v_definition,v_marker,
    $marker$concat_ws(E'\n',$marker$ || v_brand_expression || $marker$,v_title,v_entry.station,v_order,nullif(v_result->>'table_name',''),v_entry.text_rows)$marker$);
  EXECUTE v_definition;
END
$migration$;
NOTIFY pgrst, 'reload schema';
