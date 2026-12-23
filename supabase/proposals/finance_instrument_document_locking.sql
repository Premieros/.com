-- Optional locking harness only; do not apply as a canonical migration.
-- All changes to a source's own physical payment fields take the native row lock.
-- Instrument transitions acquire the same row and revalidate after waiting.
create function private.finance_instrument_lock_document()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.state=old.state then return new; end if;
  if old.kind='incoming_cheque' then
    perform 1 from public.sales where id=old.document_id and branch_id=old.branch_id
      and customer_id=old.party_id for update;
  else
    perform 1 from public.purchases where id=old.document_id and branch_id=old.branch_id
      and supplier_id=old.party_id for update;
  end if;
  if not found then raise exception 'DOCUMENT_SCOPE'; end if;
  if new.state='pending' then perform private.finance_instrument_allocation_preflight(old.id); end if;
  return new;
end $$;
create trigger lock_finance_instrument_document before update of state on private.finance_instruments
for each row execute function private.finance_instrument_lock_document();

create function private.finance_instrument_guard_document()
returns trigger language plpgsql security definer set search_path='' as $$
declare allocated numeric; c_old numeric; c_new numeric; old_party uuid; new_party uuid; is_incoming boolean := tg_table_name='sales';
begin
  if is_incoming then
    old_party:=old.customer_id;
    c_old:=coalesce(old.refunded_amount,0);
  else
    old_party:=old.supplier_id;
    c_old:=coalesce(old.returned_amount,0);
  end if;
  select coalesce(sum(i.amount),0) into allocated from private.finance_instruments i
  where i.document_id=old.id and i.branch_id=old.branch_id and i.party_id=old_party
    and (i.kind='incoming_cheque')=is_incoming and i.state in ('pending','cleared','paid')
    and i.recognition_journal_id is not null;
  if allocated=0 then
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;
  if tg_op='DELETE' then raise exception 'ACTIVE_INSTRUMENT_ALLOCATION'; end if;
  if is_incoming then
    new_party:=new.customer_id;
    c_new:=coalesce(new.refunded_amount,0);
    if new.is_archived is true
      or new.payment_method is distinct from old.payment_method
      or coalesce(new.paid_amount,0)<coalesce(old.paid_amount,0)
    then raise exception 'ACTIVE_INSTRUMENT_ALLOCATION'; end if;
  else
    new_party:=new.supplier_id;
    c_new:=coalesce(new.returned_amount,0);
  end if;
  -- Refund/correction routing is not inferred. It must release the appropriate
  -- allocation first, or this legacy attempt and its side effects roll back.
  if (new.id,new.branch_id,new_party,new.status,new.total,c_new)
     is distinct from (old.id,old.branch_id,old_party,old.status,old.total,c_old) then
    raise exception 'ACTIVE_INSTRUMENT_ALLOCATION';
  end if;
  if round(coalesce(new.paid_amount,0)+allocated+c_new,2)>round(new.total,2) then
    raise exception 'PAYMENT_EXCEEDS_AVAILABLE_INVOICE';
  end if;
  return new;
end $$;

create trigger guard_sales_instrument_allocation before update or delete on public.sales
for each row execute function private.finance_instrument_guard_document();
revoke all on function private.finance_instrument_lock_document(),private.finance_instrument_guard_document() from public,anon,authenticated,service_role;


-- Stop native refund before stock restoration, not merely at the final
-- sales UPDATE. The parent lock is the same one acquired by cheque receipt.
-- Ordinary inserts/updates with no active allocation retain native behavior.
create function private.finance_instrument_guard_sale_item()
returns trigger language plpgsql security definer set search_path='' as $$
declare old_sale uuid; new_sale uuid; v record;
begin
  if tg_op<>'INSERT' then old_sale:=old.sale_id; end if;
  if tg_op<>'DELETE' then new_sale:=new.sale_id; end if;
  if tg_op='UPDATE' and to_jsonb(new)=to_jsonb(old) then return new; end if;
  for v in select s.id,s.branch_id,s.customer_id from public.sales s
    where s.id=old_sale or s.id=new_sale order by s.id for update
  loop
    if exists(select 1 from private.finance_instruments i
      where i.document_id=v.id and i.branch_id=v.branch_id and i.party_id=v.customer_id
        and i.kind='incoming_cheque' and i.state in ('pending','cleared')
        and i.recognition_journal_id is not null)
    then raise exception 'ACTIVE_INSTRUMENT_ALLOCATION'; end if;
  end loop;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
create trigger guard_sale_item_instrument_allocation before insert or update or delete on public.sale_items
for each row execute function private.finance_instrument_guard_sale_item();
revoke all on function private.finance_instrument_guard_sale_item() from public,anon,authenticated,service_role;
