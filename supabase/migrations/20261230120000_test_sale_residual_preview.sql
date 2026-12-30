-- PRIVATE DRAFT SOURCE. Read-only preview only; no installation/production use
-- until exact native tests and review. No case enrollment, no confirm RPC,
-- no journal/shift/stock writes, no direct table grants, no real target IDs.
BEGIN;
CREATE OR REPLACE FUNCTION public.preview_test_sale_residual(p_branch uuid,p_sale uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
DECLARE
 b public.branches%ROWTYPE; s public.sales%ROWTYPE; si public.sale_items%ROWTYPE;
 so public.shift_operations%ROWTYPE; ro public.shift_operations%ROWTYPE;
 sj public.journal_entries%ROWTYPE; rj public.journal_entries%ROWTYPE;
 sh public.shifts%ROWTYPE; st public.business_day_state%ROWTYPE;
 bs public.branch_settings%ROWTYPE; ev public.order_kitchen_inventory_events%ROWTYPE;
 cash uuid; rev uuid; vat uuid; source_ok boolean:=false; state_ok boolean:=false;
 period_ok boolean:=false; shift_date date; reason text;
BEGIN
 -- This is finance evidence, never an authorization/activation API.
 IF auth.uid() IS NULL OR public.is_super_admin() IS DISTINCT FROM true
  OR NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=auth.uid() AND u.is_active IS TRUE AND u.role='super_admin')
   OR public.can_permission('accounting.reconciliation.manage') IS DISTINCT FROM true
   OR p_branch IS NULL OR p_sale IS NULL
   OR public.user_may_access_branch(p_branch) IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'error','PREVIEW_NOT_AUTHORIZED','activation_available',false); END IF;
 SELECT * INTO b FROM public.branches WHERE id=p_branch AND is_active=true;
 IF NOT FOUND OR b.organization_id IS NULL OR public.user_can_access_organization(b.organization_id) IS DISTINCT FROM true
 THEN RETURN jsonb_build_object('success',false,'error','PREVIEW_NOT_AUTHORIZED','activation_available',false); END IF;
 SELECT * INTO s FROM public.sales WHERE id=p_sale AND branch_id=b.id;
 IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','PREVIEW_NOT_AVAILABLE','activation_available',false); END IF;
 -- Narrow observed shape only. No client assertion of test/no physical money
 -- is accepted. Other shapes and arbitrary data are never returned.
 IF s.customer_id IS NOT NULL OR s.status<>'returned' OR coalesce(s.is_archived,false)
  OR s.payment_method<>'cash' OR s.paid_amount IS DISTINCT FROM s.total
  OR s.total IS DISTINCT FROM 22.80::numeric OR s.tax_amount IS DISTINCT FROM 2.80::numeric
  OR s.refunded_amount IS DISTINCT FROM 20.00::numeric OR coalesce(s.delivery_fee_amount,0)<>0
  OR EXISTS(SELECT 1 FROM public.sale_payments sp WHERE sp.sale_id=s.id)
  OR (SELECT count(*) FROM public.sale_items WHERE sale_id=s.id)<>1
 THEN RETURN jsonb_build_object('success',false,'error','PREVIEW_SHAPE_UNSUPPORTED','activation_available',false); END IF;
 SELECT * INTO si FROM public.sale_items WHERE sale_id=s.id;
 IF si.quantity<=0 OR si.refunded_quantity IS DISTINCT FROM si.quantity OR si.source_order_item_id IS NULL
 THEN RETURN jsonb_build_object('success',false,'error','PREVIEW_SOURCE_UNVERIFIED','activation_available',false); END IF;
 IF (SELECT count(*) FROM public.shift_operations op JOIN public.shifts h ON h.id=op.shift_id
    WHERE h.branch_id=b.id AND op.reference_id=s.id AND op.operation_type IN('sale','refund'))<>2
 THEN RETURN jsonb_build_object('success',false,'error','PREVIEW_SOURCE_UNVERIFIED','activation_available',false); END IF;
 SELECT op.* INTO so FROM public.shift_operations op JOIN public.shifts h ON h.id=op.shift_id
 WHERE h.branch_id=b.id AND op.reference_id=s.id AND op.operation_type='sale' AND op.reference_type='sale' AND op.payment_method='cash';
 SELECT op.* INTO ro FROM public.shift_operations op JOIN public.shifts h ON h.id=op.shift_id
 WHERE h.branch_id=b.id AND op.reference_id=s.id AND op.operation_type='refund' AND op.reference_type='refund' AND op.payment_method='cash';
 IF so.id IS NULL OR ro.id IS NULL OR so.shift_id IS DISTINCT FROM ro.shift_id
  OR so.amount IS DISTINCT FROM s.total OR ro.amount IS DISTINCT FROM s.refunded_amount
  OR ro.created_at<so.created_at
 THEN RETURN jsonb_build_object('success',false,'error','PREVIEW_SOURCE_UNVERIFIED','activation_available',false); END IF;
 SELECT * INTO sh FROM public.shifts WHERE id=so.shift_id AND branch_id=b.id;
 IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','PREVIEW_SOURCE_UNVERIFIED','activation_available',false); END IF;

 IF (SELECT count(*) FROM public.journal_entries WHERE branch_id=b.id AND reference_number=s.invoice_number
     AND reference_type IN('sale','refund'))<>2
 THEN RETURN jsonb_build_object('success',false,'error','PREVIEW_SOURCE_UNVERIFIED','activation_available',false); END IF;
 SELECT * INTO sj FROM public.journal_entries WHERE branch_id=b.id AND reference_number=s.invoice_number AND reference_type='sale'
   AND reference_id=s.id AND posting_status='POSTED' AND created_at=so.created_at;
 SELECT * INTO rj FROM public.journal_entries WHERE branch_id=b.id AND reference_number=s.invoice_number AND reference_type='refund'
   AND reference_id IS NULL AND posting_status='POSTED' AND created_at=ro.created_at;
 IF sj.id IS NULL OR rj.id IS NULL OR EXISTS(SELECT 1 FROM public.journal_entries j WHERE
    j.reversal_of IN(sj.id,rj.id) OR (j.reference_id IN(sj.id,rj.id) AND j.id NOT IN(sj.id,rj.id)))
 THEN RETURN jsonb_build_object('success',false,'error','PREVIEW_SOURCE_UNVERIFIED','activation_available',false); END IF;
 cash:=public.resolve_account_key(b.id,'cash');
 rev:=public.resolve_account_key(b.id,'revenue');
 vat:=public.resolve_account_key(b.id,'vat_payable');
 IF cash IS NULL OR rev IS NULL OR vat IS NULL OR cash=rev OR cash=vat OR rev=vat
  OR (SELECT count(*) FROM public.journal_entry_lines WHERE journal_entry_id=sj.id)<>3
  OR (SELECT count(*) FROM public.journal_entry_lines WHERE journal_entry_id=rj.id)<>3
  OR EXISTS(SELECT 1 FROM public.journal_entry_lines l WHERE l.journal_entry_id IN(sj.id,rj.id)
    AND (l.account_id NOT IN(cash,rev,vat) OR l.customer_id IS NOT NULL OR l.supplier_id IS NOT NULL
      OR l.debit IS NULL OR l.credit IS NULL OR l.debit<0 OR l.credit<0))
  OR NOT EXISTS(SELECT 1 FROM public.journal_entry_lines WHERE journal_entry_id=sj.id AND account_id=cash AND debit=22.80 AND credit=0)
  OR NOT EXISTS(SELECT 1 FROM public.journal_entry_lines WHERE journal_entry_id=sj.id AND account_id=rev AND debit=0 AND credit=20.00)
  OR NOT EXISTS(SELECT 1 FROM public.journal_entry_lines WHERE journal_entry_id=sj.id AND account_id=vat AND debit=0 AND credit=2.80)
  OR NOT EXISTS(SELECT 1 FROM public.journal_entry_lines WHERE journal_entry_id=rj.id AND account_id=cash AND debit=0 AND credit=20.00)
  OR NOT EXISTS(SELECT 1 FROM public.journal_entry_lines WHERE journal_entry_id=rj.id AND account_id=rev AND debit=17.54 AND credit=0)
  OR NOT EXISTS(SELECT 1 FROM public.journal_entry_lines WHERE journal_entry_id=rj.id AND account_id=vat AND debit=2.46 AND credit=0)
 THEN RETURN jsonb_build_object('success',false,'error','PREVIEW_ACCOUNT_EVIDENCE_UNVERIFIED','activation_available',false); END IF;

 -- Read-only native stock provenance: no current recipe/batch balance guess.
 IF (SELECT count(*) FROM public.order_kitchen_inventory_events WHERE settled_sale_id=s.id)=1 THEN
  SELECT * INTO ev FROM public.order_kitchen_inventory_events WHERE settled_sale_id=s.id;
  IF ev.branch_id=b.id AND ev.order_item_id=si.source_order_item_id AND ev.warehouse_id IS NOT NULL
    AND ev.voided_quantity=0 AND ev.sent_quantity=si.quantity AND ev.total_cost=0
    AND coalesce(ev.snapshot_version,1)>=2 AND jsonb_typeof(ev.component_snapshot)='array'
  THEN
   IF jsonb_array_length(ev.component_snapshot)>0
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(ev.component_snapshot) j
      WHERE nullif(j->>'raw_material_id','') IS NULL OR (j->>'quantity')::numeric<=0)
    AND EXISTS(SELECT 1 FROM public.order_kitchen_inventory_effects e WHERE e.event_id=ev.id)
    AND NOT EXISTS(SELECT 1 FROM public.order_kitchen_inventory_effects e WHERE e.event_id=ev.id
      AND (e.branch_id<>b.id OR e.warehouse_id<>ev.warehouse_id OR e.target_type<>'raw_material' OR e.quantity<=0 OR e.total_cost<>0))
    AND NOT EXISTS(SELECT 1 FROM public.inventory_ledger l WHERE
      ((l.reference_type='kitchen_send' AND l.reference_id=ev.id) OR (l.reference_type='sale' AND l.reference_id=s.id)
       OR (l.reference_type='refund' AND l.reference_id=s.id))
      AND (l.branch_id IS DISTINCT FROM b.id OR l.warehouse_id IS DISTINCT FROM ev.warehouse_id
        OR l.raw_material_id IS NULL OR l.product_id IS NOT NULL OR l.unit_cost IS DISTINCT FROM 0::numeric
        OR l.total_cost IS DISTINCT FROM 0::numeric OR NOT (
          (l.reference_type='kitchen_send' AND l.reference_id=ev.id AND l.entry_type='kitchen_send' AND l.quantity<0)
           OR (l.reference_type='sale' AND l.reference_id=s.id AND l.entry_type='refund' AND l.quantity>0))))
    AND NOT EXISTS(SELECT 1 FROM public.inventory_unit_entries u WHERE
      (u.reference_type='kitchen_send' AND u.reference_id=ev.id) OR (u.reference_type='sale' AND u.reference_id=s.id))
    AND NOT EXISTS(
      WITH snap AS (SELECT (j->>'raw_material_id')::uuid id,sum((j->>'quantity')::numeric) qty FROM jsonb_array_elements(ev.component_snapshot) j GROUP BY 1),
      effects AS (SELECT target_id id,sum(quantity) qty FROM public.order_kitchen_inventory_effects WHERE event_id=ev.id GROUP BY 1),
      deductions AS (SELECT raw_material_id id,-sum(quantity) qty FROM public.inventory_ledger WHERE reference_type='kitchen_send' AND reference_id=ev.id GROUP BY 1),
      refunds AS (SELECT raw_material_id id,sum(quantity) qty FROM public.inventory_ledger WHERE reference_type='sale' AND reference_id=s.id GROUP BY 1),
      keys AS (SELECT id FROM snap UNION SELECT id FROM effects UNION SELECT id FROM deductions UNION SELECT id FROM refunds)
      SELECT 1 FROM keys k LEFT JOIN snap a USING(id) LEFT JOIN effects e USING(id)
      LEFT JOIN deductions d USING(id) LEFT JOIN refunds r USING(id)
      WHERE a.qty IS NULL OR e.qty IS NULL OR d.qty IS NULL OR r.qty IS NULL OR a.qty<>e.qty OR a.qty<>d.qty OR a.qty<>r.qty
    ) THEN source_ok:=true; END IF;
  END IF;
 END IF;

 -- Read persisted state only: never call _ensure_business_day_state or
 -- _resolve_business_day_window (both may initialize/reset state).
 SELECT * INTO st FROM public.business_day_state WHERE branch_id=b.id;
 SELECT * INTO bs FROM public.branch_settings WHERE branch_id=b.id;
 IF st.branch_id IS NOT NULL AND bs.branch_id IS NOT NULL AND bs.business_day_mode='fixed_time' THEN
  shift_date:=(sh.opened_at AT TIME ZONE 'Africa/Cairo')::date;
  IF (sh.opened_at AT TIME ZONE 'Africa/Cairo')::time<coalesce(bs.business_day_start,'00:00'::time) THEN shift_date:=shift_date-1; END IF;
  state_ok:=sh.status='open' AND st.business_date=shift_date
    AND st.started_at=sh.opened_at AND NOT coalesce(bs.auto_close_shift_at_day_end,false)
    AND so.created_at>=st.started_at AND ro.created_at<=now()
    AND (SELECT count(*) FROM public.shifts WHERE branch_id=b.id AND status='open')=1
    AND NOT EXISTS(SELECT 1 FROM public.daily_closes WHERE branch_id=b.id
      AND (business_date>=st.business_date OR closed_at>=st.started_at));
 END IF;
 period_ok:=(SELECT count(*) FROM public.accounting_periods ap WHERE ap.organization_id=b.organization_id
   AND ap.period_start=date_trunc('month',CURRENT_DATE)::date AND ap.period_end=(date_trunc('month',CURRENT_DATE)+interval '1 month - 1 day')::date
   AND ap.status='OPEN')=1;
 reason:=CASE WHEN NOT source_ok THEN 'STOCK_EVIDENCE_UNVERIFIED'
   WHEN NOT state_ok THEN 'ACTIVE_STATE_UNVERIFIED' WHEN NOT period_ok THEN 'OPEN_PERIOD_UNVERIFIED'
   ELSE 'NATIVE_CASE_APPROVAL_NOT_ENROLLED' END;
 RETURN jsonb_build_object('success',true,'review_only',true,'activation_available',false,
   'invoice_number',s.invoice_number,'branch_name',b.name,
   'recorded_sale_total',22.80,'recorded_refund',20.00,'recorded_original_vat',2.80,
   'recorded_refund_journal_vat',2.46,'residual_cash',2.80,'residual_revenue',2.46,'residual_vat',0.34,
   'stock_restoration_verified',source_ok,'active_state_verified',state_ok,
   'authoritative_business_date',CASE WHEN state_ok THEN st.business_date END,
   'posting_date_if_later_approved',CURRENT_DATE,'open_period_verified',period_ok,
   'customer_payout',0,'inventory_restoration',0,
   'test_status_verified',false,'no_money_verified',false,'approval_status','not_enrolled','reason',reason);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_parameter_value THEN
 RETURN jsonb_build_object('success',false,'error','PREVIEW_SOURCE_UNVERIFIED','activation_available',false);
END $f$;
REVOKE ALL ON FUNCTION public.preview_test_sale_residual(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.preview_test_sale_residual(uuid,uuid) TO authenticated;
COMMIT;
