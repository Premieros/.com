-- ISOLATED CANDIDATE ONLY. Not in canonical migrations.
-- Records lifecycle evidence; does not generate or rewrite accounting entries.
create table private.finance_instruments (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  kind text not null check (kind = 'incoming_cheque'),
  instrument_number text not null check (length(instrument_number) between 1 and 80),
  party_id uuid not null,
  document_id uuid not null,
  amount numeric(14,2) not null check (amount > 0),
  issued_on date not null,
  due_on date not null check (due_on >= issued_on),
  state text not null default 'draft' check (state in ('draft','pending','cleared','paid','returned')),
  recognition_journal_id uuid unique references public.journal_entries(id),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (branch_id,kind,party_id,instrument_number)
);
create table private.finance_instrument_events (
  instrument_id uuid not null references private.finance_instruments(id),
  request_id uuid not null,
  action text not null,
  actor_id uuid not null,
  journal_id uuid unique references public.journal_entries(id),
  state_after text not null,
  happened_at timestamptz not null default now(),
  primary key (instrument_id,request_id)
);
alter table private.finance_instruments enable row level security;
alter table private.finance_instrument_events enable row level security;
revoke all on private.finance_instruments, private.finance_instrument_events from public, anon, authenticated, service_role;

-- A one-shot permit belongs to the exact trusted return transaction and
-- recognition journal. It cannot be issued through a client RPC or a GUC.
create table private.finance_instrument_reversal_permits (
  recognition_journal_id uuid primary key references public.journal_entries(id),
  transaction_id bigint not null,
  actor_id uuid not null
);
alter table private.finance_instrument_reversal_permits enable row level security;
revoke all on private.finance_instrument_reversal_permits from public,anon,authenticated,service_role;

create function private.finance_instrument_require_atomic_reversal()
returns trigger language plpgsql security definer set search_path='' as $instrument_guard$
begin
  if new.reversal_of is null or not exists (
    select 1 from private.finance_instruments i where i.recognition_journal_id=new.reversal_of
  ) then return new; end if;

  delete from private.finance_instrument_reversal_permits p
    where p.recognition_journal_id=new.reversal_of and p.transaction_id=pg_catalog.txid_current()
      and p.actor_id=auth.uid();
  if not found then raise exception 'INSTRUMENT_REVERSAL_REQUIRES_ATOMIC_RETURN'; end if;
  return new;
end $instrument_guard$;
revoke all on function private.finance_instrument_require_atomic_reversal() from public,anon,authenticated,service_role;

create trigger guard_finance_instrument_reversal
before insert on public.journal_entries for each row
when (new.reversal_of is not null) execute function private.finance_instrument_require_atomic_reversal();

-- Use a caller-generated durable ID for safe draft retries.
create function public.finance_instrument_save_draft(
  p_id uuid,p_branch uuid,p_kind text,p_number text,p_party uuid,p_document uuid,p_amount numeric,p_issue date,p_due date
) returns uuid language plpgsql security definer set search_path='' as $$
declare v private.finance_instruments%rowtype;
begin
  if auth.uid() is null or public.can_permission('accounting.reconciliation.manage') is not true
    or public.user_may_access_branch(p_branch) is not true then raise exception 'NOT_ALLOWED'; end if;
  if p_id is null or p_kind is null or p_kind <> 'incoming_cheque'
    or coalesce(length(btrim(p_number)),0) not between 1 and 80
    or p_amount is null or p_amount <= 0 or p_amount >= 1000000000000 or p_amount <> round(p_amount,2)
    or p_issue is null or p_due is null or p_due<p_issue then raise exception 'INVALID_INSTRUMENT'; end if;
  if p_kind='incoming_cheque' then
    if not exists(select 1 from public.sales s where s.id=p_document and s.branch_id=p_branch and s.customer_id=p_party and not s.is_archived) then raise exception 'DOCUMENT_SCOPE'; end if;
  else
    if not exists(select 1 from public.purchases p where p.id=p_document and p.branch_id=p_branch and p.supplier_id=p_party) then raise exception 'DOCUMENT_SCOPE'; end if;
  end if;
  insert into private.finance_instruments(id,branch_id,kind,instrument_number,party_id,document_id,amount,issued_on,due_on,created_by)
  values(p_id,p_branch,p_kind,btrim(p_number),p_party,p_document,p_amount,p_issue,p_due,auth.uid())
  on conflict(id) do nothing;
  select * into strict v from private.finance_instruments where id=p_id for update;
  if (v.branch_id,v.kind,v.instrument_number,v.party_id,v.document_id,v.amount,v.issued_on,v.due_on,v.created_by)
    is distinct from (p_branch,p_kind,btrim(p_number),p_party,p_document,p_amount,p_issue,p_due,auth.uid()) then
    raise exception 'REQUEST_CONFLICT';
  end if;
  insert into private.finance_instrument_events(instrument_id,request_id,action,actor_id,state_after)
    values(p_id,p_id,'draft',auth.uid(),'draft') on conflict(instrument_id,request_id) do nothing;
  return p_id;
