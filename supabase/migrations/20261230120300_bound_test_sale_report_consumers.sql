-- PRIVATE DRAFT: exact prospective consumer migration for one empty case slot.
-- NO enrollment, authority, event, or financial writes on install. Readiness
-- rows are installed only after all exact baseline definitions and anchors
-- match. Live fingerprints are observations; root must verify clean replay.
BEGIN;
CREATE FUNCTION private.resolve_verified_test_sale_closed_window(p_branch uuid,p_day date)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE x private.test_sale_neutralization_event%ROWTYPE; ac private.test_sale_enrollment_case%ROWTYPE; i jsonb;
 st public.business_day_state%ROWTYPE; sh public.shifts%ROWTYPE; bs public.branch_settings%ROWTYPE;
BEGIN
 SELECT * INTO x FROM private.test_sale_neutralization_event WHERE branch_id=p_branch AND business_date=p_day;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF (SELECT count(*) FROM private.test_sale_neutralization_event WHERE branch_id=p_branch AND business_date=p_day)<>1
 THEN RAISE EXCEPTION 'BOUND_TEST_MULTIPLE_EVENTS_UNSUPPORTED'; END IF;
 SELECT * INTO ac FROM private.test_sale_enrollment_case WHERE id=x.case_id;
 i:=ac.source_identity;
 SELECT * INTO st FROM public.business_day_state WHERE branch_id=p_branch;
 SELECT * INTO sh FROM public.shifts WHERE id=x.shift_id AND branch_id=p_branch;
 SELECT * INTO bs FROM public.branch_settings WHERE branch_id=p_branch;
 IF ac.id IS NULL OR st.branch_id IS NULL OR sh.id IS NULL OR bs.branch_id IS NULL
  OR ac.branch_id<>p_branch OR (i->>'shift_id')::uuid<>sh.id OR ac.sale_id<>x.sale_id
  OR (st.business_date,st.started_at,st.updated_at) IS DISTINCT FROM ((i->>'business_date')::date,(i->>'state_started_at')::timestamptz,(i->>'state_updated_at')::timestamptz)
  OR (x.business_date,x.state_started_at) IS DISTINCT FROM (st.business_date,st.started_at)
  OR sh.opened_at IS DISTINCT FROM st.started_at OR sh.status<>'closed' OR sh.closed_at IS NULL OR sh.closed_at<=x.occurred_at
  OR i->'branch_business_settings'->>'mode' IS DISTINCT FROM 'fixed_time'
  OR (i->'branch_business_settings'->>'auto_close')::boolean IS DISTINCT FROM false
  OR (bs.business_day_mode,bs.business_day_start,bs.business_day_end,coalesce(bs.auto_close_shift_at_day_end,false))
    IS DISTINCT FROM (i->'branch_business_settings'->>'mode',(i->'branch_business_settings'->>'start')::time,(i->'branch_business_settings'->>'end')::time,(i->'branch_business_settings'->>'auto_close')::boolean)
  OR EXISTS(SELECT 1 FROM public.shifts z WHERE z.branch_id=p_branch AND z.id<>sh.id
    AND (z.opened_at>=st.started_at OR coalesce(z.closed_at,now())>st.started_at))
  OR EXISTS(SELECT 1 FROM public.daily_closes dc WHERE dc.branch_id=p_branch
    AND (dc.business_date>=st.business_date OR dc.closed_at>=st.started_at))
  OR (SELECT count(*) FROM public.shift_operations o WHERE o.id IN((i->>'original_operation_id')::uuid,(i->>'refund_operation_id')::uuid)
    AND o.shift_id=sh.id AND o.created_at>=st.started_at AND o.created_at<sh.closed_at)<>2
  OR EXISTS(SELECT 1 FROM public.shift_operations o WHERE o.shift_id=sh.id AND o.created_at>=sh.closed_at)
  OR EXISTS(SELECT 1 FROM public.sales s WHERE s.branch_id=p_branch AND s.created_at=sh.closed_at)
  OR EXISTS(SELECT 1 FROM public.expenses e WHERE e.branch_id=p_branch AND e.created_at=sh.closed_at)
  OR EXISTS(SELECT 1 FROM public.purchases p WHERE p.branch_id=p_branch AND p.created_at=sh.closed_at)
  OR EXISTS(SELECT 1 FROM public.inventory_ledger l WHERE l.branch_id=p_branch AND l.created_at=sh.closed_at)
 THEN RAISE EXCEPTION 'BOUND_TEST_CLOSED_SHIFT_EVIDENCE_MISMATCH'; END IF;
 RETURN jsonb_build_object('start_at',st.started_at,'end_at',sh.closed_at,'active_state',false,
   'mode','fixed_time','has_shifts',true,'shift_count',1,'open_shift_count',0,'bound_test_final_shift',sh.id);
