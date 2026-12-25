-- Disposable pilot proposal only; never canonical or applied to production.
-- Independent from lifecycle grants; operator allowlist remains authoritative.
GRANT EXECUTE ON FUNCTION public.finance_incoming_cheque_setup(uuid,uuid),
  public.finance_incoming_cheque_configure(uuid,uuid) TO authenticated;
