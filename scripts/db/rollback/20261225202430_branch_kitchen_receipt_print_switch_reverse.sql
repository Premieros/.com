-- Reviewed rollback for the kitchen receipt switch only.
-- Coordinate with frontend rollback. Do not lose an operator's explicit off
-- setting or re-enable a printer implicitly. Never alter enrolled routes/jobs.
DO $reverse$
DECLARE v_definition text; v_marker text;
BEGIN
  LOCK TABLE public.branch_settings IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM public.branch_settings WHERE kitchen_receipt_print_enabled IS FALSE) THEN
    RAISE EXCEPTION 'KITCHEN_PRINT_ROLLBACK_EXPLICIT_OPT_OUT';
  END IF;
  v_definition:=pg_get_functiondef('public.send_to_kitchen_with_branch_print(uuid,uuid,boolean)'::regprocedure);
  v_marker:=$marker$IF NOT coalesce((SELECT bs.kitchen_receipt_print_enabled FROM public.branch_settings bs WHERE bs.branch_id=v_branch),true) THEN
       RETURN v_result || jsonb_build_object('branch_print_handled',true,'branch_print_stations','[]'::jsonb);
     END IF;
     IF NOT v_queue THEN$marker$;
  IF (length(v_definition)-length(replace(v_definition,v_marker,'')))<>length(v_marker)
    THEN RAISE EXCEPTION 'KITCHEN_PRINT_REVERSE_WRAPPER_CHANGED'; END IF;
  EXECUTE replace(v_definition,v_marker,'IF NOT v_queue THEN');
  v_definition:=pg_get_functiondef('public.send_to_kitchen_portable(uuid,uuid,uuid)'::regprocedure);
  v_marker:=$marker$IF NOT coalesce((SELECT bs.kitchen_receipt_print_enabled FROM public.branch_settings bs WHERE bs.branch_id=p_branch_id),true)
       OR EXISTS(SELECT FROM premier_native_print.exact_station_branches WHERE branch_id=p_branch_id) THEN$marker$;
  IF (length(v_definition)-length(replace(v_definition,v_marker,'')))<>length(v_marker)
    THEN RAISE EXCEPTION 'PORTABLE_PRINT_REVERSE_WRAPPER_CHANGED'; END IF;
  EXECUTE replace(v_definition,v_marker,
    'IF EXISTS(SELECT FROM premier_native_print.exact_station_branches WHERE branch_id=p_branch_id) THEN');
  ALTER TABLE public.branch_settings DROP COLUMN kitchen_receipt_print_enabled;
END
$reverse$;
NOTIFY pgrst,'reload schema';