END $fn$;
REVOKE ALL ON FUNCTION private.resolve_verified_test_sale_closed_window(uuid,date) FROM PUBLIC,anon,authenticated,service_role;

-- Exact bound-only archival settlement evidence; ordinary shared reader
-- remains unmodified. Returns original recorded cash contribution only
-- when this corrected archived sale belongs to the requested scope.
CREATE FUNCTION private.report_bound_test_sale_settlement_lines(p_sale uuid,p_branch uuid,p_shift uuid,p_day date)
RETURNS TABLE(method text,amount numeric,source text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $bound$
DECLARE x private.test_sale_neutralization_event%ROWTYPE; ac private.test_sale_enrollment_case%ROWTYPE;
 s public.sales%ROWTYPE; so public.shift_operations%ROWTYPE; ro public.shift_operations%ROWTYPE;
BEGIN
 SELECT * INTO x FROM private.test_sale_neutralization_event
 WHERE sale_id=p_sale AND branch_id=p_branch
  AND ((p_shift IS NOT NULL AND p_day IS NULL AND shift_id=p_shift)
    OR (p_shift IS NULL AND p_day IS NOT NULL AND business_date=p_day));
 IF NOT FOUND THEN RETURN QUERY SELECT * FROM private.report_sale_settlement_lines(p_sale); RETURN; END IF;
 SELECT * INTO s FROM public.sales WHERE id=p_sale AND branch_id=p_branch;
 IF NOT FOUND THEN RAISE EXCEPTION 'BOUND_TEST_SALE_SOURCE_MISSING'; END IF;
 IF NOT coalesce(s.is_archived,false) THEN RETURN QUERY SELECT * FROM private.report_sale_settlement_lines(p_sale); RETURN; END IF;
 SELECT * INTO ac FROM private.test_sale_enrollment_case WHERE id=x.case_id;
 SELECT * INTO so FROM public.shift_operations WHERE id=(ac.source_identity->>'original_operation_id')::uuid
  AND shift_id=x.shift_id AND operation_type='sale' AND reference_type='sale' AND reference_id=s.id AND payment_method='cash';
 SELECT * INTO ro FROM public.shift_operations WHERE id=(ac.source_identity->>'refund_operation_id')::uuid
  AND shift_id=x.shift_id AND operation_type='refund' AND reference_type='refund' AND reference_id=s.id AND payment_method='cash';
 IF ac.id IS NULL OR ac.sale_id<>s.id OR ac.branch_id<>p_branch OR so.id IS NULL OR ro.id IS NULL
  OR s.status<>'returned' OR s.payment_method<>'cash' OR s.paid_amount IS DISTINCT FROM s.total
  OR s.total IS DISTINCT FROM 22.80::numeric OR s.refunded_amount IS DISTINCT FROM 20.00::numeric
  OR so.amount IS DISTINCT FROM s.total OR ro.amount IS DISTINCT FROM s.refunded_amount
  OR (so.amount-ro.amount) IS DISTINCT FROM -x.signed_cash
 THEN RAISE EXCEPTION 'BOUND_TEST_ARCHIVE_SOURCE_MISMATCH'; END IF;
 RETURN QUERY SELECT 'cash'::text,round(so.amount-ro.amount,2),'bound_test_original_cash'::text;
END $bound$;
REVOKE ALL ON FUNCTION private.report_bound_test_sale_settlement_lines(uuid,uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE d text; a text; z text; target regprocedure; acl_before aclitem[];
BEGIN
  target:='public._compute_shift_expected_cash(uuid)'::regprocedure;
  IF md5(pg_get_functiondef(target)) IS DISTINCT FROM '57e4e1e57827002632560ff833db224a'
    OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=target) IS DISTINCT FROM 'e6462abe4906a6a1fe5183e2d02ee9cd'
  THEN RAISE EXCEPTION 'TEST_SALE_PREDECESSOR_DRIFT: %',target; END IF;
  target:='public.get_shift_closing_report(uuid)'::regprocedure;
  IF md5(pg_get_functiondef(target)) IS DISTINCT FROM 'c516ea4f1ff0c585aa88e70da5ea02a1'
    OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=target) IS DISTINCT FROM '1d5e16cdc44fcd40e357df4c6bf1b655'
  THEN RAISE EXCEPTION 'TEST_SALE_PREDECESSOR_DRIFT: %',target; END IF;
  target:='private.build_day_closing_report_from_window(uuid,date,jsonb)'::regprocedure;
  IF md5(pg_get_functiondef(target)) IS DISTINCT FROM '06d5657a8dbafd6ad09fddf45dffe75d'
    OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=target) IS DISTINCT FROM '55cd2eac5a7f115aa025511fbf2ac5c3'
  THEN RAISE EXCEPTION 'TEST_SALE_PREDECESSOR_DRIFT: %',target; END IF;
  target:='private.normalize_day_close_cash(jsonb,uuid)'::regprocedure;
  IF md5(pg_get_functiondef(target)) IS DISTINCT FROM 'ecf7f7ffd5470dd28bcbc515848a954a'
    OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=target) IS DISTINCT FROM '10ccdda27cba175e7a79f500b66b3fd1'
  THEN RAISE EXCEPTION 'TEST_SALE_PREDECESSOR_DRIFT: %',target; END IF;
  target:='public._finalize_day_close(uuid,date,uuid)'::regprocedure;
  IF md5(pg_get_functiondef(target)) IS DISTINCT FROM 'fb31a1a023b7d05ce737155e7a7e2ae7'
    OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=target) IS DISTINCT FROM '6b39a4732ce1c5863c58c3c0b4550aee'
  THEN RAISE EXCEPTION 'TEST_SALE_PREDECESSOR_DRIFT: %',target; END IF;
  target:='private.prepare_closed_day_seal(uuid,date,jsonb)'::regprocedure;
  IF md5(pg_get_functiondef(target)) IS DISTINCT FROM '9993d564b407ea6f43afe6cc31cfcd33'
    OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=target) IS DISTINCT FROM '1f4710ad7f156c480c9373d880b2b035'
  THEN RAISE EXCEPTION 'TEST_SALE_PREDECESSOR_DRIFT: %',target; END IF;
  target:='public.day_close(uuid,date)'::regprocedure;
  IF md5(pg_get_functiondef(target)) IS DISTINCT FROM '8dece512722c434e22db0edf1986e9b7'
    OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=target) IS DISTINCT FROM '8d2ee9dfb234c1ff7ca8e398da2a0fc5'
  THEN RAISE EXCEPTION 'TEST_SALE_PREDECESSOR_DRIFT: %',target; END IF;
  target:='public.rollover_business_day(uuid)'::regprocedure;
  IF md5(pg_get_functiondef(target)) IS DISTINCT FROM 'a17133bc9a58e9c07a384fe7ad3fb276'
    OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=target) IS DISTINCT FROM '20ab5f15095d31510b5d9179793225e7'
  THEN RAISE EXCEPTION 'TEST_SALE_PREDECESSOR_DRIFT: %',target; END IF;
  target:='public._compute_shift_expected_cash(uuid)'::regprocedure;
  d:=pg_get_functiondef(target);
  SELECT proacl INTO acl_before FROM pg_proc WHERE oid=target;
  a:=$patchtext$    CROSS JOIN LATERAL private.report_sale_settlement_lines(x.sale_id) st$patchtext$;
  z:=$patchtext$    CROSS JOIN target_shift h
    CROSS JOIN LATERAL private.report_bound_test_sale_settlement_lines(x.sale_id,h.branch_id,h.id,NULL::date) st$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  a:=$patchtext$    -COALESCE(p.amount,0),$patchtext$;
  z:=$patchtext$    -COALESCE(p.amount,0)
    +COALESCE((SELECT sum(x.signed_cash) FROM private.test_sale_neutralization_event x WHERE x.shift_id=s.id AND x.branch_id=s.branch_id),0),$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  EXECUTE d;
  IF pg_get_functiondef(target) IS DISTINCT FROM d OR (SELECT proacl FROM pg_proc WHERE oid=target) IS DISTINCT FROM acl_before
    THEN RAISE EXCEPTION 'TEST_SALE_CONSUMER_INSTALL_MISMATCH: %',target; END IF;
  target:='public.get_shift_closing_report(uuid)'::regprocedure;
  d:=pg_get_functiondef(target);
  SELECT proacl INTO acl_before FROM pg_proc WHERE oid=target;
  a:=$patchtext$  v_recorded_movement jsonb;$patchtext$;
  z:=$patchtext$  v_recorded_movement jsonb;
  v_test_adjustments jsonb;
  v_test_signed_cash numeric;$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  a:=$patchtext$    INTO v_recorded_movement FROM sale_totals s CROSS JOIN refund_totals r;$patchtext$;
  z:=$patchtext$    INTO v_recorded_movement FROM sale_totals s CROSS JOIN refund_totals r;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('event_type','test_neutralization',
     'event_id',x.id,'sale_id',x.sale_id,'signed_cash',x.signed_cash,
     'signed_revenue',x.signed_revenue,'signed_vat',x.signed_vat,
     'occurred_at',x.occurred_at,'actor_id',x.actor_id) ORDER BY x.occurred_at,x.id),'[]'::jsonb),
     COALESCE(sum(x.signed_cash),0)
    INTO v_test_adjustments,v_test_signed_cash
    FROM private.test_sale_neutralization_event x
    WHERE x.branch_id=v_shift.branch_id AND x.shift_id=p_shift_id;
  IF jsonb_array_length(v_test_adjustments)>0 THEN
    v_recorded_movement:=v_recorded_movement||jsonb_build_object(
      'recorded_net_movement_before_test_adjustments',v_recorded_movement->'recorded_net_movement',
      'recorded_net_movement',CASE WHEN jsonb_typeof(v_recorded_movement->'recorded_net_movement')='number'
         THEN round((v_recorded_movement->>'recorded_net_movement')::numeric+v_test_signed_cash,2) END,
      'signed_test_cash_adjustment',v_test_signed_cash,'test_adjustments',v_test_adjustments);
  END IF;
