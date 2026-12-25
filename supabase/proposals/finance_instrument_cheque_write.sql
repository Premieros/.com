
-- Noncanonical write rehearsal: receive one cheque against one customer sale.
-- No bank posting or raw sale paid_amount mutation.
create function public.finance_instrument_receive_cheque(p_id uuid,p_request uuid)
returns uuid language plpgsql security definer set search_path='' set timezone='Africa/Cairo' as $$
declare
  v private.finance_instruments%rowtype;
  e private.finance_instrument_events%rowtype;
  plan jsonb;
  holding uuid;
  party uuid;
  holding_code text;
  party_code text;
  journal uuid;
  day date := (transaction_timestamp() at time zone 'Africa/Cairo')::date;
begin
  if auth.uid() is null or public.can_permission('accounting.reconciliation.manage') is not true
    or public.can_permission('accounting.journal.post') is not true
    or public.can_permission('sales.payment.receive') is not true then raise exception 'NOT_ALLOWED'; end if;
  if p_request is null then raise exception 'INVALID_REQUEST'; end if;
  select * into v from private.finance_instruments where id=p_id for update;
  if not found or public.user_may_access_branch(v.branch_id) is not true then raise exception 'NOT_ALLOWED'; end if;
  if v.kind<>'incoming_cheque' then raise exception 'INVALID_INSTRUMENT_TRANSITION'; end if;
  select * into e from private.finance_instrument_events where instrument_id=p_id and request_id=p_request;
  if found then
    if (e.action,e.actor_id) is distinct from ('receive'::text,auth.uid()) or e.journal_id is null
      then raise exception 'REQUEST_CONFLICT'; end if;
    return e.journal_id;
  end if;
  if v.state<>'draft' or v.issued_on>day then raise exception 'INVALID_INSTRUMENT_TRANSITION'; end if;

  perform private.finance_incoming_cheque_assert_unsealed(v.branch_id,day);
  plan:=private.finance_instrument_allocation_preflight(v.id);
  holding:=(plan->>'holding_account_id')::uuid;
  party:=(plan->>'party_account_id')::uuid;
  if public.resolve_account_key(v.branch_id,'ar','1100') is distinct from party then raise exception 'CANONICAL_AR_MAPPING_REQUIRED'; end if;
  select code into strict holding_code from public.chart_of_accounts where id=holding and branch_id=v.branch_id and is_active for share;
  select code into strict party_code from public.chart_of_accounts where id=party and branch_id=v.branch_id and is_active for share;
  -- Native posting uses CURRENT_DATE. Refuse operation when that session date
  -- differs from the Cairo date, rather than silently post into another period.
  if current_date<>day then raise exception 'ACCOUNTING_DATE_MISMATCH'; end if;
  perform private.assert_accounting_period_postable(v.branch_id,day);
  journal:=public._post_journal_entry(v.branch_id,'finance_instrument_recognition',v.id,
    v.instrument_number,'Incoming cheque: '||v.instrument_number,
    jsonb_build_array(
      jsonb_build_object('account_code',holding_code,'debit',v.amount,'credit',0),
      jsonb_build_object('account_code',party_code,'debit',0,'credit',v.amount,'customer_id',v.party_id)
    ));
  -- Fail closed even if the native idempotency layer returned preexisting evidence.
  if not exists(select 1 from public.journal_entries j where j.id=journal and j.entry_date=day)
    or (select count(*) from public.journal_entry_lines l where l.journal_entry_id=journal)<>2
    or not exists(select 1 from public.journal_entry_lines l where l.journal_entry_id=journal
      and l.account_id=holding and l.debit=v.amount and l.credit=0 and l.customer_id is null)
    or not exists(select 1 from public.journal_entry_lines l where l.journal_entry_id=journal
      and l.account_id=party and l.credit=v.amount and l.debit=0 and l.customer_id=v.party_id)
  then raise exception 'RECOGNITION_JOURNAL_MISMATCH'; end if;
  perform public.finance_instrument_link_event(p_id,p_request,'receive',journal);
  return journal;
end $$;
revoke all on function public.finance_instrument_receive_cheque(uuid,uuid) from public,anon,authenticated,service_role;
