-- Emergency API disablement proposal. Stops new client lifecycle calls.
-- Do NOT drop tables, delete journals, roll back data, or revoke the read
-- adapter: existing canonical AR readers must still include posted cheques.
REVOKE EXECUTE ON FUNCTION
  public.finance_incoming_cheque_pilot_state(uuid),
  public.finance_incoming_cheque_list(uuid,date,uuid),
  public.finance_incoming_cheque_customers(uuid,uuid),
  public.finance_incoming_cheque_collectible_invoices(uuid,uuid,timestamptz,uuid),
  public.finance_incoming_cheque_lifecycle_choices(uuid,uuid,text,uuid),
  public.finance_incoming_cheque_sale_positions(uuid,uuid[]),
  public.finance_incoming_cheque_attempt(uuid,uuid,uuid,uuid,text,text,jsonb),
  public.finance_incoming_cheque_journal_evidence(uuid,uuid,uuid,uuid,text,uuid)
FROM public, anon, authenticated, service_role;