$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  EXECUTE d;
  IF pg_get_functiondef(target) IS DISTINCT FROM d OR (SELECT proacl FROM pg_proc WHERE oid=target) IS DISTINCT FROM acl_before
    THEN RAISE EXCEPTION 'TEST_SALE_CONSUMER_INSTALL_MISMATCH: %',target; END IF;
  target:='private.build_day_closing_report_from_window(uuid,date,jsonb)'::regprocedure;
  d:=pg_get_functiondef(target);
  SELECT proacl INTO acl_before FROM pg_proc WHERE oid=target;
  a:=$patchtext$private.report_sale_settlement_lines(s.id) st$patchtext$;
  z:=$patchtext$private.report_bound_test_sale_settlement_lines(s.id,p_branch_id,NULL::uuid,p_business_date) st$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  a:=$patchtext$private.report_sale_settlement_lines(sr.id) st$patchtext$;
  z:=$patchtext$private.report_bound_test_sale_settlement_lines(sr.id,p_branch_id,NULL::uuid,p_business_date) st$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  a:=$patchtext$  v_active_business_date date;$patchtext$;
  z:=$patchtext$  v_active_business_date date;
  v_test_adjustments jsonb;
  v_test_signed_cash numeric;
  v_test_original_cash numeric;
  v_test_original_net numeric;
  v_test_verified_closed_window jsonb;$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  a:=$patchtext$AND COALESCE(s.is_archived,false)=false$patchtext$;
  z:=$patchtext$AND (COALESCE(s.is_archived,false)=false OR EXISTS(
      SELECT 1 FROM private.test_sale_neutralization_event x
      WHERE x.branch_id=p_branch_id AND x.business_date=p_business_date AND x.sale_id=s.id))$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>2 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  a:=$patchtext$  RETURN jsonb_build_object(
    'success',true,$patchtext$;
  z:=$patchtext$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('event_type','test_neutralization',
     'event_id',x.id,'sale_id',x.sale_id,'signed_cash',x.signed_cash,
     'signed_revenue',x.signed_revenue,'signed_vat',x.signed_vat,
     'occurred_at',x.occurred_at,'actor_id',x.actor_id) ORDER BY x.occurred_at,x.id),'[]'::jsonb),
     COALESCE(sum(x.signed_cash),0)
    INTO v_test_adjustments,v_test_signed_cash
    FROM private.test_sale_neutralization_event x
    WHERE x.branch_id=p_branch_id AND x.business_date=p_business_date
      AND x.occurred_at>=v_start AND (x.occurred_at<v_end OR (v_end_inclusive AND x.occurred_at=v_end));
  IF EXISTS(SELECT 1 FROM private.test_sale_neutralization_event x
    WHERE x.branch_id=p_branch_id AND x.business_date=p_business_date
      AND (x.occurred_at<v_start OR x.occurred_at>v_end OR (NOT v_end_inclusive AND x.occurred_at=v_end)))
  THEN RAISE EXCEPTION 'BOUND_TEST_EVENT_OUTSIDE_WINDOW'; END IF;
  IF EXISTS(SELECT 1 FROM private.test_sale_neutralization_event x
    WHERE x.branch_id=p_branch_id AND x.business_date=p_business_date
      AND x.state_started_at IS DISTINCT FROM v_start)
  THEN RAISE EXCEPTION 'BOUND_TEST_STATE_MISMATCH'; END IF;
  IF jsonb_array_length(v_test_adjustments)>0 THEN
    IF NOT COALESCE((v_window->>'active_state')::boolean,false) THEN
      v_test_verified_closed_window:=private.resolve_verified_test_sale_closed_window(p_branch_id,p_business_date);
      IF v_test_verified_closed_window IS NULL
       OR v_window->>'bound_test_final_shift' IS DISTINCT FROM v_test_verified_closed_window->>'bound_test_final_shift'
       OR v_start IS DISTINCT FROM (v_test_verified_closed_window->>'start_at')::timestamptz
       OR v_end IS DISTINCT FROM (v_test_verified_closed_window->>'end_at')::timestamptz
      THEN RAISE EXCEPTION 'BOUND_TEST_CLOSED_WINDOW_UNVERIFIED'; END IF;
    ELSIF v_active_shift.id IS NULL OR v_active_business_date IS DISTINCT FROM p_business_date THEN
      RAISE EXCEPTION 'BOUND_TEST_SOURCE_WINDOW_REQUIRES_REVIEW';
    END IF;
    IF EXISTS(SELECT 1 FROM private.test_sale_neutralization_event x
         WHERE x.branch_id=p_branch_id AND x.business_date=p_business_date
          AND (x.shift_id<>COALESCE(v_active_shift.id,(v_test_verified_closed_window->>'bound_test_final_shift')::uuid)
            OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_sales) s WHERE s->>'sale_id'=x.sale_id::text)))
    THEN RAISE EXCEPTION 'BOUND_TEST_SOURCE_WINDOW_REQUIRES_REVIEW'; END IF;
    v_test_original_cash:=v_cash_sales;
    v_test_original_net:=v_net_sales;
    v_cash_sales:=v_cash_sales+v_test_signed_cash;
    v_net_sales:=v_net_sales+v_test_signed_cash;
  END IF;

  RETURN jsonb_build_object(
    'success',true,$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  a:=$patchtext$    'cash_purchase_details',v_purchases,'users',v_users
  );$patchtext$;
  z:=$patchtext$    'cash_purchase_details',v_purchases,'users',v_users
  ) || CASE WHEN jsonb_array_length(v_test_adjustments)>0 THEN jsonb_build_object('test_adjustments',v_test_adjustments,'recorded_cash_before_test_adjustments',v_test_original_cash,'recorded_net_before_test_adjustments',v_test_original_net,'signed_test_cash_adjustment',v_test_signed_cash) ELSE '{}'::jsonb END;$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  EXECUTE d;
  IF pg_get_functiondef(target) IS DISTINCT FROM d OR (SELECT proacl FROM pg_proc WHERE oid=target) IS DISTINCT FROM acl_before
    THEN RAISE EXCEPTION 'TEST_SALE_CONSUMER_INSTALL_MISMATCH: %',target; END IF;
  target:='public._finalize_day_close(uuid,date,uuid)'::regprocedure;
  d:=pg_get_functiondef(target);
  SELECT proacl INTO acl_before FROM pg_proc WHERE oid=target;
  a:=$patchtext$  v_mode text;$patchtext$;
  z:=$patchtext$  v_mode text;
  v_test_bound_window jsonb;$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  a:=$patchtext$  PERFORM pg_advisory_xact_lock(
    hashtextextended('day_close:'||p_branch_id::text||':'||p_business_date::text,0)
  );$patchtext$;
  z:=$patchtext$  IF EXISTS(SELECT 1 FROM private.test_sale_neutralization_event x
    WHERE x.branch_id=p_branch_id AND x.business_date=p_business_date) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('auto_business_day_close:'||p_branch_id::text,0));
    PERFORM pg_advisory_xact_lock(hashtextextended('business_day_state:'||p_branch_id::text,0));
    PERFORM 1 FROM public.business_day_state st WHERE st.branch_id=p_branch_id FOR UPDATE;
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('day_close:'||p_branch_id::text||':'||p_business_date::text,0)
  );$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  a:=$patchtext$  v_window := public._resolve_business_day_window(p_branch_id,p_business_date);$patchtext$;
  z:=$patchtext$  v_window := public._resolve_business_day_window(p_branch_id,p_business_date);
  v_test_bound_window:=private.resolve_verified_test_sale_closed_window(p_branch_id,p_business_date);
  IF v_test_bound_window IS NOT NULL THEN v_window:=v_window||v_test_bound_window; END IF;
