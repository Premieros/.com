BEGIN;

CREATE OR REPLACE FUNCTION private.guard_posted_sale_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO pg_catalog, pg_temp
AS $function$
BEGIN
  IF private.authorized_full_tenant_purge_branch(OLD.branch_id) IS NOT TRUE
    AND EXISTS (
      SELECT 1
      FROM public.journal_entries entry
      WHERE entry.reference_type = 'sale'
        AND entry.reference_id = OLD.id
        AND entry.branch_id = OLD.branch_id
    )
  THEN
    RAISE EXCEPTION 'SALE_HAS_POSTED_JOURNAL';
  END IF;
  RETURN OLD;
END;
$function$;

REVOKE ALL ON FUNCTION private.guard_posted_sale_delete()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_posted_sale_delete ON public.sales;
CREATE TRIGGER trg_guard_posted_sale_delete
  BEFORE DELETE ON public.sales
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_posted_sale_delete();

-- A failed child cleanup must abort the entire operation, including successful
-- child cleanups already executed in this transaction.
DO $migration$
DECLARE
  v_definition text;
  v_previous text := 'PERFORM public.admin_data_delete_section(p_branch_id,''orders'');';
  v_all_start text := 'WHEN ''all'' THEN';
  v_all_end text := 'RETURN jsonb_build_object(''success'',true,''section'',''all'');';
  v_all text;
BEGIN
  SELECT pg_get_functiondef('public.admin_data_delete_section(uuid,text)'::regprocedure)
    INTO v_definition;
  v_all := split_part(split_part(v_definition, v_all_start, 2), v_all_end, 1);
  IF strpos(v_all, v_previous) = 0 OR strpos(v_definition, v_all_end) = 0 THEN
    RAISE EXCEPTION 'UNEXPECTED_ADMIN_DATA_CLEANUP_DEFINITION';
  END IF;

  EXECUTE replace(
    v_definition,
    v_all_start || v_all || v_all_end,
    $replacement$WHEN 'all' THEN
      DECLARE
        v_child_section text;
        v_child_result jsonb;
      BEGIN
        FOREACH v_child_section IN ARRAY ARRAY[
          'orders', 'sales', 'purchasing', 'manufacturing', 'customers',
          'suppliers', 'shifts', 'tables', 'catalog', 'warehouses', 'expenses'
        ] LOOP
          v_child_result := public.admin_data_delete_section(p_branch_id, v_child_section);
          IF v_child_result->>'success' IS DISTINCT FROM 'true' THEN
            RAISE EXCEPTION USING MESSAGE =
              COALESCE(v_child_result->>'detail', v_child_result->>'error', 'DELETE_FAILED');
          END IF;
        END LOOP;
        RETURN jsonb_build_object('success',true,'section','all');
      END;$replacement$
  );
END;
$migration$;

COMMIT;
