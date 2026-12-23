-- Isolated rehearsal; no runtime grants. A confirmed bank debit creates a
-- new posting, preserving both original journals and closed statements.
create table private.finance_instrument_bank_returns (
  statement_line_id uuid primary key references public.bank_statement_lines(id),
  journal_id uuid not null unique references private.finance_instrument_events(journal_id),
  reason text not null check (length(reason) between 3 and 250)
);
alter table private.finance_instrument_bank_returns enable row level security;
revoke all on private.finance_instrument_bank_returns from public,anon,authenticated,service_role;

create function private.finance_instrument_protect_bank_return_line()
returns trigger language plpgsql security definer set search_path='' as $$
declare expected_journal uuid;
begin
  if tg_op<>'INSERT' then
    select r.journal_id into expected_journal from private.finance_instrument_bank_returns r where r.statement_line_id=old.id;
    if found then
      if tg_op='DELETE' then raise exception 'INSTRUMENT_BANK_RETURN_EVIDENCE_IMMUTABLE'; end if;
      if (new.id,new.reconciliation_id,new.statement_date,new.amount,new.reference) is distinct from
         (old.id,old.reconciliation_id,old.statement_date,old.amount,old.reference)
         or new.matched_journal_entry_id is distinct from expected_journal
      then raise exception 'INSTRUMENT_BANK_RETURN_EVIDENCE_IMMUTABLE'; end if;
    end if;
    if tg_op='DELETE' then return old; end if;
  end if;
  if exists (select 1 from private.finance_instrument_bank_returns r
    where r.journal_id=new.matched_journal_entry_id and r.statement_line_id<>new.id)
  then raise exception 'INSTRUMENT_BANK_RETURN_MATCH_ALREADY_USED'; end if;
  return new;
end $$;
revoke all on function private.finance_instrument_protect_bank_return_line() from public,anon,authenticated,service_role;
create trigger guard_finance_instrument_bank_return_line before insert or update or delete on public.bank_statement_lines
  for each row execute function private.finance_instrument_protect_bank_return_line();

create function private.finance_instrument_block_bank_return_reversal()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists (select 1 from private.finance_instrument_bank_returns r where r.journal_id=new.reversal_of)
  then raise exception 'INSTRUMENT_BANK_RETURN_REVERSAL_NOT_SUPPORTED'; end if;
  return new;
end $$;
revoke all on function private.finance_instrument_block_bank_return_reversal() from public,anon,authenticated,service_role;
create trigger guard_finance_instrument_bank_return_reversal before insert on public.journal_entries
  for each row when (new.reversal_of is not null) execute function private.finance_instrument_block_bank_return_reversal();

create function public.finance_instrument_return_cleared_cheque(p_id uuid,p_request uuid,p_statement_line uuid,p_reason text)
returns uuid language plpgsql security definer set search_path='' set timezone='Africa/Cairo' as $$
declare
  v private.finance_instruments%rowtype;
  e private.finance_instrument_events%rowtype;
  bank_id uuid;
  bank_account uuid;
  party_account uuid;
  bank_code text;
  party_code text;
  cleared_on date;
  journal uuid;
  day date := (transaction_timestamp() at time zone 'Africa/Cairo')::date;
  return_reason text := btrim(coalesce(p_reason,''));
