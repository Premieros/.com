-- PRIVATE DRAFT: one-case deployment-controlled enrollment only.
-- No financial operation, confirmation RPC, allowlist seed, or data mutation
-- on install beyond empty DDL. Requires reviewed preview-test-sale-residual
-- function. Never install these drafts in production before exact review.
BEGIN;

CREATE TABLE private.test_sale_enrollment_allowlist (
 id uuid PRIMARY KEY,
 release_slot smallint NOT NULL UNIQUE CHECK(release_slot=1),
 org_id uuid NOT NULL, branch_id uuid NOT NULL, sale_id uuid NOT NULL UNIQUE,
 invoice_number text NOT NULL,
 allowed_actor_id uuid NOT NULL,
 reviewed_source_digest text NOT NULL CHECK(reviewed_source_digest ~ '^[0-9a-f]{64}$'),
 reviewed_stock_digest text NOT NULL CHECK(reviewed_stock_digest ~ '^[0-9a-f]{64}$'),
 deployment_approval_ref text NOT NULL UNIQUE CHECK(length(btrim(deployment_approval_ref))>=8),
 issued_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 CHECK(expires_at>issued_at)
);
CREATE TABLE private.test_sale_enrollment_case (
 id uuid PRIMARY KEY,
 release_slot smallint NOT NULL UNIQUE CHECK(release_slot=1),
 allowlist_id uuid NOT NULL UNIQUE REFERENCES private.test_sale_enrollment_allowlist(id),
 request_id uuid NOT NULL UNIQUE,
 org_id uuid NOT NULL, branch_id uuid NOT NULL,sale_id uuid NOT NULL UNIQUE,
 invoice_number text NOT NULL, actor_id uuid NOT NULL,
 source_digest text NOT NULL CHECK(source_digest ~ '^[0-9a-f]{64}$'),
 stock_digest text NOT NULL CHECK(stock_digest ~ '^[0-9a-f]{64}$'),
 source_identity jsonb NOT NULL CHECK(jsonb_typeof(source_identity)='object'),
 approved_at timestamptz NOT NULL,
 test_attestation boolean NOT NULL CHECK(test_attestation),
 no_money_attestation boolean NOT NULL CHECK(no_money_attestation),
 deployment_approval_ref text NOT NULL UNIQUE
);
ALTER TABLE private.test_sale_enrollment_allowlist ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.test_sale_enrollment_case ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.test_sale_enrollment_allowlist,private.test_sale_enrollment_case
 FROM PUBLIC,anon,authenticated,service_role;
-- Case and allowlist are append-only. No UPDATE/DELETE API. Tenant purge
-- lifecycle must be explicitly reviewed before actual enrollment; no new
-- destructive exception is introduced by this draft.
CREATE FUNCTION private.reject_test_sale_enrollment_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $f$
BEGIN RAISE EXCEPTION 'TEST_SALE_APPROVAL_EVIDENCE_IMMUTABLE'; END $f$;
REVOKE ALL ON FUNCTION private.reject_test_sale_enrollment_mutation() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER test_sale_allowlist_immutable BEFORE UPDATE OR DELETE ON private.test_sale_enrollment_allowlist
 FOR EACH ROW EXECUTE FUNCTION private.reject_test_sale_enrollment_mutation();
CREATE TRIGGER test_sale_case_immutable BEFORE UPDATE OR DELETE ON private.test_sale_enrollment_case
 FOR EACH ROW EXECUTE FUNCTION private.reject_test_sale_enrollment_mutation();

