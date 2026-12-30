-- Preserve the guarded organization deletion workflow and clean print dependencies in order.
-- Installation replaces function definitions only; deletion remains an explicit confirmed operation.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
DO $print_catalog$
DECLARE fkh text; trh text;
BEGIN
  SELECT md5(c.fks::text),md5(c.triggers::text) INTO fkh,trh FROM (
WITH relevant AS (SELECT c.oid,n.nspname||'.'||c.relname AS rel FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE (n.nspname='premier_native_print' AND c.relname IN ('routes','exact_station_jobs','tickets','manual_handoffs','portable_mobile_claims','receipt_attempts','portable_jobs','exact_station_branches','kitchen_job_origins')) OR (n.nspname='public' AND c.relname='cloud_print_jobs')), fk AS (SELECT ns.nspname||'.'||cl.relname AS rel,c.conname AS name,tn.nspname||'.'||tc.relname AS target,c.confdeltype AS action,c.convalidated AS validated,pg_get_constraintdef(c.oid,true) AS definition FROM pg_constraint c JOIN pg_class cl ON cl.oid=c.conrelid JOIN pg_namespace ns ON ns.oid=cl.relnamespace JOIN pg_class tc ON tc.oid=c.confrelid JOIN pg_namespace tn ON tn.oid=tc.relnamespace WHERE c.contype='f' AND (c.conrelid IN (SELECT oid FROM relevant) OR c.confrelid IN (SELECT oid FROM relevant))), triggers AS (SELECT r.rel,t.tgname AS name,t.tgenabled AS enabled,pg_get_triggerdef(t.oid,true) AS definition FROM pg_trigger t JOIN relevant r ON r.oid=t.tgrelid WHERE NOT t.tgisinternal), functions AS (SELECT p.oid::regprocedure::text AS signature,md5(pg_get_functiondef(p.oid)) AS defhash,md5(replace(pg_get_functiondef(p.oid),chr(13)||chr(10),chr(10))) AS normalized_hash,p.proacl::text AS acl,p.proowner::regrole::text AS owner FROM pg_proc p WHERE p.oid IN ('private.organization_full_deletion_preflight(uuid)'::regprocedure,'public.super_admin_delete_organization(uuid,text,text)'::regprocedure)) SELECT (SELECT jsonb_agg(to_jsonb(f) ORDER BY rel,name) FROM fk f) AS fks,(SELECT jsonb_agg(to_jsonb(t) ORDER BY rel,name) FROM triggers t) AS triggers,(SELECT jsonb_agg(to_jsonb(f) ORDER BY signature) FROM functions f) AS functions
  ) c;
  IF fkh IS DISTINCT FROM 'fe47b169c3980a525a350067751957b6' OR trh IS DISTINCT FROM '8aed47a2515f552c8ad95e202011b81f' THEN
    RAISE EXCEPTION 'PRINT_PURGE_CATALOG_CHANGED';
  END IF;
