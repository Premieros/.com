import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { Client } = require(process.env.PG_CLIENT_MODULE || 'pg');
// TCP is allowed only for this fixed GitHub PR fixture. No external URI,
 // linked database, or supplied production credential is accepted.
const ci = !process.env.FINANCE_TEST_SOCKET && process.env.GITHUB_ACTIONS === 'true'
  && process.env.GITHUB_EVENT_NAME === 'pull_request'
  && process.env.GITHUB_HEAD_REF === 'work/premier-finance-instruments-contract'
  && process.env.FINANCE_PR_DISPOSABLE_DB === '1';
const socket = process.env.FINANCE_TEST_SOCKET;
if (!ci && !socket?.startsWith('/tmp/')) throw new Error('Disposable /tmp socket or dedicated PR service required');
const config = ci
  ? { host: '127.0.0.1', user: 'postgres', password: 'finance_fixture_only', database: 'finance_fixture', port: 5432 }
  : { host: socket, user: process.env.USER || 'postgres', database: 'postgres', port: Number(process.env.FINANCE_TEST_PORT || 5432) };
Object.assign(config, { connectionTimeoutMillis: 5000, statement_timeout: 10000 });
const open = async () => { const c = new Client(config); await c.connect(); return c; };
const one = await open(); const two = await open(); const inspector = await open();
try {
const pid = Number((await two.query('select pg_backend_pid() pid')).rows[0].pid);
const db = { exec: sql => one.query(sql) };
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

await db.exec(readFileSync('supabase/proposals/finance_instrument_document_locking.sql','utf8'));
await db.exec(`insert into chart_of_accounts values (${s(50)},${s(1)},'asset',true),(${s(51)},${s(1)},'asset',true),(${s(52)},${s(1)},'liability',true),(${s(53)},${s(1)},'liability',true);
insert into private.finance_instrument_posting_accounts values (${s(1)},'incoming_cheque',${s(50)},${s(51)}),(${s(1)},'note_payable',${s(52)},${s(53)});`);
const create = (n,kind,party,document)=>one.query(`select finance_instrument_save_draft(${s(n)},${s(1)},'${kind}','X${n}',${s(party)},${s(document)},123.45,'2026-12-14','2026-12-31')`);
const journal = (n,i)=>one.query(`insert into journal_entries(id,branch_id,posting_status,entry_date,reference_type,reference_id) values (${s(n)},${s(1)},'POSTED','2026-12-14','finance_instrument_recognition',${s(i)});
insert into journal_entry_lines(journal_entry_id,account_id,debit,credit) values (${s(n)},${s(15)},123.45,0),(${s(n)},${s(16)},0,123.45);`);
const locked = async () => {
  for(let i=0;i<100;i++) {
    const {rows}=await inspector.query('select cardinality(pg_blocking_pids($1)) n',[pid]);
    if(Number(rows[0].n)>0) return;
    await new Promise(r=>setTimeout(r,10));
  }
  throw new Error('Second transaction did not wait for the shared native document row');
};
const finishPending = (n,k,a,j)=>`select finance_instrument_link_event(${s(n)},${s(k)},'${a}',${s(j)})`;
await create(10,'incoming_cheque',4,3); await journal(20,10);
// Financial receipt waits behind recognition, then RAISE with refreshed headroom.
await one.query('begin'); await one.query(finishPending(10,30,'receive',20));
const payment = two.query(`update sales set paid_amount=100 where id=${s(3)}`).then(()=>null,e=>e);
await locked(); await one.query('commit');
assert.match((await payment)?.message ?? '',/PAYMENT_EXCEEDS_AVAILABLE_INVOICE/);
await create(11,'note_payable',6,5); await journal(21,11);
// Recognition waits behind the native payment lock, and revalidates new paid.
await one.query('begin'); await one.query(`update purchases set paid_amount=200 where id=${s(5)}`);
const recognition = two.query(finishPending(11,31,'issue',21)).then(()=>null,e=>e);
await locked(); await one.query('commit');
assert.match((await recognition)?.message ?? '',/PAYMENT_EXCEEDS_AVAILABLE_INVOICE/);
await one.query(`update purchases set paid_amount=100 where id=${s(5)}`);
await one.query(finishPending(11,31,'issue',21));
// Native contra update waits until reversal atomically releases the allocation.
await one.query('begin');
await one.query(`select finance_instrument_return_pending(${s(11)},${s(32)},'returned note','2026-12-14')`);
const refund = two.query(`update purchases set returned_amount=1 where id=${s(5)}`);
await locked(); await one.query('commit'); assert.equal((await refund).rowCount,1);


await one.query("set timezone='Africa/Cairo'");
await one.query(`
alter table journal_entries alter column posting_status set default 'POSTED';
alter table chart_of_accounts add column code text;
alter table sales add column created_at timestamptz default now();
create table customers(id uuid primary key,branch_id uuid,customer_type text);
create table customer_payments(id uuid primary key default gen_random_uuid(),customer_id uuid,branch_id uuid,amount numeric,payment_method text,sale_id uuid,reference_number text,notes text,created_by uuid);
insert into customers values (${s(4)},${s(1)},'customer');
update chart_of_accounts set code=case id when ${s(50)} then '1100' when ${s(51)} then '1120' else 'other' end;
insert into chart_of_accounts values(${s(70)},${s(1)},'asset',true,'1000');
insert into treasury_accounts values(${s(70)},${s(1)},'cash');
create function public.resolve_account_key(uuid,text,text) returns uuid language sql stable as $fixture$
 select id from public.chart_of_accounts where branch_id=$1
 and code=coalesce($3,case $2 when 'ar' then '1100' when 'cash' then '1000' end)
 limit 1
$fixture$;
insert into sales(id,branch_id,customer_id,total,paid_amount,refunded_amount) values(${s(7)},${s(1)},${s(4)},200,0,0);
-- Keep unrelated earlier fixture receivable from competing in canonical FIFO.
update sales set created_at=now()+interval '1 day' where id=${s(3)};
`);
const getNativeBody=(path,name)=>{
 const source=readFileSync(path,'utf8');
 const start=source.indexOf('CREATE OR REPLACE FUNCTION public.'+name+'(');
 assert(start>=0);
 const functionEnd=source.indexOf('$function$;',start);
 assert(functionEnd>start);
 return source.slice(start,functionEnd)+'$function$;';
};
await one.query(getNativeBody('supabase/migrations/026_d8_audit.sql','_post_journal_entry'));
await one.query(getNativeBody('supabase/migrations/20261027191000_enforce_financial_rpc_branch_authorization.sql','receive_payment'));
await one.query(readFileSync('supabase/proposals/finance_instrument_cheque_write.sql','utf8'));
const sqlReceived=`select finance_instrument_receive_cheque(${s(60)},${s(61)}) id`;
await assert.rejects(one.query(sqlReceived),/NOT_ALLOWED/);
await one.query(`select finance_instrument_save_draft(${s(60)},${s(1)},'incoming_cheque','CHK-NO-CASH',${s(4)},${s(7)},125,current_date,current_date+15)`);
const result=await one.query(sqlReceived); const recognitionId=result.rows[0].id;
assert.equal((await one.query(sqlReceived)).rows[0].id,recognitionId);
// Real PostgreSQL executes the generic native reversal RPC too. It must
// reject the allocation-owned journal, while an unrelated posting can reverse.
const reverseGeneric = async (entry) => (await one.query(
  "select public.reverse_journal_entry($1,'generic finance proof',current_date) v",[entry])).rows[0].v;
assert.deepEqual(await reverseGeneric(recognitionId), {
  success:false,error:'TRANSACTION_FAILED',detail:'INSTRUMENT_REVERSAL_REQUIRES_ATOMIC_RETURN'
});
assert.equal((await one.query('select count(*)::int n from journal_entries where reversal_of=$1',[recognitionId])).rows[0].n,0);
const ordinary = (await one.query(`select public._post_journal_entry(${s(1)},'ci_ordinary',${s(79)},'ORD','ordinary reconciliation',
  jsonb_build_array(jsonb_build_object('account_code','1120','debit',5,'credit',0),
    jsonb_build_object('account_code','1100','debit',0,'credit',5))) id`)).rows[0].id;
assert.equal((await reverseGeneric(ordinary)).success,true);
assert.equal((await one.query('select count(*)::int n from journal_entries where reversal_of=$1',[ordinary])).rows[0].n,1);

await assert.rejects(one.query(`select finance_instrument_receive_cheque(${s(60)},${s(62)})`),/INVALID_INSTRUMENT_TRANSITION/);
const accounts=(await one.query('select a.code,l.debit,l.credit,l.customer_id from journal_entry_lines l join chart_of_accounts a on a.id=l.account_id where l.journal_entry_id=$1 order by a.code',[recognitionId])).rows;
assert.deepEqual(accounts.map(a=>({...a,debit:Number(a.debit),credit:Number(a.credit)})),[{code:'1100',debit:0,credit:125,customer_id:id(4)},{code:'1120',debit:125,credit:0,customer_id:null}]);
const readPosition=async()=> (await one.query(`select private.finance_instrument_invoice_position(${s(60)}) v`)).rows[0].v;
assert.equal((await readPosition()).open,75);
assert.equal((await readPosition()).native_paid,0);
assert.equal((await one.query('select count(*)::int n from customer_payments')).rows[0].n,0);
// Actual canonical FIFO cash writer: attempted native cash above adjusted due must roll back inside its own function.
let cash=(await one.query(`select receive_payment(${s(4)},${s(1)},76,'cash',null,null) v`)).rows[0].v;
assert.equal(cash.success,false);
assert.equal((await one.query('select count(*)::int n from customer_payments')).rows[0].n,0);
cash=(await one.query(`select receive_payment(${s(4)},${s(1)},75,'cash',null,null) v`)).rows[0].v;
assert.equal(cash.success,true);
assert.equal((await readPosition()).open,0);
assert.equal((await readPosition()).native_paid,75);
const cashTotal=async()=> (await one.query(`select sum(debit-credit)::numeric n from journal_entry_lines where account_id=${s(70)}`)).rows[0].n;
const beforeCash=await cashTotal();
assert.equal(Number(beforeCash),75);
await one.query(`select finance_instrument_return_pending(${s(60)},${s(63)},'bank returned item',current_date)`);
await one.query(`select finance_instrument_return_pending(${s(60)},${s(63)},'bank returned item',current_date)`);
assert.equal((await readPosition()).open,125);
assert.equal((await readPosition()).native_paid,75);
assert.equal(await cashTotal(),beforeCash);
assert.equal((await one.query('select count(*)::int n from journal_entries where reversal_of=$1',[recognitionId])).rows[0].n,1);
assert.equal((await one.query('select count(*)::int n from private.finance_instrument_reversal_permits')).rows[0].n,0);
console.log('PASS: ordinary native reversal, guarded instrument reversal, AR recognition, cash receive, and idempotent atomic return');
await one.query(readFileSync('supabase/proposals/finance_instrument_read_adapter.sql','utf8'));
await one.query(`alter table sales enable row level security;
alter table purchases enable row level security;
create policy fixture_sales on sales for select to authenticated using (coalesce(current_setting('proof.doc_visible',true),'yes')='yes');
create policy fixture_purchases on purchases for select to authenticated using (coalesce(current_setting('proof.doc_visible',true),'yes')='yes');
grant select on sales,purchases to authenticated;
grant usage on schema auth to authenticated;`);
const read=(side,branch,party,invoice)=>two.query(`select * from finance_instrument_read_invoice('${side}',${s(branch)},${s(party)},${s(invoice)})`);
await two.query('set role authenticated');
assert.equal((await read('ar',1,4,3)).rows[0].instrument_state,'pending');
assert.equal((await read('ap',1,6,5)).rows[0].instrument_state,'returned');
assert.equal((await read('ar',2,4,3)).rowCount,0);
assert.equal((await read('ar',1,6,3)).rowCount,0);
await two.query("set proof.doc_visible='no'");
assert.equal((await read('ar',1,4,3)).rowCount,0);
await two.query("reset proof.doc_visible; set proof.allowed='no'");
assert.equal((await read('ar',1,4,3)).rowCount,0);
await assert.rejects(two.query('select created_by from private.finance_instruments'),/permission denied/);
await two.query('set role anon');
await assert.rejects(read('ar',1,4,3),/permission denied/);
console.log('PASS: authenticated native invoice read inherits source RLS, branch, party and role checks');
console.log('PASS: 3 overlapping PostgreSQL sessions ordered via native row locks');
} finally {
  await Promise.allSettled([one.end(),two.end(),inspector.end()]);
}