-- Private evidence collector: exact read-only preview + frozen canonical IDs.
-- Never exposed to client. No claims of physical cash/test truth in source data.
CREATE FUNCTION private.build_test_sale_enrollment_evidence(p_org uuid,p_branch uuid,p_sale uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
DECLARE
 preview jsonb; s public.sales%ROWTYPE; si public.sale_items%ROWTYPE;
 so public.shift_operations%ROWTYPE; ro public.shift_operations%ROWTYPE;
 sj public.journal_entries%ROWTYPE; rj public.journal_entries%ROWTYPE;
 sh public.shifts%ROWTYPE; st public.business_day_state%ROWTYPE;
 ev public.order_kitchen_inventory_events%ROWTYPE; ap public.accounting_periods%ROWTYPE;
 stock jsonb; evidence jsonb; identity jsonb; stock_hash text; source_hash text;
 cash uuid; rev uuid; vat uuid;
BEGIN
 IF auth.uid() IS NULL OR public.is_super_admin() IS DISTINCT FROM true
  OR NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=auth.uid() AND u.is_active IS TRUE AND u.role='super_admin')
 OR public.can_permission('accounting.reconciliation.manage') IS DISTINCT FROM true
 OR public.user_may_access_branch(p_branch) IS DISTINCT FROM true
 OR public.user_can_access_organization(p_org) IS DISTINCT FROM true
 OR NOT EXISTS(SELECT 1 FROM public.branches WHERE id=p_branch AND organization_id=p_org AND is_active)
 THEN RETURN NULL; END IF;
 preview:=public.preview_test_sale_residual(p_branch,p_sale);
 IF preview->'success' IS DISTINCT FROM 'true'::jsonb
   OR preview->'review_only' IS DISTINCT FROM 'true'::jsonb
   OR preview->'activation_available' IS DISTINCT FROM 'false'::jsonb
   OR preview->'stock_restoration_verified' IS DISTINCT FROM 'true'::jsonb
   OR preview->'active_state_verified' IS DISTINCT FROM 'true'::jsonb
   OR preview->'open_period_verified' IS DISTINCT FROM 'true'::jsonb
 THEN RETURN NULL; END IF;
 SELECT * INTO s FROM public.sales WHERE id=p_sale AND branch_id=p_branch;
 SELECT * INTO si FROM public.sale_items WHERE sale_id=s.id;
 SELECT op.* INTO so FROM public.shift_operations op JOIN public.shifts h ON h.id=op.shift_id
  WHERE h.branch_id=p_branch AND op.reference_id=s.id AND op.operation_type='sale' AND op.reference_type='sale' AND op.payment_method='cash';
 SELECT op.* INTO ro FROM public.shift_operations op JOIN public.shifts h ON h.id=op.shift_id
  WHERE h.branch_id=p_branch AND op.reference_id=s.id AND op.operation_type='refund' AND op.reference_type='refund' AND op.payment_method='cash';
 SELECT * INTO sj FROM public.journal_entries WHERE branch_id=p_branch AND reference_number=s.invoice_number
  AND reference_type='sale' AND reference_id=s.id AND posting_status='POSTED' AND created_at=so.created_at;
 SELECT * INTO rj FROM public.journal_entries WHERE branch_id=p_branch AND reference_number=s.invoice_number
  AND reference_type='refund' AND reference_id IS NULL AND posting_status='POSTED' AND created_at=ro.created_at;
 SELECT * INTO sh FROM public.shifts WHERE id=so.shift_id AND branch_id=p_branch;
 SELECT * INTO st FROM public.business_day_state WHERE branch_id=p_branch;
 SELECT * INTO ev FROM public.order_kitchen_inventory_events WHERE settled_sale_id=s.id;
 SELECT * INTO ap FROM public.accounting_periods WHERE organization_id=p_org
  AND period_start=date_trunc('month',CURRENT_DATE)::date
  AND period_end=(date_trunc('month',CURRENT_DATE)+interval '1 month - 1 day')::date AND status='OPEN';
 IF s.id IS NULL OR si.id IS NULL OR so.id IS NULL OR ro.id IS NULL OR sj.id IS NULL OR rj.id IS NULL
  OR sh.id IS NULL OR st.branch_id IS NULL OR ev.id IS NULL OR ap.id IS NULL
 THEN RETURN NULL; END IF;
 cash:=public.resolve_account_key(p_branch,'cash');rev:=public.resolve_account_key(p_branch,'revenue');vat:=public.resolve_account_key(p_branch,'vat_payable');
 stock:=jsonb_build_object('sale_item',to_jsonb(si),'kitchen_event',to_jsonb(ev),
   'effects',(SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM public.order_kitchen_inventory_effects k WHERE k.event_id=ev.id),
   'ledger',(SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM public.inventory_ledger l
      WHERE (l.reference_type='kitchen_send' AND l.reference_id=ev.id) OR (l.reference_type='sale' AND l.reference_id=s.id)));
 stock_hash:=encode(sha256(convert_to(stock::text,'UTF8')),'hex');
 identity:=jsonb_build_object('org_id',p_org,'branch_id',p_branch,'sale_id',s.id,'invoice_number',s.invoice_number,
   'sale_item_id',si.id,'source_order_item_id',si.source_order_item_id,'kitchen_event_id',ev.id,'warehouse_id',ev.warehouse_id,
   'shift_id',sh.id,'original_operation_id',so.id,'refund_operation_id',ro.id,
   'original_journal_id',sj.id,'refund_journal_id',rj.id,'cash_account_id',cash,'revenue_account_id',rev,'vat_account_id',vat,
   'business_date',st.business_date,'state_started_at',st.started_at,'state_updated_at',st.updated_at,
   'branch_business_settings',(SELECT jsonb_build_object('mode',bs.business_day_mode,'start',bs.business_day_start,
      'end',bs.business_day_end,'auto_close',bs.auto_close_shift_at_day_end) FROM public.branch_settings bs WHERE bs.branch_id=p_branch),
   'original_operation_at',so.created_at,'refund_operation_at',ro.created_at,
   'accounting_period_id',ap.id,'posting_date',CURRENT_DATE);
 evidence:=jsonb_build_object('identity',identity,'sale',to_jsonb(s),'shift',to_jsonb(sh),
   'state',to_jsonb(st),'sale_op',to_jsonb(so),'refund_op',to_jsonb(ro),'original_journal',to_jsonb(sj),'refund_journal',to_jsonb(rj),
   'lines',(SELECT jsonb_agg(to_jsonb(l) ORDER BY l.journal_entry_id,l.id) FROM public.journal_entry_lines l WHERE l.journal_entry_id IN(sj.id,rj.id)),
   'stock_digest',stock_hash,'period',to_jsonb(ap));
 source_hash:=encode(sha256(convert_to(evidence::text,'UTF8')),'hex');
 RETURN jsonb_build_object('source_digest',source_hash,'stock_digest',stock_hash,'identity',identity,'preview',preview);
