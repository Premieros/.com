-- ERP-002 / candidate only: DO NOT APPLY TO PRODUCTION.
-- Preserve the existing home-branch-only semantics for non-super-admins.
-- Fail closed on missing branch; do not widen access to delegated branches.
-- Guarded replacement of exact reviewed predicates; abort on schema drift.
-- Run only in a rollback-only test transaction on disposable PostgreSQL.
DO $candidate$
DECLARE
  target record;
  original text;
  patched text;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('public.add_inventory_batch(uuid,uuid,uuid,numeric,numeric,text,date,date,text,text)',
     'IF v_user_branch IS NOT NULL AND v_user_branch <> p_branch_id THEN',
     'IF v_user_branch IS NULL OR p_branch_id IS NULL OR v_user_branch IS DISTINCT FROM p_branch_id THEN'),
    ('public.adjust_raw_stock(uuid,uuid,numeric,text)',
     'IF v_user_branch IS NOT NULL AND p_branch_id <> v_user_branch THEN',
     'IF v_user_branch IS NULL OR p_branch_id IS NULL OR p_branch_id IS DISTINCT FROM v_user_branch THEN'),
    ('public.adjust_stock(uuid,numeric,text)',
     'IF v_user_branch IS NOT NULL AND v_inv.branch_id IS NOT NULL AND v_user_branch <> v_inv.branch_id THEN',
     'IF v_user_branch IS NULL OR v_inv.branch_id IS NULL OR v_user_branch IS DISTINCT FROM v_inv.branch_id THEN')
  ) AS t(signature, old_guard, new_guard)
  LOOP
    original := pg_catalog.pg_get_functiondef(target.signature::regprocedure);
    IF original IS NULL OR
       (length(original)-length(replace(original,target.old_guard,''))) <> length(target.old_guard)
       OR position('RETURN jsonb_build_object(''success'', false, ''error'', ''BRANCH_MISMATCH'')' in original)=0 THEN
      RAISE EXCEPTION 'ERP002_CANDIDATE_DRIFT: %', target.signature;
    END IF;
    patched := replace(original,target.old_guard,target.new_guard);
    EXECUTE patched;
  END LOOP;
END
$candidate$;
