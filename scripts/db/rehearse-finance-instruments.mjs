import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
const id=(n)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const s=(n)=>"'"+id(n)+"'";
await db.exec(`
create role anon; create role authenticated; create role service_role; create schema auth; create schema private;
create function auth.uid() returns uuid language sql stable as $$select ${s(9)}::uuid$$;
create function public.can_permission(text) returns boolean language sql stable as $$select coalesce(current_setting('proof.allowed',true),'yes')='yes'$$;
create function public.user_may_access_branch(uuid) returns boolean language sql stable as $$select $1=${s(1)}::uuid$$;
create table branches(id uuid primary key);
create table sales(id uuid primary key,branch_id uuid,customer_id uuid,is_archived boolean default false,total numeric default 200,paid_amount numeric,refunded_amount numeric,status text default 'completed');
create table purchases(id uuid primary key,branch_id uuid,supplier_id uuid,total numeric default 300,paid_amount numeric,returned_amount numeric,status text default 'completed');
create table journal_entries(id uuid primary key default gen_random_uuid(),branch_id uuid,posting_status text,entry_date date,reference_type text,reference_id uuid,reversal_of uuid,reference_number text,description text,entry_number text default 'JE',created_by uuid,correlation_id uuid);
create table journal_entry_lines(journal_entry_id uuid,account_id uuid,debit numeric,credit numeric,id bigint generated always as identity,customer_id uuid,supplier_id uuid,note text);
create table chart_of_accounts(id uuid primary key,branch_id uuid,account_type text,is_active boolean default true);
create table treasury_accounts(account_id uuid,branch_id uuid,account_type text);
create function private.assert_accounting_period_postable(uuid,date) returns void language plpgsql as $$begin
 if $2 <= '2026-12-13'::date then raise exception 'PERIOD_CLOSED'; end if;
end$$;
create function public.next_document_number(text) returns jsonb language sql as $$select jsonb_build_object('number','REV-'||gen_random_uuid())$$;
create function public.log_audit_action(uuid,text,text,uuid,jsonb) returns void language sql as $$select$$;
create function suppress_bad_link_reversal_lines() returns trigger language plpgsql as $$begin
 if exists(select 1 from public.journal_entries j where j.id=new.journal_entry_id and j.description like '%bad amounts') then return null; end if;
 return new;
end$$;
create trigger suppress_bad_link_reversal_lines before insert on journal_entry_lines for each row execute function suppress_bad_link_reversal_lines();
insert into branches values (${s(1)}),(${s(2)});
insert into sales values (${s(3)},${s(1)},${s(4)},false);
insert into purchases values (${s(5)},${s(1)},${s(6)});
insert into treasury_accounts values (${s(17)},${s(1)},'bank');
`);
const canonical = readFileSync('supabase/migrations/20261011063245_phase5b_period_lock_and_journal_reversal.sql','utf8');
const reversalStart = canonical.indexOf('create or replace function public.reverse_journal_entry(');
const reversalEnd = canonical.indexOf('revoke execute on function public.reverse_journal_entry', reversalStart);
assert(reversalStart >= 0 && reversalEnd > reversalStart);
await db.exec(canonical.slice(reversalStart,reversalEnd));
await db.exec(readFileSync('supabase/proposals/finance_instruments_register.sql','utf8'));
const draft=(n=10,kind='incoming_cheque',party=4,doc=3,branch=1) =>
  db.query(`select finance_instrument_save_draft(${s(n)},${s(branch)},'${kind}','X${n}',${s(party)},${s(doc)},123.45,'2026-12-14','2026-12-31') as v`);
