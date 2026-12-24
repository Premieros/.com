-- Disable only setup calls. Do not remove account mappings or journals.
REVOKE EXECUTE ON FUNCTION public.finance_incoming_cheque_setup(uuid,uuid),
  public.finance_incoming_cheque_configure(uuid,uuid) FROM public,anon,authenticated,service_role;
