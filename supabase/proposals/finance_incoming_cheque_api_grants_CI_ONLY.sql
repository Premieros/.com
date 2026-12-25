-- Proposal, not a canonical migration. Disposable CI only until approved.
-- Exactly the eight session-scoped RPCs used by the candidate runtime.
-- The private adapter is required by existing SECURITY INVOKER AR readers;
-- private must remain outside PostgREST db-schemas. Never expose private.
REVOKE EXECUTE ON FUNCTION public.finance_incoming_cheque_record(uuid,uuid,uuid,text,uuid,uuid,numeric,date,date)
  FROM public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.finance_incoming_cheque_pilot_state(uuid),
  public.finance_incoming_cheque_list(uuid,date,uuid),
  public.finance_incoming_cheque_customers(uuid,uuid),
  public.finance_incoming_cheque_collectible_invoices(uuid,uuid,timestamptz,uuid),
  public.finance_incoming_cheque_lifecycle_choices(uuid,uuid,text,uuid),
  public.finance_incoming_cheque_sale_positions(uuid,uuid[]),
  public.finance_incoming_cheque_attempt(uuid,uuid,uuid,uuid,text,text,jsonb),
  public.finance_incoming_cheque_journal_evidence(uuid,uuid,uuid,uuid,text,uuid)
TO authenticated;
GRANT EXECUTE ON FUNCTION private.finance_incoming_cheque_visible_allocations(uuid,date)
TO authenticated, service_role;