$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  EXECUTE d;
  IF pg_get_functiondef(target) IS DISTINCT FROM d OR (SELECT proacl FROM pg_proc WHERE oid=target) IS DISTINCT FROM acl_before
    THEN RAISE EXCEPTION 'TEST_SALE_CONSUMER_INSTALL_MISMATCH: %',target; END IF;
  target:='private.prepare_closed_day_seal(uuid,date,jsonb)'::regprocedure;
  d:=pg_get_functiondef(target);
  SELECT proacl INTO acl_before FROM pg_proc WHERE oid=target;
  a:=$patchtext$  WHERE je.branch_id=p_branch_id AND je.entry_date=p_business_date$patchtext$;
  z:=$patchtext$  WHERE je.branch_id=p_branch_id AND (je.entry_date=p_business_date OR EXISTS(
    SELECT 1 FROM private.test_sale_neutralization_event x
    JOIN private.test_sale_enrollment_case ac ON ac.id=x.case_id
    WHERE x.branch_id=p_branch_id AND x.business_date=p_business_date
      AND je.id IN(x.journal_id,(ac.source_identity->>'original_journal_id')::uuid,(ac.source_identity->>'refund_journal_id')::uuid)))$patchtext$;
  IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'TEST_SALE_ANCHOR_DRIFT: %',target; END IF;
  d:=replace(d,a,z);
  EXECUTE d;
  IF pg_get_functiondef(target) IS DISTINCT FROM d OR (SELECT proacl FROM pg_proc WHERE oid=target) IS DISTINCT FROM acl_before
    THEN RAISE EXCEPTION 'TEST_SALE_CONSUMER_INSTALL_MISMATCH: %',target; END IF;
END $patch$;
INSERT INTO private.test_sale_consumer_readiness(function_signature,definition_hash)
SELECT s,md5(pg_get_functiondef(s::regprocedure)) FROM unnest(ARRAY['public._compute_shift_expected_cash(uuid)','public.get_shift_closing_report(uuid)','private.build_day_closing_report_from_window(uuid,date,jsonb)','private.normalize_day_close_cash(jsonb,uuid)','public._finalize_day_close(uuid,date,uuid)','private.prepare_closed_day_seal(uuid,date,jsonb)','public.day_close(uuid,date)','public.rollover_business_day(uuid)','private.resolve_verified_test_sale_closed_window(uuid,date)','private.report_bound_test_sale_settlement_lines(uuid,uuid,uuid,date)']) s;
DO $$ BEGIN IF private.test_sale_consumers_ready() IS DISTINCT FROM true THEN RAISE EXCEPTION 'TEST_SALE_CONSUMERS_NOT_READY'; END IF; END $$;
COMMIT;
-- New exact authority remains empty. Existing ordinary no-event paths must
-- pass native/CI regressions; archive visibility variant and future new-shift
-- before sealing remain additional native gates, not yet live-ready.
