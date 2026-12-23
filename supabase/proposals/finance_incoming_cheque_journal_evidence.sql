-- Candidate only. Fresh, read-only evidence for a protected incoming cheque
-- attempt. Do not expose the private attempt, instrument or event tables.
CREATE FUNCTION public.finance_incoming_cheque_journal_evidence(
  p_operation uuid,p_actor uuid,p_branch uuid,p_instrument uuid,p_action text,p_journal uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE expected_event text;
  expected_state text;
  proof jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_actor IS DISTINCT FROM auth.uid()
    OR p_branch IS NULL OR public.user_may_access_branch(p_branch) IS NOT TRUE
    OR public.can_permission('accounts.view') IS NOT TRUE
    OR public.can_permission('sales.view') IS NOT TRUE
    OR public.can_permission('customers.view') IS NOT TRUE
    OR public.can_permission('accounting.reconciliation.manage') IS NOT TRUE
    OR public.can_permission('accounting.journal.post') IS NOT TRUE
    OR public.can_permission('sales.payment.receive') IS NOT TRUE
    OR p_operation IS NULL OR p_instrument IS NULL OR p_journal IS NULL
    OR p_operation=p_instrument OR p_action IS NULL
    OR p_action NOT IN ('receive','clear','return_pending','return_cleared')
  THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;

  expected_event:=CASE p_action WHEN 'receive' THEN 'receive' WHEN 'clear' THEN 'clear'
    WHEN 'return_pending' THEN 'return' ELSE 'bank_return' END;
  expected_state:=CASE p_action WHEN 'receive' THEN 'pending' WHEN 'clear' THEN 'cleared' ELSE 'returned' END;
  SELECT jsonb_build_object('journal_id',j.id,'operation_id',a.operation_id,
    'actor_id',a.actor_id,'branch_id',a.branch_id,'instrument_id',i.id,
    'action',a.action,'state',e.state_after,'posted',true)
  INTO proof
  FROM private.finance_incoming_cheque_attempts a
  JOIN private.finance_instruments i ON i.id=a.instrument_id AND i.branch_id=a.branch_id
  JOIN public.sales s ON s.id=i.document_id AND s.branch_id=i.branch_id AND s.customer_id=i.party_id
  JOIN private.finance_instrument_events e ON e.instrument_id=i.id AND e.request_id=a.operation_id
    AND e.actor_id=a.actor_id AND e.action=expected_event AND e.state_after=expected_state
  JOIN public.journal_entries j ON j.id=e.journal_id AND j.branch_id=a.branch_id
  WHERE a.operation_id=p_operation AND a.actor_id=p_actor AND a.branch_id=p_branch
    AND a.instrument_id=p_instrument AND a.action=p_action AND i.kind='incoming_cheque'
    AND a.outcome->>'status'='posted' AND a.outcome->>'journal_id'=p_journal::text
    AND a.outcome->>'state'=expected_state AND j.id=p_journal AND j.posting_status='POSTED'
    AND private.sale_read_visible(s.id,s.branch_id,s.created_at) IS TRUE
    AND private.financial_row_visible(i.id,i.branch_id,i.created_at) IS TRUE
    AND ((p_action='receive' AND j.reference_type='finance_instrument_recognition' AND j.reference_id=i.id
          AND j.reversal_of IS NULL AND i.recognition_journal_id=j.id)
      OR (p_action='clear' AND j.reference_type='finance_instrument_settlement' AND j.reference_id=i.id
          AND j.reversal_of IS NULL)
      OR (p_action='return_pending' AND j.reference_type='journal_reversal' AND j.reversal_of=i.recognition_journal_id)
      OR (p_action='return_cleared' AND j.reference_type='finance_instrument_bank_return' AND j.reference_id=i.id
          AND j.reversal_of IS NULL))
    AND EXISTS(SELECT 1 FROM public.journal_entry_lines l WHERE l.journal_entry_id=j.id
      GROUP BY l.journal_entry_id HAVING sum(l.debit)=i.amount AND sum(l.credit)=i.amount AND count(*)>=2);
  IF proof IS NULL THEN RAISE EXCEPTION 'JOURNAL_EVIDENCE_NOT_FOUND'; END IF;
  RETURN proof;
END $$;
REVOKE ALL ON FUNCTION public.finance_incoming_cheque_journal_evidence(uuid,uuid,uuid,uuid,text,uuid)
FROM public,anon,authenticated,service_role;
