-- Read-only candidate for eligible settlement/return selections. No grants
-- or posting rights are introduced; submit rechecks the same invariants under locks.
CREATE FUNCTION public.finance_incoming_cheque_lifecycle_choices(
  p_branch uuid,p_instrument uuid,p_action text,p_after_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' SET timezone='Africa/Cairo' AS $$
DECLARE v private.finance_instruments%ROWTYPE;
  holding uuid;
  bank_id uuid;
  cleared_on date;
  bank_account uuid;
  result jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_branch IS NULL OR p_instrument IS NULL OR p_action IS NULL
    OR p_action NOT IN ('clear','return_cleared')
    OR public.user_may_access_branch(p_branch) IS NOT TRUE
    OR public.can_permission('accounts.view') IS NOT TRUE
    OR public.can_permission('sales.view') IS NOT TRUE
    OR public.can_permission('customers.view') IS NOT TRUE
    OR public.can_permission('accounting.reconciliation.manage') IS NOT TRUE
    OR public.can_permission('accounting.journal.post') IS NOT TRUE
    OR public.can_permission('sales.payment.receive') IS NOT TRUE
  THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  SELECT i.* INTO v FROM private.finance_instruments i
    JOIN public.sales s ON s.id=i.document_id AND s.branch_id=i.branch_id AND s.customer_id=i.party_id
    WHERE i.id=p_instrument AND i.branch_id=p_branch AND i.kind='incoming_cheque'
      AND private.sale_read_visible(s.id,s.branch_id,s.created_at) IS TRUE
      AND private.financial_row_visible(i.id,i.branch_id,i.created_at) IS TRUE
      AND (p_action<>'return_cleared' OR (s.status<>'returned' AND NOT s.is_archived));
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  IF (p_action='clear' AND v.state<>'pending') OR (p_action='return_cleared' AND v.state<>'cleared')
  THEN RAISE EXCEPTION 'INVALID_INSTRUMENT_TRANSITION'; END IF;
  IF p_action='clear' THEN
    SELECT l.account_id INTO STRICT holding FROM public.journal_entries j
      JOIN public.journal_entry_lines l ON l.journal_entry_id=j.id
      JOIN public.chart_of_accounts a ON a.id=l.account_id AND a.branch_id=v.branch_id AND a.is_active AND a.account_type='asset'
      WHERE j.id=v.recognition_journal_id AND j.branch_id=v.branch_id AND j.entry_date<=current_date
        AND j.reference_type='finance_instrument_recognition' AND j.reference_id=v.id AND j.posting_status='POSTED'
        AND l.debit=v.amount AND l.credit=0 AND l.customer_id IS NULL AND l.supplier_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM public.treasury_accounts t WHERE t.account_id=a.id);
  ELSE
    SELECT t.treasury_bank_id,j.entry_date,a.id INTO STRICT bank_id,cleared_on,bank_account
    FROM private.finance_instrument_events x JOIN private.finance_instrument_clearance_targets t ON t.journal_id=x.journal_id
      JOIN public.journal_entries j ON j.id=x.journal_id AND j.branch_id=v.branch_id AND j.reference_id=v.id
        AND j.reference_type='finance_instrument_settlement' AND j.posting_status='POSTED'
      JOIN public.treasury_accounts b ON b.id=t.treasury_bank_id AND b.branch_id=v.branch_id
        AND b.scope='branch' AND b.kind='bank' AND b.account_type='bank' AND b.is_active
        AND b.organization_id=(SELECT br.organization_id FROM public.branches br WHERE br.id=v.branch_id)
      JOIN public.chart_of_accounts a ON a.id=b.account_id AND a.branch_id=v.branch_id AND a.is_active AND a.account_type='asset'
      JOIN public.journal_entry_lines l ON l.journal_entry_id=j.id AND l.account_id=a.id AND l.debit=v.amount AND l.credit=0
      WHERE x.instrument_id=v.id AND x.action='clear';
    IF NOT EXISTS(SELECT 1 FROM public.journal_entries j
      JOIN public.journal_entry_lines l ON l.journal_entry_id=j.id AND l.credit=v.amount AND l.debit=0 AND l.customer_id=v.party_id
      JOIN public.chart_of_accounts a ON a.id=l.account_id AND a.branch_id=v.branch_id AND a.is_active AND a.account_type='asset'
      WHERE j.id=v.recognition_journal_id AND j.reference_id=v.id AND j.branch_id=v.branch_id
        AND j.reference_type='finance_instrument_recognition' AND j.posting_status='POSTED'
        AND a.id<>bank_account AND NOT EXISTS(SELECT 1 FROM public.treasury_accounts b WHERE b.account_id=a.id))
    THEN RAISE EXCEPTION 'HOLDING_ACCOUNT_UNAVAILABLE'; END IF;
  END IF;
  WITH candidates AS (
    SELECT t.id,jsonb_build_object('id',t.id,'branch_id',p_branch,'label',t.account_name) AS item
    FROM public.treasury_accounts t JOIN public.chart_of_accounts a ON a.id=t.account_id AND a.branch_id=t.branch_id
    WHERE p_action='clear' AND t.branch_id=p_branch AND t.is_active AND t.account_type='bank'
      AND t.scope='branch' AND t.kind='bank'
      AND t.organization_id=(SELECT b.organization_id FROM public.branches b WHERE b.id=p_branch)
      AND a.is_active AND a.account_type='asset' AND a.id<>holding
      AND (p_after_id IS NULL OR t.id>p_after_id)
    UNION ALL
    SELECT l.id,jsonb_build_object('id',l.id,'branch_id',p_branch,'label',COALESCE(l.reference,''),
      'statement_date',l.statement_date,'amount',round(l.amount,2)::text) AS item
    FROM public.bank_statement_lines l JOIN public.bank_reconciliations r ON r.id=l.reconciliation_id
    WHERE p_action='return_cleared' AND l.matched_journal_entry_id IS NULL AND l.amount=-v.amount
      AND l.statement_date BETWEEN cleared_on AND current_date AND r.branch_id=p_branch
      AND r.treasury_account_id=bank_id AND r.status='open'
      AND (p_after_id IS NULL OR l.id>p_after_id)
  ), source AS (
    SELECT id,item FROM candidates ORDER BY id LIMIT 21
  ), page AS (
    SELECT id,item FROM source ORDER BY id LIMIT 20
  )
  SELECT jsonb_build_object('branch_id',p_branch,'instrument_id',p_instrument,'action',p_action,
    'has_more',(SELECT count(*)>20 FROM source),
    'next_id',CASE WHEN (SELECT count(*)>20 FROM source) THEN (SELECT id FROM page ORDER BY id DESC LIMIT 1) ELSE NULL END,
    'rows',COALESCE((SELECT jsonb_agg(item ORDER BY id) FROM page),'[]'::jsonb))
    INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.finance_incoming_cheque_lifecycle_choices(uuid,uuid,text,uuid)
FROM public,anon,authenticated,service_role;
