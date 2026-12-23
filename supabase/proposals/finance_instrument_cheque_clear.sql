-- Rehearsal only: not a migration. No API caller is granted execution.
-- Bank confirmation is recorded as its own journal, not a second customer receipt.
create function public.finance_instrument_clear_cheque(p_id uuid,p_request uuid,p_treasury_bank uuid)
returns uuid language plpgsql security definer set search_path='' set timezone='Africa/Cairo' as $$
declare
  v private.finance_instruments%rowtype;
  e private.finance_instrument_events%rowtype;
  holding uuid;
  bank uuid;
  holding_code text;
  bank_code text;
  journal uuid;
  day date := (transaction_timestamp() at time zone 'Africa/Cairo')::date;
begin
  if auth.uid() is null or public.can_permission('accounting.reconciliation.manage') is not true
    or public.can_permission('accounting.journal.post') is not true then raise exception 'NOT_ALLOWED'; end if;
  if p_request is null or p_treasury_bank is null then raise exception 'INVALID_REQUEST'; end if;
  select * into v from private.finance_instruments i where i.id=p_id for update;
  if not found or public.user_may_access_branch(v.branch_id) is not true then raise exception 'NOT_ALLOWED'; end if;
  if v.kind<>'incoming_cheque' then raise exception 'INVALID_INSTRUMENT_TRANSITION'; end if;
  select * into e from private.finance_instrument_events x where x.instrument_id=p_id and x.request_id=p_request;
  if found then
    -- Journal and exact treasury account are immutable replay evidence; a
    -- deactivated account does not make the already-booked movement repeatable.
    if (e.action,e.actor_id) is distinct from ('clear'::text,auth.uid()) or not exists (
      select 1 from private.finance_instrument_clearance_targets t
      where t.journal_id=e.journal_id and t.treasury_bank_id=p_treasury_bank
    ) then raise exception 'REQUEST_CONFLICT'; end if;
    return e.journal_id;
  end if;
  if v.state<>'pending' or v.recognition_journal_id is null then raise exception 'INVALID_INSTRUMENT_TRANSITION'; end if;
  perform private.finance_incoming_cheque_assert_unsealed(v.branch_id,day);
  perform 1 from public.sales s where s.id=v.document_id and s.branch_id=v.branch_id
    and s.customer_id=v.party_id for update;
  if not found then raise exception 'DOCUMENT_SCOPE'; end if;
  -- Do not debit the current holding mapping if the branch changed it after
  -- recognition. The original journal is the authority.
  select l.account_id into strict holding from public.journal_entries j
    join public.journal_entry_lines l on l.journal_entry_id=j.id
    where j.id=v.recognition_journal_id and j.branch_id=v.branch_id and j.entry_date<=day
      and j.reference_type='finance_instrument_recognition' and j.reference_id=v.id
      and l.debit=v.amount and l.credit=0 and l.customer_id is null and l.supplier_id is null;
  select a.code into holding_code from public.chart_of_accounts a
    where a.id=holding and a.branch_id=v.branch_id and a.is_active and a.account_type='asset'
      and not exists(select 1 from public.treasury_accounts t where t.account_id=a.id) for share of a;
  if not found then raise exception 'HOLDING_ACCOUNT_UNAVAILABLE'; end if;
  select a.id,a.code into bank,bank_code from public.treasury_accounts t
    join public.chart_of_accounts a on a.id=t.account_id and a.branch_id=t.branch_id
    where t.id=p_treasury_bank and t.branch_id=v.branch_id and t.is_active and t.account_type='bank'
      and t.scope='branch' and t.kind='bank'
      and t.organization_id=(select b.organization_id from public.branches b where b.id=v.branch_id)
      and a.is_active and a.account_type='asset' and a.id<>holding for share of t,a;
  if not found then raise exception 'BANK_ACCOUNT_UNAVAILABLE'; end if;
  if current_date<>day then raise exception 'ACCOUNTING_DATE_MISMATCH'; end if;
  perform private.assert_accounting_period_postable(v.branch_id,day);
  journal:=public._post_journal_entry(v.branch_id,'finance_instrument_settlement',v.id,
    v.instrument_number,'Incoming cheque cleared: '||v.instrument_number,
    jsonb_build_array(
      jsonb_build_object('account_code',bank_code,'debit',v.amount,'credit',0),
      jsonb_build_object('account_code',holding_code,'debit',0,'credit',v.amount)
    ));
  if not exists(select 1 from public.journal_entries j where j.id=journal and j.branch_id=v.branch_id
        and j.reference_type='finance_instrument_settlement' and j.reference_id=v.id and j.entry_date=day and j.reversal_of is null)
    or (select count(*) from public.journal_entry_lines l where l.journal_entry_id=journal)<>2
    or not exists(select 1 from public.journal_entry_lines l where l.journal_entry_id=journal
        and l.account_id=bank and l.debit=v.amount and l.credit=0 and l.customer_id is null and l.supplier_id is null)
    or not exists(select 1 from public.journal_entry_lines l where l.journal_entry_id=journal
        and l.account_id=holding and l.credit=v.amount and l.debit=0 and l.customer_id is null and l.supplier_id is null)
  then raise exception 'SETTLEMENT_JOURNAL_MISMATCH'; end if;
  perform public.finance_instrument_link_event(p_id,p_request,'clear',journal);
  insert into private.finance_instrument_clearance_targets(journal_id,treasury_bank_id) values(journal,p_treasury_bank);
  return journal;
end $$;
revoke all on function public.finance_instrument_clear_cheque(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create table private.finance_instrument_clearance_targets (
  journal_id uuid primary key references private.finance_instrument_events(journal_id),
  treasury_bank_id uuid not null references public.treasury_accounts(id)
);
alter table private.finance_instrument_clearance_targets enable row level security;
revoke all on private.finance_instrument_clearance_targets from public,anon,authenticated,service_role;

-- A cleared cheque cannot be reversed from the generic journal screen. A
-- future reconciled bank-return path must undo bank and recognition together.
create function private.finance_instrument_block_generic_clearance_reversal()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from private.finance_instrument_clearance_targets t where t.journal_id=new.reversal_of)
  then raise exception 'INSTRUMENT_CLEARANCE_REQUIRES_BANK_RETURN'; end if;
  return new;
end $$;
revoke all on function private.finance_instrument_block_generic_clearance_reversal() from public,anon,authenticated,service_role;
create trigger guard_finance_instrument_clearance_reversal before insert on public.journal_entries
  for each row when (new.reversal_of is not null) execute function private.finance_instrument_block_generic_clearance_reversal();