const action=(n,key,verb,j)=>db.query(`select finance_instrument_link_event(${s(n)},${s(key)},'${verb}',${s(j)}) as v`);
const journal=async (n,type,ref,debit=15,credit=16,reversal=null,branch=1)=>await db.exec(`
insert into journal_entries values(${s(n)},${s(branch)},'POSTED','2026-12-14','${type}',${s(ref)},${reversal?s(reversal):'null'},null,null);
insert into journal_entry_lines values(${s(n)},${s(debit)},123.45,0),(${s(n)},${s(credit)},0,123.45);
`);
await assert.rejects(draft(11,'incoming_cheque',4,3,2),/NOT_ALLOWED/);
await assert.rejects(draft(11,'incoming_cheque',6,3),/DOCUMENT_SCOPE/);
assert.equal((await draft()).rows[0].v,(await draft()).rows[0].v);
await assert.rejects(draft(10,'note_payable',6,5),/REQUEST_CONFLICT/);
await journal(20,'finance_instrument_recognition',10,17);
await assert.rejects(action(10,30,'receive',20),/RECOGNITION_MOVES_TREASURY/);
await journal(21,'finance_instrument_recognition',10);
assert.equal((await action(10,31,'receive',21)).rows[0].v,'pending');
assert.equal((await action(10,31,'receive',21)).rows[0].v,'pending');
await assert.rejects(action(10,31,'return',21),/REQUEST_CONFLICT/);
await journal(22,'finance_instrument_settlement',10);
await assert.rejects(action(10,32,'clear',22),/BANK_EVIDENCE_REQUIRED/);
await journal(23,'finance_instrument_settlement',10,17);
assert.equal((await action(10,33,'clear',23)).rows[0].v,'cleared');
await draft(11,'note_payable',6,5);
await journal(25,'finance_instrument_recognition',11);
await action(11,35,'issue',25);
const returnNote = (request) => db.query(
  'select public.finance_instrument_return_pending($1,$2,$3,$4) v',
  [id(11),id(request),'CI note returned','2026-12-14']);
assert.equal((await returnNote(36)).rows[0].v,'returned');
assert.equal((await returnNote(36)).rows[0].v,'returned');
await assert.rejects(returnNote(37),/INVALID_INSTRUMENT_TRANSITION/);
const position=(i)=>db.query(`select private.finance_instrument_invoice_position(${s(i)}) v`);
assert.deepEqual((await position(10)).rows[0].v,{native_paid:0,instrument_paid:123.45,effective_paid:123.45,open:76.55,settlement_state:'partial'});
assert.equal((await position(11)).rows[0].v.instrument_paid,0);
await draft(12,'note_payable',6,5);
const preflight=(i)=>db.query(`select private.finance_instrument_allocation_preflight(${s(i)}) v`);
await assert.rejects(preflight(12),/ACCOUNT_MAPPING_REQUIRED/);
await db.exec(`insert into chart_of_accounts values (${s(50)},${s(1)},'liability',true),(${s(51)},${s(1)},'liability',true),(${s(52)},${s(2)},'liability',true);
insert into private.finance_instrument_posting_accounts values (${s(1)},'note_payable',${s(50)},${s(52)});`);
await assert.rejects(preflight(12),/ACCOUNT_MAPPING_REQUIRED/);
await db.exec(`update private.finance_instrument_posting_accounts set holding_account_id=${s(51)};
update purchases set paid_amount=100,returned_amount=30 where id=${s(5)};`);
assert.equal((await preflight(12)).rows[0].v.open_before,170);
await draft(13,'outgoing_cheque',6,5);
await db.exec(`update private.finance_instruments set state='pending' where id=${s(13)};`);
await assert.rejects(preflight(12),/PAYMENT_EXCEEDS_AVAILABLE_INVOICE/);
await db.exec(`update private.finance_instruments set state='returned' where id=${s(13)};
update purchases set status='cancelled' where id=${s(5)};`);
await assert.rejects(preflight(12),/DOCUMENT_SCOPE/);
await db.exec(`update purchases set status='completed' where id=${s(5)};`);

await journal(27,'finance_instrument_recognition',12);
await action(12,38,'issue',27);
assert.equal((await position(12)).rows[0].v.open,46.55);
await db.exec(`update purchases set paid_amount=146.55 where id=${s(5)};`);
assert.equal((await position(12)).rows[0].v.settlement_state,'paid');
await db.exec(`update purchases set paid_amount=146.56 where id=${s(5)};`);
await assert.rejects(position(12),/COMPETING_LEGACY_PAYMENT/);
await db.exec(`update purchases set paid_amount=100 where id=${s(5)};`);
const nativeReturn=(request,reason)=>db.query(`select finance_instrument_return_pending(${s(12)},${s(request)},'${reason}','2026-12-14') as v`);
await assert.rejects(nativeReturn(39,'bad amounts'),/JOURNAL_AMOUNT/);
assert.equal((await db.query(`select count(*)::int n from journal_entries where reversal_of=${s(27)}`)).rows[0].n,0);
assert.equal((await nativeReturn(39,'returned note')).rows[0].v,'returned');
assert.equal((await nativeReturn(39,'returned note')).rows[0].v,'returned');
await assert.rejects(nativeReturn(39,'different reason'),/REQUEST_CONFLICT/);
assert.equal((await position(12)).rows[0].v.open,170);
assert.equal((await position(12)).rows[0].v.native_paid,100);
assert.equal((await db.query(`select count(*)::int n from journal_entries where reversal_of=${s(27)}`)).rows[0].n,1);
await assert.rejects(db.query(`select * from finance_instrument_register(${s(2)})`),/NOT_ALLOWED/);
assert.equal((await db.query(`select count(*)::int n from finance_instrument_register(${s(1)})`)).rows[0].n,4);

