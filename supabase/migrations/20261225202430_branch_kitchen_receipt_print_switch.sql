-- Independent branch-wide switch for NEW automatic kitchen tickets. Existing
-- route enrollment stays intact, and historical jobs are never modified.
ALTER TABLE public.branch_settings
  ADD COLUMN kitchen_receipt_print_enabled boolean NOT NULL DEFAULT true;

-- Preserve the canonical kitchen send/stock transaction and permissions.
-- Disabled printing returns a handled, empty station list: callers must not
-- fall back to native/local/preview printing when the operator disabled it.
DO $migration$
DECLARE v_definition text; v_marker text;
BEGIN
  v_definition:=pg_get_functiondef('public.send_to_kitchen_with_branch_print(uuid,uuid,boolean)'::regprocedure);
  v_marker:='IF NOT v_queue THEN';
  IF (length(v_definition)-length(replace(v_definition,v_marker,'')))<>length(v_marker)
    THEN RAISE EXCEPTION 'KITCHEN_PRINT_WRAPPER_CHANGED'; END IF;
  EXECUTE replace(v_definition,v_marker,
    'IF NOT coalesce((SELECT bs.kitchen_receipt_print_enabled FROM public.branch_settings bs WHERE bs.branch_id=v_branch),true) THEN
       RETURN v_result || jsonb_build_object(''branch_print_handled'',true,''branch_print_stations'',''[]''::jsonb);
     END IF;
     IF NOT v_queue THEN');
  v_definition:=pg_get_functiondef('public.send_to_kitchen_portable(uuid,uuid,uuid)'::regprocedure);
  v_marker:='IF EXISTS(SELECT FROM premier_native_print.exact_station_branches WHERE branch_id=p_branch_id) THEN';
  IF (length(v_definition)-length(replace(v_definition,v_marker,'')))<>length(v_marker)
    THEN RAISE EXCEPTION 'PORTABLE_PRINT_WRAPPER_CHANGED'; END IF;
  EXECUTE replace(v_definition,v_marker,
    'IF NOT coalesce((SELECT bs.kitchen_receipt_print_enabled FROM public.branch_settings bs WHERE bs.branch_id=p_branch_id),true)
       OR EXISTS(SELECT FROM premier_native_print.exact_station_branches WHERE branch_id=p_branch_id) THEN');
END
$migration$;
NOTIFY pgrst, 'reload schema';
