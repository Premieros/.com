-- ERP-002: review candidate, NOT FOR PRODUCTION.
-- Apply only inside a rollback-only disposable database test.
-- Preserve home-branch semantics; deny missing home/document branch.
-- Move the branch guard ahead of status/approval checks, avoiding disclosure
-- of a foreign document's state through those checks. Existing ACLs preserved.
DO $candidate$
DECLARE
  target record;
  original text;
  patched text;
  old_guard text;
  new_guard text;
  marker text;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    ('public._process_refund_single_core(uuid,jsonb,text)','v_sale'),
    ('public.process_purchase_return(uuid,jsonb,text)','v_purchase')
  ) AS t(signature, document_var)
  LOOP
    original := pg_catalog.pg_get_functiondef(target.signature::regprocedure);
    old_guard := '    SELECT branch_id INTO v_user_branch FROM users WHERE id = auth.uid();' || chr(10) ||
      '    IF NOT is_pos_admin() AND v_user_branch IS NOT NULL' || chr(10) ||
      '       AND ' || target.document_var || '.branch_id IS NOT NULL AND v_user_branch <> ' || target.document_var || '.branch_id THEN' || chr(10) ||
      '      RETURN jsonb_build_object(''success'', false, ''error'', ''BRANCH_MISMATCH'');' || chr(10) ||
      '    END IF;';
    new_guard := '    SELECT branch_id INTO v_user_branch FROM public.users WHERE id = auth.uid();' || chr(10) ||
      '    IF auth.uid() IS NULL OR ' || target.document_var || '.branch_id IS NULL OR' || chr(10) ||
      '       (NOT public.is_pos_admin() AND (v_user_branch IS NULL OR v_user_branch IS DISTINCT FROM ' || target.document_var || '.branch_id)) THEN' || chr(10) ||
      '      RETURN jsonb_build_object(''success'', false, ''error'', ''BRANCH_MISMATCH'');' || chr(10) ||
      '    END IF;';
    marker := '    IF ' || target.document_var || '.status = ''returned'' THEN';
    IF original IS NULL OR
       (length(original)-length(replace(original,old_guard,''))) <> length(old_guard) OR
       (length(original)-length(replace(original,marker,''))) <> length(marker) THEN
      RAISE EXCEPTION 'ERP002_RETURN_CANDIDATE_DRIFT: %', target.signature;
    END IF;
    patched := replace(replace(original,old_guard,''),marker,new_guard || chr(10) || chr(10) || marker);
    EXECUTE patched;
  END LOOP;
END
$candidate$;