await db.exec(readFileSync('supabase/proposals/finance_instrument_document_locking.sql','utf8'));
// Existing recognized sale allows native receipts only in instrument-adjusted headroom.
await db.exec(`update sales set paid_amount=76.55 where id=${s(3)}`);
await assert.rejects(db.exec(`update sales set paid_amount=76.56 where id=${s(3)}`),/PAYMENT_EXCEEDS_AVAILABLE_INVOICE/);
await assert.rejects(db.exec(`update sales set refunded_amount=1 where id=${s(3)}`),/ACTIVE_INSTRUMENT_ALLOCATION/);
await assert.rejects(db.exec(`delete from sales where id=${s(3)}`),/ACTIVE_INSTRUMENT_ALLOCATION/);
// Payment-like writes that arrive first prevent later instrument recognition.
await draft(14,'note_payable',6,5);
await journal(28,'finance_instrument_recognition',14);
await db.exec(`update purchases set paid_amount=147 where id=${s(5)}`);
await assert.rejects(action(14,41,'issue',28),/PAYMENT_EXCEEDS_AVAILABLE_INVOICE/);
await db.exec(`update purchases set paid_amount=100 where id=${s(5)}`);
assert.equal((await action(14,41,'issue',28)).rows[0].v,'pending');
await assert.rejects(db.exec(`update purchases set returned_amount=31 where id=${s(5)}`),/ACTIVE_INSTRUMENT_ALLOCATION/);
assert.equal((await db.query(`select finance_instrument_return_pending(${s(14)},${s(42)},'returned note','2026-12-14') v`)).rows[0].v,'returned');
await db.exec(`update purchases set returned_amount=31 where id=${s(5)}`);
assert.equal((await db.query(`select returned_amount n from purchases where id=${s(5)}`)).rows[0].n,'31');


await db.exec(readFileSync('supabase/proposals/finance_instrument_read_adapter.sql','utf8'));
await db.exec(`
alter table sales enable row level security;
alter table purchases enable row level security;
create policy fixture_sales on sales for select to authenticated using (coalesce(current_setting('proof.doc_visible',true),'yes')='yes');

create policy fixture_purchases on purchases for select to authenticated using (coalesce(current_setting('proof.doc_visible',true),'yes')='yes');
grant select on sales,purchases to authenticated;
grant usage on schema auth to authenticated;
`);
const readInvoices=(side,branch,party,doc)=>db.query(`select * from finance_instrument_read_invoice('${side}',${s(branch)},${s(party)},${s(doc)})`);
await db.exec('set role authenticated');
assert.equal((await readInvoices('ar',1,4,3)).rows[0].instrument_state,'cleared');
assert.equal((await readInvoices('ap',1,6,5)).rows.filter(r=>r.instrument_state==='returned').length,3);
assert.equal((await readInvoices('ar',2,4,3)).rows.length,0);
assert.equal((await readInvoices('ar',1,6,3)).rows.length,0);
assert.equal((await readInvoices('ap',1,6,3)).rows.length,0);
await db.exec("set proof.doc_visible='no'");
assert.equal((await readInvoices('ar',1,4,3)).rows.length,0);
await db.exec("reset proof.doc_visible; set proof.allowed='no'");
assert.equal((await readInvoices('ar',1,4,3)).rows.length,0);
await db.exec("reset proof.allowed");
await assert.rejects(db.query('select created_by from private.finance_instruments'),/permission denied/);
await db.exec('set role anon');
await assert.rejects(readInvoices('ar',1,4,3),/permission denied/);
await db.exec('reset role');

await db.exec('set proof.allowed = \'no\'');
await assert.rejects(db.query(`select * from finance_instrument_register(${s(1)})`),/NOT_ALLOWED/);
await db.exec('set role authenticated');
await assert.rejects(db.query(`select * from finance_instrument_register(${s(1)})`),/permission denied/);
console.log('PASS: isolated PostgreSQL instrument drafts, replay, no-bank recognition, linked settlement/return, branch/document/permission denials');
await db.close();
