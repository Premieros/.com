-- ISOLATED PROPOSAL only. This exercise uses the authenticated invoker's
-- source-table RLS; no SECURITY DEFINER or service-role read.
create function public.finance_instrument_read_invoice(p_side text,p_branch uuid,p_party uuid,p_invoice uuid)
returns table(id uuid, branch_id uuid, party_id uuid, invoice_id uuid, side text, instrument_state text, amount_cents bigint)
language sql stable security invoker set search_path='' as $$
  select i.id,i.branch_id,i.party_id,i.document_id,p_side,i.state,(i.amount*100)::bigint
  from private.finance_instruments i
  where auth.uid() is not null and p_side in ('ar','ap')
    and i.branch_id=p_branch and i.party_id=p_party and i.document_id=p_invoice
    and (i.kind='incoming_cheque')=(p_side='ar')
    and i.recognition_journal_id is not null and i.state in ('pending','cleared','paid','returned')
  order by i.id
$$;

create policy instrument_invoice_read on private.finance_instruments for select to authenticated using (
  auth.uid() is not null and public.user_may_access_branch(branch_id) is true
  and recognition_journal_id is not null and state in ('pending','cleared','paid','returned')
  and (
    (kind='incoming_cheque' and public.can_permission('sales.view') is true and exists(
      select 1 from public.sales s where s.id=document_id and s.branch_id=finance_instruments.branch_id
        and s.customer_id=party_id and s.is_archived=false and s.status<>'returned'))
    or
    (kind in ('outgoing_cheque','note_payable') and public.can_permission('purchases.view') is true and exists(
      select 1 from public.purchases p where p.id=document_id and p.branch_id=finance_instruments.branch_id
        and p.supplier_id=party_id and p.status='completed'))
  )
);
revoke all on function public.finance_instrument_read_invoice(text,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.finance_instrument_read_invoice(text,uuid,uuid,uuid) to authenticated;
-- These grants are included in the *disposable* rehearsal only. The existing
-- private schema's ACL and PostgREST exposure must be audited before adoption.
grant usage on schema private to authenticated;
grant select(id,branch_id,party_id,document_id,kind,state,amount,recognition_journal_id)
  on private.finance_instruments to authenticated;