end $$;

create function public.finance_instrument_link_event(p_id uuid,p_request uuid,p_action text,p_journal uuid)
returns text language plpgsql security definer set search_path='' as $$
declare v private.finance_instruments%rowtype; e private.finance_instrument_events%rowtype; j public.journal_entries%rowtype; next_state text; total_d numeric; total_c numeric;
begin
  if auth.uid() is null or public.can_permission('accounting.reconciliation.manage') is not true then raise exception 'NOT_ALLOWED'; end if;
  if p_request is null or p_journal is null then raise exception 'INVALID_REQUEST'; end if;
  select * into v from private.finance_instruments where id=p_id for update;
  if not found or public.user_may_access_branch(v.branch_id) is not true then raise exception 'NOT_ALLOWED'; end if;
  select * into e from private.finance_instrument_events where instrument_id=p_id and request_id=p_request;
  if found then
    if (e.action,e.journal_id,e.actor_id) is distinct from (p_action,p_journal,auth.uid()) then raise exception 'REQUEST_CONFLICT'; end if;
    return e.state_after;
  end if;
  select * into j from public.journal_entries where id=p_journal and branch_id=v.branch_id and posting_status='POSTED' for share;
  if not found or j.entry_date<v.issued_on then raise exception 'JOURNAL_SCOPE'; end if;
  select sum(debit),sum(credit) into total_d,total_c from public.journal_entry_lines where journal_entry_id=j.id;
  if total_d is distinct from v.amount or total_c is distinct from v.amount then raise exception 'JOURNAL_AMOUNT'; end if;
  if v.state='draft' and p_action=(case when v.kind='incoming_cheque' then 'receive' else 'issue' end)
    and j.reference_type='finance_instrument_recognition' and j.reference_id=v.id and j.reversal_of is null then
    -- Never recognize an instrument through a cash or bank account.
    if exists(select 1 from public.journal_entry_lines l join public.treasury_accounts t on t.account_id=l.account_id
      where l.journal_entry_id=j.id) then raise exception 'RECOGNITION_MOVES_TREASURY'; end if;
    next_state:='pending';
  elsif v.state='pending' and p_action='return' and j.reference_type='journal_reversal'
    and j.reversal_of=v.recognition_journal_id then
    next_state:='returned';
  elsif v.state='pending' and p_action=(case when v.kind='incoming_cheque' then 'clear' else 'pay' end)
    and j.reference_type='finance_instrument_settlement' and j.reference_id=v.id and j.reversal_of is null then
    if not exists(select 1 from public.journal_entry_lines l join public.treasury_accounts t on t.account_id=l.account_id
      where l.journal_entry_id=j.id and t.branch_id=v.branch_id and t.account_type='bank'
        and case when v.kind='incoming_cheque' then l.debit=v.amount else l.credit=v.amount end)
    then raise exception 'BANK_EVIDENCE_REQUIRED'; end if;
    next_state:=case when v.kind='incoming_cheque' then 'cleared' else 'paid' end;
  else
    raise exception 'INVALID_INSTRUMENT_TRANSITION';
  end if;
  insert into private.finance_instrument_events(instrument_id,request_id,action,actor_id,journal_id,state_after)
    values(p_id,p_request,p_action,auth.uid(),p_journal,next_state);
  update private.finance_instruments set state=next_state,
    recognition_journal_id=case when next_state='pending' then p_journal else recognition_journal_id end where id=p_id;
  return next_state;
