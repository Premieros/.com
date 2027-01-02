-- Disable only this optional guard. Never delete product or code history.
DO $rollback$
BEGIN
 IF to_regprocedure('public.create_manual_product_batch(uuid,uuid,jsonb)') IS NOT NULL THEN
   RAISE EXCEPTION 'Roll back dependent manual product batch first';
 END IF;
END $rollback$;
UPDATE private.pos_barcode_branch_opt_in SET enabled=false,disabled_at=clock_timestamp() WHERE enabled;
DROP TRIGGER IF EXISTS pos_barcode_guard_product ON public.products;
DROP TRIGGER IF EXISTS pos_barcode_guard_unit ON public.product_units;
DROP TRIGGER IF EXISTS pos_barcode_final_product ON public.products;
DROP TRIGGER IF EXISTS pos_barcode_final_unit ON public.product_units;
DROP FUNCTION IF EXISTS public.enable_pos_barcode_guard(uuid,uuid,text);
DROP FUNCTION IF EXISTS public.audit_pos_barcode_guard(uuid);
DROP FUNCTION IF EXISTS public.get_pos_barcode_guard_state(uuid);
DROP FUNCTION IF EXISTS private.enable_pos_barcode_guard(uuid,uuid,text);
DROP FUNCTION IF EXISTS private.audit_pos_barcode_guard(uuid);
DROP FUNCTION IF EXISTS private.get_pos_barcode_guard_state(uuid);
DROP FUNCTION IF EXISTS private.pos_barcode_audit_counts(uuid);
DROP FUNCTION IF EXISTS private.pos_barcode_control_authorized(uuid);
DROP FUNCTION IF EXISTS private.pos_barcode_audit_branch(uuid);
DROP FUNCTION IF EXISTS private.pos_barcode_final_product();
DROP FUNCTION IF EXISTS private.pos_barcode_final_unit();
DROP FUNCTION IF EXISTS private.pos_barcode_assert_final(uuid);
DROP FUNCTION IF EXISTS private.pos_barcode_guard_product();
DROP FUNCTION IF EXISTS private.pos_barcode_guard_unit();
DROP FUNCTION IF EXISTS private.pos_barcode_reserve(uuid,text,uuid);
DROP FUNCTION IF EXISTS private.pos_barcode_enabled(uuid);
DROP FUNCTION IF EXISTS private.pos_barcode_lock_branch(uuid);
DROP FUNCTION IF EXISTS private.pos_barcode_normalize(text);
NOTIFY pgrst,'reload schema';