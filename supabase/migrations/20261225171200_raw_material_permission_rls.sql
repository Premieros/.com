-- PostgreSQL ORs permissive policies. The historical primary-branch-only
-- policies bypass raw_materials.manage and must not coexist with the canonical
-- permission + branch policies. Leave SELECT and DELETE and transactional RPCs
-- unchanged. Preserve the platform exception through the canonical policy.
DROP POLICY IF EXISTS raw_materials_insert_branch_isolated ON public.raw_materials;
DROP POLICY IF EXISTS raw_materials_update_branch_isolated ON public.raw_materials;
-- Fail the migration rather than leave the table without the expected guard.
DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
       AND tablename='raw_materials' AND cmd='INSERT'
       AND policyname='auth_insert_raw_materials'
       AND with_check LIKE '%raw_materials.manage%'
       AND with_check LIKE '%user_may_access_branch%')
  OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
       AND tablename='raw_materials' AND cmd='UPDATE'
       AND policyname='auth_update_raw_materials'
       AND with_check LIKE '%raw_materials.manage%'
       AND with_check LIKE '%user_may_access_branch%') THEN
    RAISE EXCEPTION 'RAW_MATERIAL_PERMISSION_POLICIES_MISSING';
  END IF;
END;
$migration$;