END $f$;
REVOKE ALL ON FUNCTION private.build_test_sale_enrollment_evidence(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- No sale/branch input. Only server-owned exact one release slot may be reviewed.
CREATE FUNCTION public.review_authorized_test_sale_case(p_branch uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
DECLARE a private.test_sale_enrollment_allowlist%ROWTYPE; c private.test_sale_enrollment_case%ROWTYPE; e jsonb;
BEGIN
 IF auth.uid() IS NULL OR public.is_super_admin() IS DISTINCT FROM true
  OR NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=auth.uid() AND u.is_active IS TRUE AND u.role='super_admin')
  OR public.can_permission('accounting.reconciliation.manage') IS DISTINCT FROM true
  OR p_branch IS NULL OR public.user_may_access_branch(p_branch) IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'error','REVIEW_NOT_AUTHORIZED','activation_available',false); END IF;
 SELECT * INTO a FROM private.test_sale_enrollment_allowlist WHERE release_slot=1 AND allowed_actor_id=auth.uid() AND branch_id=p_branch;
 IF NOT FOUND
  OR public.user_may_access_branch(a.branch_id) IS DISTINCT FROM true OR public.user_can_access_organization(a.org_id) IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'error','NO_AUTHORIZED_CASE','activation_available',false); END IF;
 SELECT * INTO c FROM private.test_sale_enrollment_case WHERE allowlist_id=a.id;
 IF FOUND THEN RETURN jsonb_build_object('success',true,'review_only',true,'enrolled',true,'case_id',c.id,
  'invoice_number',c.invoice_number,'branch_id',c.branch_id,'activation_available',false); END IF;
 IF a.issued_at>now() OR a.expires_at<=now() THEN RETURN jsonb_build_object('success',false,'error','NO_AUTHORIZED_CASE','activation_available',false); END IF;
 IF to_regprocedure('private.test_sale_tenant_lifecycle_ready()') IS NULL THEN RETURN jsonb_build_object('success',false,'error','TENANT_LIFECYCLE_NOT_READY','activation_available',false); END IF;
 IF private.test_sale_tenant_lifecycle_ready() IS DISTINCT FROM true THEN RETURN jsonb_build_object('success',false,'error','TENANT_LIFECYCLE_NOT_READY','activation_available',false); END IF;
 e:=private.build_test_sale_enrollment_evidence(a.org_id,a.branch_id,a.sale_id);
 IF e IS NULL OR e->>'source_digest' IS DISTINCT FROM a.reviewed_source_digest
  OR e->>'stock_digest' IS DISTINCT FROM a.reviewed_stock_digest
  OR e->'identity'->>'invoice_number' IS DISTINCT FROM a.invoice_number
 THEN RETURN jsonb_build_object('success',false,'error','AUTHORIZATION_EVIDENCE_CHANGED','activation_available',false); END IF;
 RETURN jsonb_build_object('success',true,'review_only',true,'enrolled',false,'allowlist_id',a.id,
   'source_digest',a.reviewed_source_digest,'invoice_number',a.invoice_number,'branch_id',a.branch_id,
   'preview',e->'preview','activation_available',false);
