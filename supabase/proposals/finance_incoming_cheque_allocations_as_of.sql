-- Isolated candidate for invoice/aging read integration. Not a migration.
-- Receipt reduces the invoice's outstanding allocation; clearance merely changes
-- the holding asset to bank. A return restores the original allocated amount.
-- Use the posted journal entry date, never today's instrument state, to determine
-- whether a cheque was allocated on an earlier reporting date.
CREATE FUNCTION private.finance_incoming_cheque_allocations_as_of(p_branch uuid, p_as_of date)
RETURNS TABLE(document_id uuid, party_id uuid, allocated numeric)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE cutoff date := public.history_clamp_as_of(p_as_of);
BEGIN
  -- Internal-only computation. A branch-visible sales reader may receive it
  -- through the separately checked private adapter; no accounts.view requirement
  -- is added to the existing customer aging reader.
  IF COALESCE(current_setting('role',true),'') <> 'service_role' AND (
    auth.uid() IS NULL OR public.user_may_access_branch(p_branch) IS NOT TRUE
    OR (public.is_platform_admin() IS NOT TRUE AND public.can_permission('sales.view') IS NOT TRUE
      AND public.can_permission('accounts.view') IS NOT TRUE)
  ) THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  RETURN QUERY
    SELECT i.document_id, i.party_id, SUM(i.amount)
    FROM private.finance_instruments i
    JOIN private.finance_instrument_events receive
      ON receive.instrument_id=i.id AND receive.action='receive'
      AND receive.journal_id=i.recognition_journal_id
    JOIN public.journal_entries recognition
      ON recognition.id=receive.journal_id AND recognition.branch_id=i.branch_id
      AND recognition.reference_type='finance_instrument_recognition'
      AND recognition.reference_id=i.id
      AND recognition.posting_status IN ('POSTED','REVERSED')
      AND recognition.entry_date <= cutoff
    WHERE i.branch_id=p_branch AND i.kind='incoming_cheque'
      AND NOT EXISTS (
        SELECT 1 FROM private.finance_instrument_events returned
        JOIN public.journal_entries j ON j.id=returned.journal_id
          AND j.branch_id=i.branch_id AND j.posting_status IN ('POSTED','REVERSED')
        WHERE returned.instrument_id=i.id AND (
          (returned.action='return' AND j.reversal_of=recognition.id)
          OR (returned.action='bank_return' AND j.reference_type='finance_instrument_bank_return'
              AND j.reference_id=i.id)
        ) AND j.entry_date <= cutoff
      )
    GROUP BY i.document_id, i.party_id;
END $$;
REVOKE ALL ON FUNCTION private.finance_incoming_cheque_allocations_as_of(uuid,date)
FROM public,anon,authenticated,service_role;
