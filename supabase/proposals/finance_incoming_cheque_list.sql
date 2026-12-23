-- Read-only incoming cheque register candidate. No runtime grants or private schema exposure.
-- Use the same permission and historical visibility checks as native financial reads.
create function public.finance_incoming_cheque_list(p_branch uuid,p_after_due date default null,p_after_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if auth.uid() is null or p_branch is null
    or public.can_permission('accounts.view') is not true
    or public.can_permission('sales.view') is not true
    or public.can_permission('customers.view') is not true
    or public.can_permission('accounting.reconciliation.manage') is not true
    or public.user_may_access_branch(p_branch) is not true then raise exception 'NOT_ALLOWED'; end if;

  if (p_after_due is null) <> (p_after_id is null) then raise exception 'INVALID_CURSOR'; end if;

  with visible as (
    select i.id,i.branch_id,i.instrument_number,s.invoice_number::text,c.name::text as customer_name,
      i.amount::text as amount,i.issued_on,i.due_on,i.state,
      (i.state='pending' and i.due_on<public.history_business_date()) as overdue
    from private.finance_instruments i
    join public.sales s on s.id=i.document_id and s.branch_id=i.branch_id and s.customer_id=i.party_id
    join public.customers c on c.id=i.party_id and c.branch_id=i.branch_id
    where i.branch_id=p_branch and i.kind='incoming_cheque'
      and i.state in ('pending','cleared','returned') and i.recognition_journal_id is not null
      and private.sale_read_visible(s.id,s.branch_id,s.created_at) is true
      and private.financial_row_visible(i.id,i.branch_id,i.created_at) is true
      and (p_after_due is null or (i.due_on,i.id)>(p_after_due,p_after_id))
    order by i.due_on,i.id limit 21
  ), page as (select * from visible order by due_on,id limit 20)
  select jsonb_build_object('branch_id',p_branch,'has_more',(select count(*)>20 from visible),
    'next_cursor',case when (select count(*)>20 from visible) then
      (select jsonb_build_object('due_on',due_on,'id',id) from page order by due_on desc,id desc limit 1)
      else null end,
    'rows',coalesce((select jsonb_agg(to_jsonb(p) order by p.due_on,p.id) from page p),'[]'::jsonb))
    into result;
  return result;
end $$;
revoke all on function public.finance_incoming_cheque_list(uuid,date,uuid) from public,anon,authenticated,service_role;