END $f$;
REVOKE ALL ON FUNCTION public.review_authorized_test_sale_case(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_authorized_test_sale_case(uuid) TO authenticated;

-- Exact branch availability for existing reconciliation UI; no case data.
CREATE FUNCTION public.has_authorized_test_sale_case(p_branch uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $f$
 SELECT auth.uid() IS NOT NULL AND public.is_super_admin() IS TRUE
  AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=auth.uid() AND u.is_active IS TRUE AND u.role='super_admin')
  AND public.can_permission('accounting.reconciliation.manage') IS TRUE
  AND p_branch IS NOT NULL AND public.user_may_access_branch(p_branch) IS TRUE
  AND EXISTS(SELECT 1 FROM private.test_sale_enrollment_allowlist a
    WHERE a.release_slot=1 AND a.branch_id=p_branch AND a.allowed_actor_id=auth.uid()
      AND public.user_can_access_organization(a.org_id) IS TRUE
      AND ((a.issued_at<=now() AND a.expires_at>now()) OR EXISTS(SELECT 1 FROM private.test_sale_enrollment_case c WHERE c.allowlist_id=a.id)))
$f$;
REVOKE ALL ON FUNCTION public.has_authorized_test_sale_case(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.has_authorized_test_sale_case(uuid) TO authenticated;

-- Native explicit enrollment of ONE already independently authorized case.
-- No journal or financial action. No caller sale/branch/amount/stock input.
CREATE FUNCTION public.enroll_authorized_test_sale_case(
 p_allowlist uuid,p_request uuid,p_source_digest text,p_confirm_invoice text,p_test boolean,p_no_money boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE
 a private.test_sale_enrollment_allowlist%ROWTYPE; c private.test_sale_enrollment_case%ROWTYPE;
 e jsonb; i jsonb; state_row public.business_day_state%ROWTYPE; sh public.shifts%ROWTYPE;
 initial_identity jsonb; case_id uuid; v_period_id uuid; v_event_id uuid;
BEGIN
 IF auth.uid() IS NULL OR public.is_super_admin() IS DISTINCT FROM true
  OR NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=auth.uid() AND u.is_active IS TRUE AND u.role='super_admin')
  OR public.can_permission('accounting.reconciliation.manage') IS DISTINCT FROM true
  OR p_allowlist IS NULL OR p_request IS NULL OR p_test IS DISTINCT FROM true OR p_no_money IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'error','ENROLLMENT_NOT_AUTHORIZED','activation_available',false); END IF;
 SELECT * INTO a FROM private.test_sale_enrollment_allowlist WHERE id=p_allowlist AND release_slot=1 FOR UPDATE;
 IF NOT FOUND OR a.allowed_actor_id IS DISTINCT FROM auth.uid()
  OR public.user_may_access_branch(a.branch_id) IS DISTINCT FROM true OR public.user_can_access_organization(a.org_id) IS DISTINCT FROM true
  OR p_source_digest IS DISTINCT FROM a.reviewed_source_digest OR p_confirm_invoice IS DISTINCT FROM a.invoice_number
 THEN RETURN jsonb_build_object('success',false,'error','NO_AUTHORIZED_CASE','activation_available',false); END IF;
 SELECT * INTO c FROM private.test_sale_enrollment_case WHERE release_slot=1;
 IF FOUND THEN
  IF c.allowlist_id=a.id AND c.request_id=p_request AND c.actor_id=auth.uid() AND c.source_digest=p_source_digest
  THEN RETURN jsonb_build_object('success',true,'enrolled',true,'replay',true,'case_id',c.id,'activation_available',false); END IF;
  RETURN jsonb_build_object('success',false,'error','CASE_ALREADY_ENROLLED','activation_available',false);
 END IF;
 IF a.issued_at>now() OR a.expires_at<=now() THEN RETURN jsonb_build_object('success',false,'error','AUTHORIZATION_EXPIRED','activation_available',false); END IF;
 IF to_regprocedure('private.test_sale_tenant_lifecycle_ready()') IS NULL THEN RETURN jsonb_build_object('success',false,'error','TENANT_LIFECYCLE_NOT_READY','activation_available',false); END IF;
 IF private.test_sale_tenant_lifecycle_ready() IS DISTINCT FROM true THEN RETURN jsonb_build_object('success',false,'error','TENANT_LIFECYCLE_NOT_READY','activation_available',false); END IF;
 e:=private.build_test_sale_enrollment_evidence(a.org_id,a.branch_id,a.sale_id);
 IF e IS NULL OR e->>'source_digest' IS DISTINCT FROM a.reviewed_source_digest OR e->>'stock_digest' IS DISTINCT FROM a.reviewed_stock_digest
 THEN RETURN jsonb_build_object('success',false,'error','AUTHORIZATION_EVIDENCE_CHANGED','activation_available',false); END IF;
 initial_identity:=e->'identity';
 -- Existing canonical closure locks before open shift and source evidence.
 PERFORM pg_advisory_xact_lock(hashtextextended('auto_business_day_close:'||a.branch_id::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('business_day_state:'||a.branch_id::text,0));
 SELECT * INTO state_row FROM public.business_day_state WHERE branch_id=a.branch_id FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','AUTHORIZATION_EVIDENCE_CHANGED','activation_available',false); END IF;
 SELECT * INTO sh FROM public.shifts WHERE id=(initial_identity->>'shift_id')::uuid AND branch_id=a.branch_id AND status='open' FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','AUTHORIZATION_EVIDENCE_CHANGED','activation_available',false); END IF;
 -- Auto-close must still be false per source read-only preview. State/setting
 -- change is detected again after locks. Exact source tables held.
 PERFORM 1 FROM public.branch_settings WHERE branch_id=a.branch_id FOR SHARE;
 PERFORM 1 FROM public.sales WHERE id=a.sale_id AND branch_id=a.branch_id FOR UPDATE;
 PERFORM 1 FROM public.sale_items WHERE sale_id=a.sale_id ORDER BY id FOR UPDATE;
 PERFORM 1 FROM public.shift_operations WHERE id IN((initial_identity->>'original_operation_id')::uuid,(initial_identity->>'refund_operation_id')::uuid) ORDER BY id FOR UPDATE;
 PERFORM 1 FROM public.journal_entries WHERE id IN((initial_identity->>'original_journal_id')::uuid,(initial_identity->>'refund_journal_id')::uuid) ORDER BY id FOR UPDATE;
 PERFORM 1 FROM public.journal_entry_lines WHERE journal_entry_id IN((initial_identity->>'original_journal_id')::uuid,(initial_identity->>'refund_journal_id')::uuid) ORDER BY journal_entry_id,id FOR UPDATE;
 v_event_id:=(initial_identity->>'kitchen_event_id')::uuid;
 PERFORM 1 FROM public.order_kitchen_inventory_events WHERE id=v_event_id AND settled_sale_id=a.sale_id FOR SHARE;
 PERFORM 1 FROM public.order_kitchen_inventory_effects k WHERE k.event_id=v_event_id ORDER BY k.id FOR SHARE;
 PERFORM 1 FROM public.inventory_ledger l WHERE ((l.reference_type='kitchen_send' AND l.reference_id=v_event_id) OR (l.reference_type='sale' AND l.reference_id=a.sale_id)) ORDER BY l.id FOR SHARE;
 v_period_id:=(initial_identity->>'accounting_period_id')::uuid;
 PERFORM 1 FROM public.accounting_periods ap WHERE ap.id=v_period_id AND ap.organization_id=a.org_id AND ap.status='OPEN' AND ap.period_start=date_trunc('month',CURRENT_DATE)::date FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','AUTHORIZATION_EVIDENCE_CHANGED','activation_available',false); END IF;
 e:=private.build_test_sale_enrollment_evidence(a.org_id,a.branch_id,a.sale_id);
 IF e IS NULL OR e->>'source_digest' IS DISTINCT FROM a.reviewed_source_digest
   OR e->>'stock_digest' IS DISTINCT FROM a.reviewed_stock_digest OR e->'identity' IS DISTINCT FROM initial_identity
   OR e->'identity'->>'invoice_number' IS DISTINCT FROM a.invoice_number
   OR a.expires_at<=clock_timestamp() OR private.test_sale_tenant_lifecycle_ready() IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'error','AUTHORIZATION_EVIDENCE_CHANGED','activation_available',false); END IF;
 i:=e->'identity'; case_id:=gen_random_uuid();
 INSERT INTO private.test_sale_enrollment_case(id,release_slot,allowlist_id,request_id,org_id,branch_id,sale_id,invoice_number,actor_id,
   source_digest,stock_digest,source_identity,approved_at,test_attestation,no_money_attestation,deployment_approval_ref)
 VALUES(case_id,1,a.id,p_request,a.org_id,a.branch_id,a.sale_id,a.invoice_number,auth.uid(),a.reviewed_source_digest,a.reviewed_stock_digest,i,
   clock_timestamp(),true,true,a.deployment_approval_ref);
 PERFORM public.log_audit_action(a.branch_id,'test_sale_case_enrolled','test_sale_enrollment_case',case_id,
   jsonb_build_object('release_slot',1,'allowlist_id',a.id,'sale_id',a.sale_id,'source_digest',a.reviewed_source_digest,
    'stock_digest',a.reviewed_stock_digest,'deployment_approval_ref',a.deployment_approval_ref,'activation_available',false));
 RETURN jsonb_build_object('success',true,'enrolled',true,'replay',false,'case_id',case_id,'activation_available',false);
END $f$;
REVOKE ALL ON FUNCTION public.enroll_authorized_test_sale_case(uuid,uuid,text,text,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.enroll_authorized_test_sale_case(uuid,uuid,text,text,boolean,boolean) TO authenticated;
COMMIT;
-- No INSERT into allowlist; only independent reviewed deployment-owned process
-- may provision exact one row after real authorization. No confirmation/posting
-- function. Production rollout blocked until enrollment and lifecycle proof.
