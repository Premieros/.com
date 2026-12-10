-- ERP-004 candidate only. DO NOT APPLY TO PRODUCTION.
-- Keep legacy batches authoritative; synchronize only the touched warehouse
-- after receipt/settlement or FIFO removal, under each writer's existing lock.
-- Do not rewrite batch, ledger, cost or branch cache semantics.
DO $candidate$
DECLARE
  target text;
  original text;
  marker text := '      updated_at=now();';
  projection text := $sync$
  
  INSERT INTO private.raw_warehouse_balances_v2(
    branch_id,warehouse_id,raw_material_id,quantity,updated_at
  )
  SELECT p_branch_id,p_warehouse_id,p_raw_material_id,
         COALESCE(SUM(b.quantity),0),clock_timestamp()
  FROM public.raw_material_batches b
  WHERE b.branch_id=p_branch_id AND b.warehouse_id=p_warehouse_id
    AND b.raw_material_id=p_raw_material_id
  ON CONFLICT(branch_id,warehouse_id,raw_material_id) DO UPDATE
    SET quantity=EXCLUDED.quantity,updated_at=EXCLUDED.updated_at;
$sync$;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'public._raw_add(uuid,uuid,uuid,numeric,numeric,text,date,date,text,text,uuid,text,uuid)',
    'public._raw_remove_fifo(uuid,uuid,uuid,numeric,text,text,uuid,text,uuid,boolean)'
  ]
  LOOP
    original := replace(pg_catalog.pg_get_functiondef(target::regprocedure),chr(13),'');
    IF original IS NULL OR
       (length(original)-length(replace(original,marker,''))) <> length(marker)
       OR position('pg_advisory_xact_lock' in original)=0
       OR position('hashtextextended(p_raw_material_id::text||'':''||p_branch_id::text,0)' in original)=0
       OR position('INSERT INTO public.raw_material_inventory' in original)=0
       OR position('private.raw_warehouse_balances_v2' in original)>0
       OR pg_catalog.has_function_privilege('authenticated',target,'EXECUTE')
       OR pg_catalog.has_function_privilege('anon',target,'EXECUTE') THEN
      RAISE EXCEPTION 'ERP004_RAW_PROJECTION_CANDIDATE_DRIFT: %',target;
    END IF;
    EXECUTE replace(original,marker,marker||projection);
  END LOOP;
END
$candidate$;
