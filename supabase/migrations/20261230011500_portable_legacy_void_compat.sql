-- Legacy text-only VOID notices cannot be rendered by the portable client.
-- Preserve original rows; only avoid selecting a known unsupported legacy shape for this worker.
BEGIN;
DO $migration$
DECLARE v_def text; v_marker text := 'AND j.kind=''kitchen'' AND j.status=''pending'' AND j.created_at >= v_cutover';
BEGIN
  v_def := pg_get_functiondef('public.desktop_portable_mobile_claim(uuid,text)'::regprocedure);
  IF (length(v_def)-length(replace(v_def,v_marker,'')))/length(v_marker)<>2 OR
     position('INVALID_PRINT_CONTENT' in v_def)=0 OR position('FOR UPDATE OF t SKIP LOCKED' in v_def)=0 THEN
     RAISE EXCEPTION 'PORTABLE_VOID_COMPAT_BASELINE_CHANGED'; END IF;
  EXECUTE replace(v_def,v_marker,v_marker || $predicate$
      AND NOT coalesce((j.payload->>'event'='kitchen_void' AND NOT (j.payload ? 'template')
        AND jsonb_typeof(j.payload->'void_id')='string' AND nullif(j.payload->>'void_id','') IS NOT NULL
        AND jsonb_typeof(j.payload->'text')='string' AND nullif(btrim(j.payload->>'text'),'') IS NOT NULL
        AND j.idempotency_key='kitchen-void:'||(j.payload->>'void_id')||':'||j.station_code),false)$predicate$);
END $migration$;
COMMIT;
NOTIFY pgrst, 'reload schema';