end $$;

create function public.finance_instrument_register(p_branch uuid)
returns setof private.finance_instruments language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or public.can_permission('accounting.reconciliation.manage') is not true
    or public.user_may_access_branch(p_branch) is not true then raise exception 'NOT_ALLOWED'; end if;
  return query select i.* from private.finance_instruments i where i.branch_id=p_branch
    order by i.due_on,i.id limit 250;
end $$;

revoke all on function public.finance_instrument_save_draft(uuid,uuid,text,text,uuid,uuid,numeric,date,date) from public,anon,authenticated,service_role;
revoke all on function public.finance_instrument_link_event(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
revoke all on function public.finance_instrument_register(uuid) from public,anon,authenticated,service_role;
-- Intentional: no runtime grants or API contract until posting/allocations are implemented.

-- The native day-close archive selects journal lines by entry_date, not
-- the shift's operational window. Protect the exact Cairo accounting date
-- against all three existing seal paths. Acquire before invoice or journal
-- locks, after validated instrument replay, and hold until commit.
CREATE FUNCTION private.finance_incoming_cheque_assert_unsealed(p_branch uuid,p_day date)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF p_branch IS NULL OR p_day IS DISTINCT FROM
    (transaction_timestamp() AT TIME ZONE 'Africa/Cairo')::date
  THEN RAISE EXCEPTION 'ACCOUNTING_DATE_MISMATCH'; END IF;
  -- Scheduled close / rollover serialize by branch; standalone finalize by
  -- branch and business_date. Reuse the canonical keys, not new locks.
  PERFORM pg_advisory_xact_lock(hashtextextended('auto_business_day_close:'||p_branch::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('day_close:'||p_branch::text||':'||p_day::text,0));
  IF EXISTS (SELECT 1 FROM public.daily_closes d
    WHERE d.branch_id=p_branch AND d.business_date=p_day)
  THEN RAISE EXCEPTION 'CHEQUE_ACCOUNTING_DAY_CLOSED'; END IF;
END $$;
REVOKE ALL ON FUNCTION private.finance_incoming_cheque_assert_unsealed(uuid,date)
FROM public,anon,authenticated,service_role;

-- Atomic return for a recognized but not yet cleared/paid instrument.
-- Existing native reversal enforces period/date and copies original posted lines.
create function public.finance_instrument_return_pending(p_id uuid,p_request uuid,p_reason text,p_date date)
returns text language plpgsql security definer set search_path='' set timezone='Africa/Cairo' as $$
declare
  v private.finance_instruments%rowtype;
  e private.finance_instrument_events%rowtype;
  j public.journal_entries%rowtype;
  outcome jsonb;
  reversal_id uuid;
  reason text := btrim(coalesce(p_reason,''));
begin
  if auth.uid() is null or public.can_permission('accounting.reconciliation.manage') is not true then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_request is null or p_date is null or length(reason) not between 3 and 250 then
    raise exception 'INVALID_RETURN_REQUEST';
  end if;
  select * into v from private.finance_instruments where id=p_id for update;
  if not found or public.user_may_access_branch(v.branch_id) is not true then raise exception 'NOT_ALLOWED'; end if;
  select * into e from private.finance_instrument_events where instrument_id=p_id and request_id=p_request;
  if found then
    select * into j from public.journal_entries where id=e.journal_id and branch_id=v.branch_id;
    if (e.action,e.actor_id,j.entry_date,j.description) is distinct from
      ('return'::text,auth.uid(),p_date,'Reversal of '||j.reference_number||': '||reason) then raise exception 'REQUEST_CONFLICT'; end if;
    return e.state_after;
  end if;
  if v.state<>'pending' or v.recognition_journal_id is null then raise exception 'INVALID_INSTRUMENT_TRANSITION'; end if;
  -- New returns post on the current Cairo accounting date. Replays above
  -- still resolve their original dated evidence, even on a later day.
  if p_date<>current_date then raise exception 'INVALID_RETURN_DATE'; end if;
  perform private.finance_incoming_cheque_assert_unsealed(v.branch_id,p_date);
  -- Match recognition's instrument → invoice → journal lock order. Never let
  -- a return write its reversal while a native collection is changing the
  -- source invoice; the same invoice row serializes both writers.
  if v.kind='incoming_cheque' then
    perform 1 from public.sales where id=v.document_id and branch_id=v.branch_id
      and customer_id=v.party_id for update;
  else
    perform 1 from public.purchases where id=v.document_id and branch_id=v.branch_id
      and supplier_id=v.party_id for update;
  end if;
  if not found then raise exception 'DOCUMENT_SCOPE'; end if;
  insert into private.finance_instrument_reversal_permits(recognition_journal_id,transaction_id,actor_id)
    values(v.recognition_journal_id,pg_catalog.txid_current(),auth.uid());
  outcome:=public.reverse_journal_entry(v.recognition_journal_id,reason,p_date);
  if outcome->>'success' is distinct from 'true' or outcome->>'already_reversed'='true' then
    raise exception 'NATIVE_REVERSAL_REJECTED';
  end if;
  if exists(select 1 from private.finance_instrument_reversal_permits p
    where p.recognition_journal_id=v.recognition_journal_id) then
    raise exception 'INSTRUMENT_REVERSAL_PERMIT_NOT_CONSUMED';
  end if;
  reversal_id:=nullif(outcome->>'reversal_entry_id','')::uuid;
  -- A linkage rejection raises in the same transaction and undoes the reversal.
  return public.finance_instrument_link_event(p_id,p_request,'return',reversal_id);
end $$;

revoke all on function public.finance_instrument_return_pending(uuid,uuid,text,date) from public,anon,authenticated,service_role;

-- Preflight for future atomic recognition/settlement. Only internal callers may
-- call it; the selected invoice row remains locked through the transaction.
-- This does not reserve debt against existing POS/treasury writers.
create table private.finance_instrument_posting_accounts (
  branch_id uuid not null references public.branches(id),
  kind text not null check(kind = 'incoming_cheque'),
  party_account_id uuid not null references public.chart_of_accounts(id),
  holding_account_id uuid not null references public.chart_of_accounts(id),
  configured_by uuid,
  configured_at timestamptz not null default now(),
  primary key(branch_id,kind),
  check(party_account_id<>holding_account_id)
);
alter table private.finance_instrument_posting_accounts enable row level security;
revoke all on private.finance_instrument_posting_accounts from public,anon,authenticated,service_role;

-- Same branch canonical AR and a dedicated active, custom asset; never use
-- a native semantic account or cash/bank/treasury as cheque holding.
create function private.finance_incoming_cheque_mapping_valid(p_branch uuid,p_party uuid,p_holding uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select coalesce(p_party=public.resolve_account_key(p_branch,'ar','1100')
    and p_party<>p_holding
    and exists(select 1 from public.chart_of_accounts a join public.chart_of_accounts h on h.id=p_holding
      where a.id=p_party and a.branch_id=p_branch and h.branch_id=p_branch
        and a.is_active and h.is_active and a.account_type='asset' and h.account_type='asset' and not h.is_system)
    and not exists(select 1 from public.account_mappings m where m.account_id=p_holding)
    and not exists(select 1 from public.treasury_accounts t where t.account_id in (p_party,p_holding)),false)
$$;
revoke all on function private.finance_incoming_cheque_mapping_valid(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Explicit deployment-operator pilot allowlist. Empty on installation.
-- No application role can grant itself entry; even a global admin must
-- receive an independently approved branch enablement. Disable preserves
-- historical readers, resolution and settlement/return of existing cheques.
create table private.finance_incoming_cheque_pilots (
  branch_id uuid primary key references public.branches(id),
  enabled boolean not null default false,
  enabled_at timestamptz not null default now()
);
alter table private.finance_incoming_cheque_pilots enable row level security;
revoke all on private.finance_incoming_cheque_pilots from public,anon,authenticated,service_role;

create function private.finance_incoming_cheque_require_pilot(p_branch uuid)
returns void language plpgsql security invoker set search_path='' as $$
begin
  -- Serialize receipt/setup with operator pause. No row means denied.
  perform 1 from private.finance_incoming_cheque_pilots where branch_id=p_branch and enabled for share;
  if not found or not exists(select 1 from public.branches b where b.id=p_branch and b.is_active)
    then raise exception 'CHEQUE_PILOT_NOT_ENABLED'; end if;
end $$;
revoke all on function private.finance_incoming_cheque_require_pilot(uuid) from public,anon,authenticated,service_role;

-- Read only two booleans for scoped register users; no account or pilot
-- operator details. The receipt transaction rechecks the gate atomically.
create function public.finance_incoming_cheque_pilot_state(p_branch uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare cfg private.finance_instrument_posting_accounts%rowtype;
begin
  if auth.uid() is null or p_branch is null
    or public.user_may_access_branch(p_branch) is not true
    or not exists(select 1 from public.branches b where b.id=p_branch)
    or public.can_permission('accounts.view') is not true
    or public.can_permission('sales.view') is not true
    or public.can_permission('customers.view') is not true
    or public.can_permission('accounting.reconciliation.manage') is not true
  then raise exception 'NOT_ALLOWED'; end if;
  select * into cfg from private.finance_instrument_posting_accounts where branch_id=p_branch and kind='incoming_cheque';
  return jsonb_build_object('branch_id',p_branch,
    'enabled',exists(select 1 from private.finance_incoming_cheque_pilots f join public.branches b on b.id=f.branch_id
      where f.branch_id=p_branch and f.enabled and b.is_active),
    'configured',private.finance_incoming_cheque_mapping_valid(p_branch,cfg.party_account_id,cfg.holding_account_id));
end $$;
revoke all on function public.finance_incoming_cheque_pilot_state(uuid) from public,anon,authenticated,service_role;

-- Configuration proposal only; no default grant, no auto-create or arbitrary
-- selection. Explicit account chosen by an authorized branch administrator.
create function public.finance_incoming_cheque_configure(p_branch uuid,p_holding uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare cfg private.finance_instrument_posting_accounts%rowtype;
  party uuid;
begin
  if auth.uid() is null or p_branch is null or p_holding is null
    or public.user_may_access_branch(p_branch) is not true
    or not exists(select 1 from public.branches b where b.id=p_branch and b.is_active)
    or public.can_permission('accounts.manage') is not true
    or public.can_permission('accounting.reconciliation.manage') is not true
    or public.can_permission('accounting.journal.post') is not true
  then raise exception 'NOT_ALLOWED'; end if;
  perform private.finance_incoming_cheque_require_pilot(p_branch);
  -- Serialize competing first-time setups even when no row exists yet.
  perform pg_advisory_xact_lock(hashtextextended('incoming-cheque-config:'||p_branch::text,0));
  select * into cfg from private.finance_instrument_posting_accounts
    where branch_id=p_branch and kind='incoming_cheque' for update;
  party:=public.resolve_account_key(p_branch,'ar','1100');
  if not private.finance_incoming_cheque_mapping_valid(p_branch,party,p_holding)
    then raise exception 'ACCOUNT_MAPPING_REQUIRED'; end if;
  if cfg.branch_id is not null and cfg.party_account_id=party and cfg.holding_account_id=p_holding then
    return jsonb_build_object('branch_id',p_branch,'party_account_id',party,'holding_account_id',p_holding,'configured',true);
  end if;
  -- A branch's mapping cannot be replaced after any recognition took place.
  -- Clearance/reversal use original journal evidence rather than reclassify.
  if exists(select 1 from private.finance_instruments i where i.branch_id=p_branch and i.kind='incoming_cheque'
    and i.recognition_journal_id is not null) then raise exception 'CHEQUE_ACCOUNT_MAPPING_LOCKED'; end if;
  -- New mapping must use a genuinely dedicated, previously unused ledger account.
  if exists(select 1 from public.journal_entry_lines l where l.account_id=p_holding)
    then raise exception 'HOLDING_ACCOUNT_ALREADY_USED'; end if;
  insert into private.finance_instrument_posting_accounts(branch_id,kind,party_account_id,holding_account_id,configured_by)
    values(p_branch,'incoming_cheque',party,p_holding,auth.uid())
    on conflict(branch_id,kind) do update set party_account_id=excluded.party_account_id,
      holding_account_id=excluded.holding_account_id,configured_by=excluded.configured_by,configured_at=now();
  return jsonb_build_object('branch_id',p_branch,'party_account_id',party,'holding_account_id',p_holding,'configured',true);
end $$;
revoke all on function public.finance_incoming_cheque_configure(uuid,uuid) from public,anon,authenticated,service_role;

-- Setup read contract, isolated candidate; same administrator permissions as
-- configure, bounded keyset list, no raw mapping table or arbitrary account ID.
create function public.finance_incoming_cheque_setup(p_branch uuid,p_after_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare cfg private.finance_instrument_posting_accounts%rowtype;
  party uuid;
  locked boolean;
  result jsonb;
begin
  if auth.uid() is null or p_branch is null
    or public.user_may_access_branch(p_branch) is not true
    or not exists(select 1 from public.branches b where b.id=p_branch and b.is_active)
    or public.can_permission('accounts.manage') is not true
    or public.can_permission('accounting.reconciliation.manage') is not true
    or public.can_permission('accounting.journal.post') is not true
  then raise exception 'NOT_ALLOWED'; end if;
  party:=public.resolve_account_key(p_branch,'ar','1100');
  select * into cfg from private.finance_instrument_posting_accounts where branch_id=p_branch and kind='incoming_cheque';
  locked:=exists(select 1 from private.finance_instruments i where i.branch_id=p_branch and i.kind='incoming_cheque' and i.recognition_journal_id is not null);
  with eligible as (
    select a.id,a.branch_id,a.code,a.name from public.chart_of_accounts a
    where a.branch_id=p_branch and not locked and (p_after_id is null or a.id>p_after_id)
      and private.finance_incoming_cheque_mapping_valid(p_branch,party,a.id)
      and not exists(select 1 from public.journal_entry_lines l where l.account_id=a.id)
    order by a.id limit 21
  ), page as (select * from eligible order by id limit 20)
  select jsonb_build_object('branch_id',p_branch,'party_account_id',party,
    'holding_account_id',cfg.holding_account_id,
    'ready',coalesce(private.finance_incoming_cheque_mapping_valid(p_branch,cfg.party_account_id,cfg.holding_account_id),false),
    'locked',locked,'has_more',(select count(*)>20 from eligible),
    'next_id',case when (select count(*)>20 from eligible) then (select id from page order by id desc limit 1) else null end,
    'rows',coalesce((select jsonb_agg(to_jsonb(p) order by id) from page p),'[]'::jsonb)) into result;
  return result;
end $$;
revoke all on function public.finance_incoming_cheque_setup(uuid,uuid) from public,anon,authenticated,service_role;

create function private.finance_instrument_allocation_preflight(p_instrument_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v private.finance_instruments%rowtype;
  cfg private.finance_instrument_posting_accounts%rowtype;
  open_amount numeric;
  competing_allocated numeric;
begin
  if auth.uid() is null or public.can_permission('accounting.reconciliation.manage') is not true then
    raise exception 'NOT_ALLOWED';
  end if;
  select * into v from private.finance_instruments where id=p_instrument_id for update;
  if not found or public.user_may_access_branch(v.branch_id) is not true then raise exception 'NOT_ALLOWED'; end if;
  if v.state not in ('draft','pending') then raise exception 'INVALID_INSTRUMENT_TRANSITION'; end if;

  if v.kind='incoming_cheque' then
    select round(s.total-coalesce(s.paid_amount,0)-coalesce(s.refunded_amount,0),2)
      into open_amount from public.sales s where s.id=v.document_id and s.customer_id=v.party_id and s.branch_id=v.branch_id
      and s.status<>'returned' and s.is_archived=false for update;
  else
    select round(p.total-coalesce(p.paid_amount,0)-coalesce(p.returned_amount,0),2)
      into open_amount from public.purchases p where p.id=v.document_id and p.supplier_id=v.party_id and p.branch_id=v.branch_id
      and p.status='completed' for update;
  end if;
  if not found or open_amount is null then raise exception 'DOCUMENT_SCOPE'; end if;
  select coalesce(sum(i.amount),0) into competing_allocated
    from private.finance_instruments i where i.branch_id=v.branch_id and i.party_id=v.party_id
      and i.document_id=v.document_id and (i.kind='incoming_cheque')=(v.kind='incoming_cheque')
      and i.state in ('pending','cleared','paid') and i.recognition_journal_id is not null and i.id<>v.id;
  if v.amount > greatest(open_amount-competing_allocated,0) then raise exception 'PAYMENT_EXCEEDS_AVAILABLE_INVOICE'; end if;

  -- A concurrent configuration change waits until this recognition commits.
  select * into cfg from private.finance_instrument_posting_accounts where branch_id=v.branch_id and kind=v.kind for share;
  if not found or not private.finance_incoming_cheque_mapping_valid(v.branch_id,cfg.party_account_id,cfg.holding_account_id)
  then raise exception 'ACCOUNT_MAPPING_REQUIRED'; end if;
  return jsonb_build_object('document_id',v.document_id,'amount',v.amount,'open_before',open_amount,
    'competing_allocated',competing_allocated,'party_account_id',cfg.party_account_id,'holding_account_id',cfg.holding_account_id);
end $$;

revoke all on function private.finance_instrument_allocation_preflight(uuid) from public,anon,authenticated,service_role;

-- Option B projection for review: settlement state is not physical tender.
-- Does not change sealed closing rows or legacy invoice paid_amount.
create function private.finance_instrument_invoice_position(p_instrument_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v private.finance_instruments%rowtype;
  face numeric;
  native_paid numeric;
  contra numeric;
  allocated numeric;
  open_amount numeric;
begin
  if auth.uid() is null or public.can_permission('accounting.reconciliation.manage') is not true then
    raise exception 'NOT_ALLOWED';
  end if;
  select * into v from private.finance_instruments where id=p_instrument_id;
  if not found or public.user_may_access_branch(v.branch_id) is not true then raise exception 'NOT_ALLOWED'; end if;
  if v.kind='incoming_cheque' then
    select s.total,coalesce(s.paid_amount,0),coalesce(s.refunded_amount,0)
    into face,native_paid,contra from public.sales s where s.id=v.document_id and s.branch_id=v.branch_id
      and s.customer_id=v.party_id and s.status<>'returned' and s.is_archived=false;
  else
    select p.total,coalesce(p.paid_amount,0),coalesce(p.returned_amount,0)
    into face,native_paid,contra from public.purchases p where p.id=v.document_id and p.branch_id=v.branch_id
      and p.supplier_id=v.party_id and p.status='completed';
  end if;
  if not found then raise exception 'DOCUMENT_SCOPE'; end if;
  select coalesce(sum(i.amount),0) into allocated
    from private.finance_instruments i
    where i.branch_id=v.branch_id and i.party_id=v.party_id and i.document_id=v.document_id
      and (i.kind='incoming_cheque')=(v.kind='incoming_cheque')
      and i.state in ('pending','cleared','paid') and i.recognition_journal_id is not null;
  open_amount:=greatest(face-native_paid-contra,0);
  -- Fail rather than hide a legacy writer collecting against an allocation.
  if allocated>open_amount then raise exception 'COMPETING_LEGACY_PAYMENT'; end if;
  return jsonb_build_object('native_paid',native_paid,'instrument_paid',allocated,
    'effective_paid',native_paid+allocated,'open',open_amount-allocated,
    'settlement_state',case when open_amount=allocated then 'paid'
      when allocated+native_paid>0 then 'partial' else 'unpaid' end);
end $$;
revoke all on function private.finance_instrument_invoice_position(uuid) from public,anon,authenticated,service_role;
