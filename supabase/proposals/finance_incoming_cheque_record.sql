-- Proposed client boundary: not a canonical migration and no runtime grant.
-- A failed recognition must roll back the draft and its event in the same transaction.
create function public.finance_incoming_cheque_record(
  p_id uuid,p_request uuid,p_branch uuid,p_number text,p_customer uuid,
  p_sale uuid,p_amount numeric,p_issue date,p_due date
) returns uuid language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or public.can_permission('accounting.reconciliation.manage') is not true
    or public.can_permission('accounting.journal.post') is not true
    or public.can_permission('sales.payment.receive') is not true
    or public.can_permission('sales.view') is not true
    or public.user_may_access_branch(p_branch) is not true then raise exception 'NOT_ALLOWED'; end if;
  if p_id is null or p_request is null or p_id=p_request then raise exception 'INVALID_REQUEST'; end if;
  perform public.finance_instrument_save_draft(p_id,p_branch,'incoming_cheque',p_number,
    p_customer,p_sale,p_amount,p_issue,p_due);
  return public.finance_instrument_receive_cheque(p_id,p_request);
end $$;
revoke all on function public.finance_incoming_cheque_record(uuid,uuid,uuid,text,uuid,uuid,numeric,date,date)
  from public,anon,authenticated,service_role;