begin
  if auth.uid() is null or public.can_permission('accounting.reconciliation.manage') is not true
     or public.can_permission('accounting.journal.post') is not true then raise exception 'NOT_ALLOWED'; end if;
  if p_request is null or p_statement_line is null or length(return_reason) not between 3 and 250
  then raise exception 'INVALID_RETURN_REQUEST'; end if;
  select * into v from private.finance_instruments i where i.id=p_id for update;
  if not found or public.user_may_access_branch(v.branch_id) is not true then raise exception 'NOT_ALLOWED'; end if;
  if v.kind<>'incoming_cheque' then raise exception 'INVALID_INSTRUMENT_TRANSITION'; end if;

  select * into e from private.finance_instrument_events x where x.instrument_id=p_id and x.request_id=p_request;
  if found then
    if (e.action,e.actor_id) is distinct from ('bank_return'::text,auth.uid()) or not exists(
      select 1 from private.finance_instrument_bank_returns r where r.journal_id=e.journal_id
        and r.statement_line_id=p_statement_line and r.reason=return_reason
    ) then raise exception 'REQUEST_CONFLICT'; end if;
    return e.journal_id;
  end if;
  if v.state<>'cleared' then raise exception 'INVALID_INSTRUMENT_TRANSITION'; end if;
  perform private.finance_incoming_cheque_assert_unsealed(v.branch_id,day);
  perform 1 from public.sales s where s.id=v.document_id and s.branch_id=v.branch_id
    and s.customer_id=v.party_id and s.status<>'returned' and not s.is_archived for update;
  if not found then raise exception 'DOCUMENT_SCOPE'; end if;

  -- Original posted journals, not current branch mappings, identify both legs.
  select t.treasury_bank_id,j.entry_date,a.id,a.code into strict bank_id,cleared_on,bank_account,bank_code
  from private.finance_instrument_events x join private.finance_instrument_clearance_targets t on t.journal_id=x.journal_id
  join public.journal_entries j on j.id=x.journal_id and j.branch_id=v.branch_id and j.reference_id=v.id
    and j.reference_type='finance_instrument_settlement' and j.posting_status='POSTED'
  join public.treasury_accounts b on b.id=t.treasury_bank_id and b.branch_id=v.branch_id
    and b.scope='branch' and b.kind='bank' and b.account_type='bank' and b.is_active
    and b.organization_id=(select br.organization_id from public.branches br where br.id=v.branch_id)
  join public.chart_of_accounts a on a.id=b.account_id and a.branch_id=v.branch_id and a.is_active and a.account_type='asset'
  join public.journal_entry_lines l on l.journal_entry_id=j.id and l.account_id=a.id and l.debit=v.amount and l.credit=0
  where x.instrument_id=v.id and x.action='clear' for share of b,a;

  select a.id,a.code into strict party_account,party_code from public.journal_entries j
  join public.journal_entry_lines l on l.journal_entry_id=j.id and l.credit=v.amount and l.debit=0 and l.customer_id=v.party_id
  join public.chart_of_accounts a on a.id=l.account_id and a.branch_id=v.branch_id and a.is_active and a.account_type='asset'
  where j.id=v.recognition_journal_id and j.reference_id=v.id and j.branch_id=v.branch_id
    and j.reference_type='finance_instrument_recognition' and j.posting_status='POSTED'
    and a.id<>bank_account and not exists(select 1 from public.treasury_accounts b where b.account_id=a.id)
  for share of a;

  -- Serialize with matching and closing. Only a real unmatched, negative
  -- statement line for the exact original bank and amount is eligible.
  perform 1 from public.bank_statement_lines l join public.bank_reconciliations r on r.id=l.reconciliation_id
    where l.id=p_statement_line and l.matched_journal_entry_id is null and l.amount=-v.amount
      and l.statement_date between cleared_on and day and r.branch_id=v.branch_id
      and r.treasury_account_id=bank_id and r.status='open'
    for update of l,r;
  if not found then raise exception 'BANK_RETURN_EVIDENCE_REQUIRED'; end if;

  if current_date<>day then raise exception 'ACCOUNTING_DATE_MISMATCH'; end if;
  perform private.assert_accounting_period_postable(v.branch_id,day);
  journal:=public._post_journal_entry(v.branch_id,'finance_instrument_bank_return',v.id,
    v.instrument_number,'Returned cleared cheque: '||v.instrument_number,
    jsonb_build_array(
      jsonb_build_object('account_code',party_code,'debit',v.amount,'credit',0,'customer_id',v.party_id),
      jsonb_build_object('account_code',bank_code,'debit',0,'credit',v.amount)
    ));
  if not exists(select 1 from public.journal_entries j where j.id=journal and j.branch_id=v.branch_id
        and j.reference_type='finance_instrument_bank_return' and j.reference_id=v.id and j.entry_date=day
        and j.posting_status='POSTED' and j.reversal_of is null)
    or (select count(*) from public.journal_entry_lines l where l.journal_entry_id=journal)<>2
    or not exists(select 1 from public.journal_entry_lines l where l.journal_entry_id=journal
        and l.account_id=bank_account and l.credit=v.amount and l.debit=0 and l.customer_id is null and l.supplier_id is null)
    or not exists(select 1 from public.journal_entry_lines l where l.journal_entry_id=journal
        and l.account_id=party_account and l.debit=v.amount and l.credit=0 and l.customer_id=v.party_id and l.supplier_id is null)
  then raise exception 'BANK_RETURN_JOURNAL_MISMATCH'; end if;

  insert into private.finance_instrument_events(instrument_id,request_id,action,actor_id,journal_id,state_after)
    values(v.id,p_request,'bank_return',auth.uid(),journal,'returned');
  insert into private.finance_instrument_bank_returns(statement_line_id,journal_id,reason)
    values(p_statement_line,journal,return_reason);
  update public.bank_statement_lines set matched_journal_entry_id=journal
    where id=p_statement_line and matched_journal_entry_id is null;
  if not found then raise exception 'BANK_RETURN_EVIDENCE_REQUIRED'; end if;
  update private.finance_instruments set state='returned' where id=v.id;
  return journal;
end $$;
revoke all on function public.finance_instrument_return_cleared_cheque(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
