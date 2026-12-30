-- PRIVATE DRAFT: bounded confirmation for ONE independently approved and
-- natively enrolled case. No real allowlist/authority/config row or live data.
-- Empty authority and empty consumer readiness make confirmation fail closed.
-- Do not deploy without exact native/browser and deployment review.
BEGIN;

CREATE TABLE private.test_sale_confirmation_authority(
 id uuid PRIMARY KEY,release_slot smallint NOT NULL UNIQUE CHECK(release_slot=1),
 case_id uuid NOT NULL UNIQUE REFERENCES private.test_sale_enrollment_case(id),
 actor_id uuid NOT NULL,source_digest text NOT NULL CHECK(source_digest ~ '^[0-9a-f]{64}$'),
 stock_digest text NOT NULL CHECK(stock_digest ~ '^[0-9a-f]{64}$'),
 deployment_approval_ref text NOT NULL UNIQUE CHECK(length(btrim(deployment_approval_ref))>=8),
 issued_at timestamptz NOT NULL,expires_at timestamptz NOT NULL CHECK(expires_at>issued_at)
);
CREATE TABLE private.test_sale_neutralization_event(
 id uuid PRIMARY KEY,release_slot smallint NOT NULL UNIQUE CHECK(release_slot=1),
 case_id uuid NOT NULL UNIQUE REFERENCES private.test_sale_enrollment_case(id),
 authority_id uuid NOT NULL UNIQUE REFERENCES private.test_sale_confirmation_authority(id),
 sale_id uuid NOT NULL UNIQUE,request_id uuid NOT NULL UNIQUE,source_digest text NOT NULL,stock_digest text NOT NULL,
 org_id uuid NOT NULL,branch_id uuid NOT NULL,shift_id uuid NOT NULL,actor_id uuid NOT NULL,
 business_date date NOT NULL,state_started_at timestamptz NOT NULL,accounting_period_id uuid NOT NULL,entry_date date NOT NULL,
 journal_id uuid NOT NULL UNIQUE,signed_cash numeric(14,2) NOT NULL CHECK(signed_cash=-2.80),
 signed_revenue numeric(14,2) NOT NULL CHECK(signed_revenue=-2.46),signed_vat numeric(14,2) NOT NULL CHECK(signed_vat=-0.34),
 seal_acknowledged boolean NOT NULL CHECK(seal_acknowledged),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE private.test_sale_consumer_readiness(
 function_signature text PRIMARY KEY,definition_hash text NOT NULL CHECK(definition_hash ~ '^[0-9a-f]{32}$')
);
ALTER TABLE private.test_sale_confirmation_authority ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.test_sale_neutralization_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.test_sale_consumer_readiness ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.test_sale_confirmation_authority,private.test_sale_neutralization_event,private.test_sale_consumer_readiness
 FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER test_sale_confirmation_authority_immutable BEFORE UPDATE OR DELETE ON private.test_sale_confirmation_authority
 FOR EACH ROW EXECUTE FUNCTION private.reject_test_sale_enrollment_mutation();
CREATE TRIGGER test_sale_event_immutable BEFORE UPDATE OR DELETE ON private.test_sale_neutralization_event
 FOR EACH ROW EXECUTE FUNCTION private.reject_test_sale_enrollment_mutation();
CREATE TRIGGER test_sale_consumer_readiness_immutable BEFORE UPDATE OR DELETE ON private.test_sale_consumer_readiness
 FOR EACH ROW EXECUTE FUNCTION private.reject_test_sale_enrollment_mutation();

-- Installed only by exact reviewed consumer migration. No public grants,
-- no client flag, and no readiness row in this confirmation draft.
CREATE FUNCTION private.test_sale_consumers_ready() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $f$
 SELECT count(*)=10 AND coalesce(bool_and(
   r.definition_hash IS NOT DISTINCT FROM md5(pg_get_functiondef(to_regprocedure(r.function_signature)))
 ),false) AND count(*) FILTER(WHERE r.function_signature IN(
   'public._compute_shift_expected_cash(uuid)',
   'public.get_shift_closing_report(uuid)',
   'private.build_day_closing_report_from_window(uuid,date,jsonb)',
   'private.normalize_day_close_cash(jsonb,uuid)',
   'public._finalize_day_close(uuid,date,uuid)',
   'private.prepare_closed_day_seal(uuid,date,jsonb)',
   'public.day_close(uuid,date)',
   'public.rollover_business_day(uuid)',
   'private.resolve_verified_test_sale_closed_window(uuid,date)',
   'private.report_bound_test_sale_settlement_lines(uuid,uuid,uuid,date)'
 ))=10
 FROM private.test_sale_consumer_readiness r
$f$;
REVOKE ALL ON FUNCTION private.test_sale_consumers_ready() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.confirm_authorized_test_sale_case(
 p_case uuid,p_request uuid,p_source_digest text,p_confirm_invoice text,p_confirm_phrase text,p_test boolean,p_no_money boolean,p_seal_understood boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE
 c private.test_sale_enrollment_case%ROWTYPE; a private.test_sale_confirmation_authority%ROWTYPE;
 old private.test_sale_neutralization_event%ROWTYPE; st public.business_day_state%ROWTYPE; sh public.shifts%ROWTYPE;
 e jsonb;i jsonb; v_event_id uuid; v_period_id uuid; v_journal_id uuid; v_receipt_id uuid;
 cash uuid; rev uuid; vat uuid; actual_lines jsonb; expected_lines jsonb;
BEGIN
 IF auth.uid() IS NULL OR public.is_super_admin() IS DISTINCT FROM true
  OR NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=auth.uid() AND u.is_active IS TRUE AND u.role='super_admin')
  OR public.can_permission('accounting.reconciliation.manage') IS DISTINCT FROM true
  OR p_case IS NULL OR p_request IS NULL OR p_confirm_phrase IS DISTINCT FROM 'CONFIRM TEST ADJUSTMENT'
  OR p_test IS DISTINCT FROM true OR p_no_money IS DISTINCT FROM true OR p_seal_understood IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'error','CONFIRM_NOT_AUTHORIZED'); END IF;
 SELECT * INTO c FROM private.test_sale_enrollment_case WHERE id=p_case AND release_slot=1;
 IF NOT FOUND OR c.actor_id IS DISTINCT FROM auth.uid()
  OR public.user_may_access_branch(c.branch_id) IS DISTINCT FROM true
  OR public.user_can_access_organization(c.org_id) IS DISTINCT FROM true
  OR p_source_digest IS DISTINCT FROM c.source_digest OR p_confirm_invoice IS DISTINCT FROM c.invoice_number
  OR c.test_attestation IS DISTINCT FROM true OR c.no_money_attestation IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'error','NO_AUTHORIZED_CASE'); END IF;
 SELECT * INTO a FROM private.test_sale_confirmation_authority WHERE release_slot=1 AND case_id=c.id FOR UPDATE;
 IF NOT FOUND OR a.actor_id IS DISTINCT FROM auth.uid() OR a.source_digest IS DISTINCT FROM c.source_digest OR a.stock_digest IS DISTINCT FROM c.stock_digest
 THEN RETURN jsonb_build_object('success',false,'error','NO_CONFIRMATION_AUTHORITY'); END IF;
 SELECT * INTO old FROM private.test_sale_neutralization_event WHERE release_slot=1;
 IF FOUND THEN
  IF old.case_id=c.id AND old.authority_id=a.id AND old.request_id=p_request AND old.source_digest=c.source_digest AND old.actor_id=auth.uid()
  THEN RETURN jsonb_build_object('success',true,'replay',true,'event_id',old.id,'journal_id',old.journal_id); END IF;
  RETURN jsonb_build_object('success',false,'error','CASE_ALREADY_CORRECTED');
 END IF;
 IF a.issued_at>now() OR a.expires_at<=now() THEN RETURN jsonb_build_object('success',false,'error','CONFIRMATION_AUTHORITY_EXPIRED'); END IF;
 IF private.test_sale_consumers_ready() IS DISTINCT FROM true THEN RETURN jsonb_build_object('success',false,'error','CONSUMERS_NOT_READY'); END IF;
 IF to_regprocedure('private.test_sale_lifecycle_ready()') IS NULL THEN RETURN jsonb_build_object('success',false,'error','LIFECYCLE_GUARD_NOT_READY'); END IF;
 IF private.test_sale_lifecycle_ready() IS DISTINCT FROM true THEN RETURN jsonb_build_object('success',false,'error','LIFECYCLE_GUARD_NOT_READY'); END IF;
 IF to_regprocedure('private.test_sale_tenant_lifecycle_ready()') IS NULL THEN RETURN jsonb_build_object('success',false,'error','TENANT_LIFECYCLE_NOT_READY'); END IF;
 IF private.test_sale_tenant_lifecycle_ready() IS DISTINCT FROM true THEN RETURN jsonb_build_object('success',false,'error','TENANT_LIFECYCLE_NOT_READY'); END IF;
 i:=c.source_identity;
 -- Exact same canonical closure/shift/source/period guards previously proved.
 PERFORM pg_advisory_xact_lock(hashtextextended('auto_business_day_close:'||c.branch_id::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('business_day_state:'||c.branch_id::text,0));
 SELECT * INTO st FROM public.business_day_state WHERE branch_id=c.branch_id FOR UPDATE;
 IF NOT FOUND OR st.business_date IS DISTINCT FROM (i->>'business_date')::date
  OR st.started_at IS DISTINCT FROM (i->>'state_started_at')::timestamptz
  OR st.updated_at IS DISTINCT FROM (i->>'state_updated_at')::timestamptz
 THEN RETURN jsonb_build_object('success',false,'error','AUTHORIZATION_EVIDENCE_CHANGED'); END IF;
 SELECT * INTO sh FROM public.shifts WHERE id=(i->>'shift_id')::uuid AND branch_id=c.branch_id AND status='open' FOR UPDATE;
 IF NOT FOUND OR sh.opened_at IS DISTINCT FROM st.started_at THEN RETURN jsonb_build_object('success',false,'error','AUTHORIZATION_EVIDENCE_CHANGED'); END IF;
 PERFORM 1 FROM public.branch_settings WHERE branch_id=c.branch_id FOR SHARE;
 PERFORM 1 FROM public.sales WHERE id=c.sale_id AND branch_id=c.branch_id FOR UPDATE;
 PERFORM 1 FROM public.sale_items WHERE sale_id=c.sale_id ORDER BY id FOR UPDATE;
 PERFORM 1 FROM public.shift_operations WHERE id IN((i->>'original_operation_id')::uuid,(i->>'refund_operation_id')::uuid) ORDER BY id FOR UPDATE;
 PERFORM 1 FROM public.journal_entries WHERE id IN((i->>'original_journal_id')::uuid,(i->>'refund_journal_id')::uuid) ORDER BY id FOR UPDATE;
 PERFORM 1 FROM public.journal_entry_lines WHERE journal_entry_id IN((i->>'original_journal_id')::uuid,(i->>'refund_journal_id')::uuid) ORDER BY journal_entry_id,id FOR UPDATE;
 v_event_id:=(i->>'kitchen_event_id')::uuid;
 PERFORM 1 FROM public.order_kitchen_inventory_events WHERE id=v_event_id AND settled_sale_id=c.sale_id FOR SHARE;
 PERFORM 1 FROM public.order_kitchen_inventory_effects k WHERE k.event_id=v_event_id ORDER BY k.id FOR SHARE;
 PERFORM 1 FROM public.inventory_ledger l WHERE ((l.reference_type='kitchen_send' AND l.reference_id=v_event_id) OR (l.reference_type='sale' AND l.reference_id=c.sale_id)) ORDER BY l.id FOR SHARE;
 v_period_id:=(i->>'accounting_period_id')::uuid;
 PERFORM 1 FROM public.accounting_periods ap WHERE ap.id=v_period_id AND ap.organization_id=c.org_id AND ap.status='OPEN'
  AND ap.period_start=date_trunc('month',CURRENT_DATE)::date AND ap.period_end=(date_trunc('month',CURRENT_DATE)+interval '1 month - 1 day')::date FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','AUTHORIZATION_EVIDENCE_CHANGED'); END IF;
 e:=private.build_test_sale_enrollment_evidence(c.org_id,c.branch_id,c.sale_id);
 IF e IS NULL OR e->>'source_digest' IS DISTINCT FROM c.source_digest OR e->>'stock_digest' IS DISTINCT FROM c.stock_digest
  OR e->'identity' IS DISTINCT FROM i OR a.expires_at<=clock_timestamp()
  OR private.test_sale_consumers_ready() IS DISTINCT FROM true
  OR private.test_sale_lifecycle_ready() IS DISTINCT FROM true OR private.test_sale_tenant_lifecycle_ready() IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'error','AUTHORIZATION_EVIDENCE_CHANGED'); END IF;
 cash:=(i->>'cash_account_id')::uuid;rev:=(i->>'revenue_account_id')::uuid;vat:=(i->>'vat_account_id')::uuid;
 IF cash IS DISTINCT FROM public.resolve_account_key(c.branch_id,'cash') OR rev IS DISTINCT FROM public.resolve_account_key(c.branch_id,'revenue')
  OR vat IS DISTINCT FROM public.resolve_account_key(c.branch_id,'vat_payable')
 THEN RETURN jsonb_build_object('success',false,'error','ACCOUNT_MAPPING_CHANGED'); END IF;

 v_receipt_id:=gen_random_uuid();
 IF EXISTS(SELECT 1 FROM public.journal_entries WHERE reference_type='test_sale_neutralization' AND reference_id=v_receipt_id)
 THEN RAISE EXCEPTION 'UNEXPECTED_CORRECTION_REFERENCE'; END IF;
 v_journal_id:=public._post_journal_entry(c.branch_id,'test_sale_neutralization',v_receipt_id,c.invoice_number,
  'Owner-authorized test-sale residual adjustment; no physical cash or inventory movement',
  jsonb_build_array(jsonb_build_object('account_key','cash','debit',0,'credit',2.8),
   jsonb_build_object('account_key','revenue','debit',2.46,'credit',0),
   jsonb_build_object('account_key','vat_payable','debit',0.34,'credit',0)));
 IF NOT EXISTS(SELECT 1 FROM public.journal_entries WHERE id=v_journal_id AND branch_id=c.branch_id
  AND reference_type='test_sale_neutralization' AND reference_id=v_receipt_id AND reference_number=c.invoice_number
  AND posting_status='POSTED' AND period_id=v_period_id AND entry_date=CURRENT_DATE)
 THEN RAISE EXCEPTION 'CORRECTION_JOURNAL_METADATA_MISMATCH'; END IF;
 SELECT jsonb_agg(jsonb_build_object('account_id',account_id,'debit',debit,'credit',credit) ORDER BY account_id::text)
 INTO actual_lines FROM public.journal_entry_lines WHERE journal_entry_id=v_journal_id;
 SELECT jsonb_agg(x ORDER BY x->>'account_id') INTO expected_lines FROM jsonb_array_elements(
  jsonb_build_array(jsonb_build_object('account_id',cash,'debit',0,'credit',2.8),jsonb_build_object('account_id',rev,'debit',2.46,'credit',0),
   jsonb_build_object('account_id',vat,'debit',0.34,'credit',0))) x;
 IF actual_lines IS DISTINCT FROM expected_lines THEN RAISE EXCEPTION 'CORRECTION_JOURNAL_LINES_MISMATCH'; END IF;
 IF EXISTS(SELECT 1 FROM public.journal_entry_lines WHERE journal_entry_id IN((i->>'original_journal_id')::uuid,(i->>'refund_journal_id')::uuid,v_journal_id)
  GROUP BY account_id HAVING sum(debit-credit)<>0)
 THEN RAISE EXCEPTION 'CORRECTION_RESIDUAL_NOT_ZERO'; END IF;
 INSERT INTO private.test_sale_neutralization_event(id,release_slot,case_id,authority_id,sale_id,request_id,source_digest,stock_digest,org_id,branch_id,shift_id,actor_id,
  business_date,state_started_at,accounting_period_id,entry_date,journal_id,signed_cash,signed_revenue,signed_vat,seal_acknowledged)
 VALUES(v_receipt_id,1,c.id,a.id,c.sale_id,p_request,c.source_digest,c.stock_digest,c.org_id,c.branch_id,sh.id,auth.uid(),st.business_date,st.started_at,
  v_period_id,CURRENT_DATE,v_journal_id,-2.80,-2.46,-0.34,true);
 PERFORM public.log_audit_action(c.branch_id,'test_sale_neutralization','test_sale_neutralization_event',v_receipt_id,
  jsonb_build_object('case_id',c.id,'authority_id',a.id,'sale_id',c.sale_id,'journal_id',v_journal_id,
    'source_digest',c.source_digest,'stock_digest',c.stock_digest,'deployment_approval_ref',a.deployment_approval_ref,
    'customer_payout',0,'inventory_restoration',0,'seal_acknowledged',true));
 RETURN jsonb_build_object('success',true,'replay',false,'event_id',v_receipt_id,'journal_id',v_journal_id,
  'signed_cash',-2.80,'signed_revenue',-2.46,'signed_vat',-0.34,'customer_payout',0,'inventory_restoration',0);
