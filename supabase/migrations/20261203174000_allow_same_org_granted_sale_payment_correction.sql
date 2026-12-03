-- Allow an explicitly granted secondary branch for the existing single-tender
-- payment correction. Preserve Premier's native approval and append-only
-- reclassification; no sale, tender, journal, shift or print writer is replaced.
BEGIN;
SET LOCAL lock_timeout = '2s';
DO $migration$
DECLARE
  target constant regprocedure := 'public.change_sale_payment_method(uuid,text,text)'::regprocedure;
  definition text := replace(pg_get_functiondef(target),E'\r\n',E'\n');
  marker constant text := '-- PREMIER_EXPLICIT_PAYMENT_CORRECTION_BRANCH_GRANT';
  old_guard constant text := $old$  if not public.is_pos_admin()
     and v_user_branch is not null
     and v_user_branch<>v_sale.branch_id then
    return jsonb_build_object('success',false,'error','BRANCH_MISMATCH');
  end if;$old$;
  new_guard constant text := $new$  -- PREMIER_EXPLICIT_PAYMENT_CORRECTION_BRANCH_GRANT
  if not public.is_pos_admin() and v_user_branch is distinct from v_sale.branch_id then
    if not public.user_may_access_branch(v_sale.branch_id) or not exists (
      select 1
      from public.user_branch_access a
      join public.branches home on home.id=v_user_branch
      join public.branches granted on granted.id=a.branch_id
      where a.user_id=v_uid and a.branch_id=v_sale.branch_id
        and granted.is_active is true
        and home.organization_id is not null and home.organization_id=granted.organization_id
    ) then
      return jsonb_build_object('success',false,'error','BRANCH_MISMATCH');
    end if;
    if not coalesce(public.can_permission('sales.payment.receive'),false) then
      return jsonb_build_object('success',false,'error','PERMISSION_DENIED','permission','sales.payment.receive');
    end if;
    -- A historic inconsistent sale header cannot authorize reclassifying
    -- multiple persisted tender allocations through a single-method endpoint.
    if exists(select 1 from public.sale_payments sp where sp.sale_id=p_sale_id) then
      return jsonb_build_object('success',false,'error','CURRENT_PAYMENT_METHOD_NOT_RECLASSIFIABLE');
    end if;
  end if;$new$;
BEGIN
  IF strpos(definition,marker)>0 THEN RETURN; END IF;
  IF strpos(definition,'sale_payment_method_change')=0
     OR strpos(definition,'CHANGE_PAYMENT_APPROVAL_CONSUME_FAILED')=0
     OR strpos(definition,'CURRENT_PAYMENT_METHOD_NOT_RECLASSIFIABLE')=0
     OR strpos(definition,'_post_journal_entry')=0
     OR (length(definition)-length(replace(definition,old_guard,'')))<>length(old_guard) THEN
    RAISE EXCEPTION 'PREMIER_PAYMENT_CORRECTION_CONTRACT_DRIFT';
  END IF;
  EXECUTE replace(definition,old_guard,new_guard);
END;
$migration$;
COMMIT;