END $print_catalog$;
DO $patch$
DECLARE
  p oid := 'private.organization_full_deletion_preflight(uuid)'::regprocedure;
  d oid := 'public.super_admin_delete_organization(uuid,text,text)'::regprocedure;
  before_p text := pg_get_functiondef(p);
  before_d text := pg_get_functiondef(d);
  p_anchor constant text := '  -- Only cross-tenant references block an otherwise complete purge.';
  d_anchor constant text := '  DELETE FROM private.pos_sale_idempotency WHERE branch_id=ANY(v_branches);';
  p_added constant text := $extra$  -- Never let a foreign print derivative be removed or altered by a target purge.
  IF EXISTS (
    SELECT 1 FROM premier_native_print.routes r JOIN public.kitchen_stations s ON s.id=r.kitchen_station_id
      WHERE (r.branch_id=ANY(v_branches)) IS DISTINCT FROM (s.branch_id=ANY(v_branches))
    UNION ALL SELECT 1 FROM premier_native_print.exact_station_jobs r JOIN public.kitchen_stations s ON s.id=r.station_id
      WHERE (r.branch_id=ANY(v_branches)) IS DISTINCT FROM (s.branch_id=ANY(v_branches))
    UNION ALL SELECT 1 FROM premier_native_print.tickets r JOIN public.cloud_print_jobs j ON j.id=r.job_id
      WHERE (r.branch_id=ANY(v_branches)) IS DISTINCT FROM (j.branch_id=ANY(v_branches))
    UNION ALL SELECT 1 FROM premier_native_print.manual_handoffs r JOIN public.cloud_print_jobs j ON j.id=r.job_id
      WHERE (r.branch_id=ANY(v_branches)) IS DISTINCT FROM (j.branch_id=ANY(v_branches))
    UNION ALL SELECT 1 FROM premier_native_print.portable_mobile_claims r JOIN public.cloud_print_jobs j ON j.id=r.job_id
      WHERE (r.branch_id=ANY(v_branches)) IS DISTINCT FROM (j.branch_id=ANY(v_branches))
    UNION ALL SELECT 1 FROM premier_native_print.receipt_attempts r JOIN premier_native_print.manual_handoffs h ON h.job_id=r.manual_job_id
      WHERE (r.branch_id=ANY(v_branches)) IS DISTINCT FROM (h.branch_id=ANY(v_branches))
    UNION ALL SELECT 1 FROM premier_native_print.receipt_attempts r JOIN public.sales s ON s.id=r.sale_id
      WHERE (r.branch_id=ANY(v_branches)) IS DISTINCT FROM (s.branch_id=ANY(v_branches))
    UNION ALL SELECT 1 FROM premier_native_print.portable_jobs r JOIN public.sales s ON s.id=r.sale_id
      WHERE (r.branch_id=ANY(v_branches)) IS DISTINCT FROM (s.branch_id=ANY(v_branches))
    UNION ALL SELECT 1 FROM public.cloud_print_jobs j JOIN public.sales s ON s.id=j.sale_id
      WHERE (j.branch_id=ANY(v_branches)) IS DISTINCT FROM (s.branch_id=ANY(v_branches))
    UNION ALL SELECT 1 FROM public.cloud_print_jobs j JOIN public.approval_requests a ON a.id=j.approval_request_id
      WHERE j.branch_id<>ALL(v_branches) AND a.branch_id=ANY(v_branches)
    UNION ALL SELECT 1 FROM public.cloud_print_jobs j
      WHERE j.branch_id<>ALL(v_branches) AND j.claimed_by_user=ANY(v_users)
    UNION ALL SELECT 1 FROM premier_native_print.kitchen_job_origins o JOIN public.orders r ON r.id=o.order_id
      WHERE (o.branch_id=ANY(v_branches)) IS DISTINCT FROM (r.branch_id=ANY(v_branches))
    UNION ALL SELECT 1 FROM premier_native_print.kitchen_job_origins o JOIN public.cloud_print_jobs j ON o.queue_kind='cloud' AND j.id=o.job_id
      WHERE (o.branch_id=ANY(v_branches)) IS DISTINCT FROM (j.branch_id=ANY(v_branches))
    UNION ALL SELECT 1 FROM premier_native_print.kitchen_job_origins o JOIN premier_native_print.exact_station_jobs j ON o.queue_kind='exact' AND j.id=o.job_id
      WHERE (o.branch_id=ANY(v_branches)) IS DISTINCT FROM (j.branch_id=ANY(v_branches))
  ) THEN
    v_blockers:=v_blockers||jsonb_build_array('CROSS_ORGANIZATION_PRINT_REFERENCE');
  END IF;

$extra$;
  d_added constant text := $extra$
  -- Only within the existing confirmed, locked, atomic organization purge.
  -- Branch-owned derivatives precede their branch/user/sale/station parents.
  DELETE FROM premier_native_print.portable_mobile_claims WHERE branch_id=ANY(v_branches);
  DELETE FROM premier_native_print.receipt_attempts WHERE branch_id=ANY(v_branches);
  DELETE FROM premier_native_print.manual_handoffs WHERE branch_id=ANY(v_branches);
  DELETE FROM premier_native_print.tickets WHERE branch_id=ANY(v_branches);
  DELETE FROM premier_native_print.portable_jobs WHERE branch_id=ANY(v_branches);
  DELETE FROM premier_native_print.exact_station_jobs WHERE branch_id=ANY(v_branches);
  DELETE FROM premier_native_print.exact_station_branches WHERE branch_id=ANY(v_branches);
  DELETE FROM premier_native_print.routes WHERE branch_id=ANY(v_branches);
$extra$;
BEGIN
 IF md5(before_p)<>'ec9ca1310cfd5b04cae7c0b7deeb85bd' OR md5(before_d)<>'817695d766f8fd80cc94a4288cd3591a' OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=p AND proacl::text IS NOT DISTINCT FROM '{postgres=X/postgres}' AND proowner::regrole::text='postgres') OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=d AND proacl::text IS NOT DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}' AND proowner::regrole::text='postgres') THEN RAISE EXCEPTION 'PRINT_PURGE_FINGERPRINT_MISMATCH'; END IF;
 IF (length(before_p)-length(replace(before_p,p_anchor,'')))/length(p_anchor)<>1
 OR (length(before_d)-length(replace(before_d,d_anchor,'')))/length(d_anchor)<>1
 OR position('SUPER_ADMIN_REQUIRED' in before_d)=0
 OR position('ORGANIZATION_NAME_MISMATCH' in before_d)=0
 OR position('app.full_org_purge_branch_ids' in before_d)=0
 THEN RAISE EXCEPTION 'PRINT_PURGE_BASELINE_CHANGED'; END IF;
 EXECUTE replace(before_p,p_anchor,p_added||p_anchor);
 EXECUTE replace(before_d,d_anchor,d_anchor||d_added);
END $patch$;
COMMIT;