END $f$;
REVOKE ALL ON FUNCTION public.confirm_authorized_test_sale_case(uuid,uuid,text,text,text,boolean,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.confirm_authorized_test_sale_case(uuid,uuid,text,text,text,boolean,boolean,boolean) TO authenticated;
-- Read-only final readiness. No arbitrary sale/case input. No authority row
-- means disabled. Does not create approval, enrollment, or financial event.
CREATE FUNCTION public.review_enrolled_test_sale_confirmation(p_branch uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
DECLARE c private.test_sale_enrollment_case%ROWTYPE; a private.test_sale_confirmation_authority%ROWTYPE;
 x private.test_sale_neutralization_event%ROWTYPE; e jsonb;
BEGIN
 IF auth.uid() IS NULL OR public.is_super_admin() IS DISTINCT FROM true
  OR NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=auth.uid() AND u.is_active IS TRUE AND u.role='super_admin')
  OR public.can_permission('accounting.reconciliation.manage') IS DISTINCT FROM true
  OR p_branch IS NULL OR public.user_may_access_branch(p_branch) IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'activation_available',false,'error','REVIEW_NOT_AUTHORIZED'); END IF;
 SELECT * INTO c FROM private.test_sale_enrollment_case WHERE release_slot=1 AND actor_id=auth.uid() AND branch_id=p_branch;
 IF NOT FOUND OR public.user_may_access_branch(c.branch_id) IS DISTINCT FROM true
  OR public.user_can_access_organization(c.org_id) IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'activation_available',false,'error','NO_AUTHORIZED_CASE'); END IF;
 SELECT * INTO x FROM private.test_sale_neutralization_event WHERE case_id=c.id;
 IF FOUND THEN RETURN jsonb_build_object('success',true,'confirmed',true,'activation_available',false,
   'event_id',x.id,'journal_id',x.journal_id,'invoice_number',c.invoice_number,'branch_id',c.branch_id,'old_day_seal_required',true); END IF;
 SELECT * INTO a FROM private.test_sale_confirmation_authority WHERE case_id=c.id AND release_slot=1 AND actor_id=auth.uid();
 IF NOT FOUND OR a.issued_at>now() OR a.expires_at<=now() OR a.source_digest IS DISTINCT FROM c.source_digest
  OR a.stock_digest IS DISTINCT FROM c.stock_digest
 THEN RETURN jsonb_build_object('success',false,'activation_available',false,'error','NO_CONFIRMATION_AUTHORITY'); END IF;
 IF private.test_sale_consumers_ready() IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'activation_available',false,'error','CONSUMERS_NOT_READY'); END IF;
 IF to_regprocedure('private.test_sale_lifecycle_ready()') IS NULL
 THEN RETURN jsonb_build_object('success',false,'activation_available',false,'error','LIFECYCLE_GUARD_NOT_READY'); END IF;
 IF private.test_sale_lifecycle_ready() IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'activation_available',false,'error','LIFECYCLE_GUARD_NOT_READY'); END IF;
 IF to_regprocedure('private.test_sale_tenant_lifecycle_ready()') IS NULL THEN RETURN jsonb_build_object('success',false,'activation_available',false,'error','TENANT_LIFECYCLE_NOT_READY'); END IF;
 IF private.test_sale_tenant_lifecycle_ready() IS DISTINCT FROM true THEN RETURN jsonb_build_object('success',false,'activation_available',false,'error','TENANT_LIFECYCLE_NOT_READY'); END IF;
 e:=private.build_test_sale_enrollment_evidence(c.org_id,c.branch_id,c.sale_id);
 IF e IS NULL OR e->>'source_digest' IS DISTINCT FROM c.source_digest OR e->>'stock_digest' IS DISTINCT FROM c.stock_digest OR e->'identity' IS DISTINCT FROM c.source_identity
 THEN RETURN jsonb_build_object('success',false,'activation_available',false,'error','AUTHORIZATION_EVIDENCE_CHANGED'); END IF;
 RETURN jsonb_build_object('success',true,'enrolled',true,'activation_available',true,'case_id',c.id,
   'invoice_number',c.invoice_number,'source_digest',c.source_digest,'branch_id',c.branch_id,
   'authoritative_business_date',c.source_identity->>'business_date','old_day_seal_required',true,
   'residual_cash',2.80,'residual_revenue',2.46,'residual_vat',0.34);
END $f$;
REVOKE ALL ON FUNCTION public.review_enrolled_test_sale_confirmation(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_enrolled_test_sale_confirmation(uuid) TO authenticated;
COMMIT;
-- No authority row, no readiness row, no event. This draft cannot confirm
-- anything until separately deployed exact reviewed consumers and separately
-- independently authorized exact case; no direct table client write path.
