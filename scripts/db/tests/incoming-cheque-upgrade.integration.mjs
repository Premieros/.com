// Synthetic preexisting AR/AP transactions, before proposal installation.
// Rehearse atomic DDL failure/rollback, not destructive post-commit rollback.
// This is intentionally separate from the signed HTTP/lifecycle test.
import assert from 'node:assert/strict';
import { randomUUID,createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { REHEARSAL_SNAPSHOT_SQL } from '../stage-erp-security-candidates.mjs';
const url='postgresql://postgres:postgres@localhost:5432/postgres';
assert.ok(process.env.CI==='true' && process.env.GITHUB_ACTIONS==='true'
  && process.env.INCOMING_CHEQUE_UPGRADE_CI_ONLY==='true' && process.env.SUPABASE_DB_URL===url);
const db=new pg.Client({connectionString:url});
await db.connect();
const q=(sql,args=[])=>db.query(sql,args);
const scalar=async(sql,args=[]) => (await q(sql,args)).rows[0].result;
const proposalNames=[
  'finance_instruments_register','finance_instrument_document_locking','finance_instrument_cheque_write',
  'finance_instrument_cheque_clear','finance_instrument_cleared_cheque_return','finance_incoming_cheque_record',
  'finance_incoming_cheque_list','finance_incoming_cheque_allocations_as_of','finance_incoming_cheque_aging_candidate',
  'finance_incoming_cheque_aging_summary_candidate','finance_incoming_cheque_open_invoices_candidate',
  'finance_incoming_cheque_collection_candidate','finance_incoming_cheque_employee_aging_candidate',
  'finance_incoming_cheque_collection_choices','finance_incoming_cheque_attempts','finance_incoming_cheque_journal_evidence',
  'finance_incoming_cheque_lifecycle_choices','finance_organization_addon_controls',
  'finance_incoming_cheque_api_grants_CI_ONLY','finance_organization_addon_grants_CI_ONLY'
];
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const ident=v=>'"'+v.replaceAll('"','""')+'"';
const oldTables=async()=>(await q(`select n.nspname schema,c.relname name from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('public','private') and c.relkind in ('r','p') order by 1,2`)).rows;
const dataSnapshot=async(tables)=>{
  const result=[];
  for(const {schema,name} of tables){
    // CI fixture data only. Hash rows including every column, in canonical
    // JSON text order; never reveal fixture row contents in logs.
    const digest=await scalar(`select jsonb_build_object('n',count(*),'md5',md5(coalesce(string_agg(to_jsonb(t)::text,E'\\n' order by to_jsonb(t)::text),''))) result from ONLY ${ident(schema)}.${ident(name)} t`);
    result.push({schema,name,...digest});
  }
  return result;
};
const metadata=async()=>{
  const objects=(await q(REHEARSAL_SNAPSHOT_SQL)).rows[0].snapshot;
  const triggers=await scalar(`select coalesce(jsonb_agg(jsonb_build_object('id',t.oid,'definition',pg_get_triggerdef(t.oid),'enabled',t.tgenabled) order by t.oid),'[]'::jsonb) result
    from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','private') and not t.tgisinternal`);
  const constraints=await scalar(`select coalesce(jsonb_agg(jsonb_build_object('id',c.oid,'definition',pg_get_constraintdef(c.oid),'validated',c.convalidated) order by c.oid),'[]'::jsonb) result
    from pg_constraint c join pg_namespace n on n.oid=c.connamespace where n.nspname in ('public','private')`);
  return {objects,triggers,constraints};
};
try {
  assert.equal(await scalar('select auth.is_ci_stub() result'),true);
  assert.equal(await scalar("select to_regprocedure('public.finance_incoming_cheque_attempt(uuid,uuid,uuid,uuid,text,text,jsonb)') is null result"),true);
  await q('BEGIN');
  await q("SET LOCAL TIME ZONE 'Africa/Cairo'");
  const [org,branch,actor,customer,supplier,sale,purchase,treasury,arAttempt,apAttempt]=Array.from({length:10},()=>randomUUID());
  await q("insert into public.organizations(id,name,slug) values($1,'CI legacy upgrade',$1::uuid::text)",[org]);
  await q("insert into public.branches(id,name,organization_id,is_active) values($1,'CI legacy upgrade',$2,true)",[branch,org]);
  await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
  await q("select set_config('app.register_branch','on',true)");
  await q('insert into auth.users(id,email) values($1,$2)',[actor,actor+'@ci.invalid']);
  await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI legacy actor','super_admin',$3,true)",[actor,actor+'@ci.invalid',branch]);
  await q("select set_config('app.register_branch','off',true),set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[actor,JSON.stringify({sub:actor,role:'authenticated'})]);
  await q('select public.seed_account_mappings($1)',[branch]);
  await q("insert into public.customers(id,name,branch_id,customer_type) values($1,'CI old customer',$2,'employee')",[customer,branch]);
  await q("insert into public.suppliers(id,name,branch_id) values($1,'CI old supplier',$2)",[supplier,branch]);
  await q("insert into public.sales(id,branch_id,customer_id,cashier_id,invoice_number,subtotal,total,paid_amount,payment_method,status,created_at) values($1,$2,$3,$4,$5,100,100,0,'credit','completed',now()-interval '32 days')",[sale,branch,customer,actor,'CI-'+sale]);
  await q("insert into public.purchases(id,invoice_number,branch_id,supplier_id,status,total,paid_amount,created_at) values($1,$2,$3,$4,'completed',100,0,now()-interval '32 days')",[purchase,'CI-'+purchase,branch,supplier]);
  await q("insert into public.treasury_accounts(id,branch_id,account_id,account_type,account_name,opening_balance) values($1,$2,public.resolve_account_key($2,'cash'),'cash','CI legacy cash',100) on conflict(branch_id,account_id) do update set opening_balance=100",[treasury,branch]);
  const account=await scalar("select id result from public.treasury_accounts where branch_id=$1 and account_id=public.resolve_account_key($1,'cash')",[branch]);
  const authenticated=async(sql,args)=>{await q('SET LOCAL ROLE authenticated');try{return await scalar(sql,args);}finally{await q('RESET ROLE');}};
  const pay=(op,kind,party,mode,payload)=>authenticated('select public.guard_accounting_payment($1,$2,$3,$4,$5,$6,$7) result',[op,actor,branch,kind,party,mode,payload]);
  const ar={amount:20,invoice_id:sale,method:'cash',notes:null},ap={amount:14,invoice_id:purchase,account_id:account,notes:null};
  const arPosted=await pay(arAttempt,'ar',customer,'submit',ar),apPosted=await pay(apAttempt,'ap',supplier,'submit',ap);
  assert.equal(arPosted.status,'posted');assert.equal(apPosted.status,'posted');
  const reports=async(date)=>({
    ar:await authenticated('select public.get_ar_aging($1,$2::date) result',[branch,date]),
    ap:await authenticated('select public.get_ap_aging($1,$2::date) result',[branch,date]),
    summary:await authenticated('select public.get_aging_summary($1,$2::date) result',[branch,date]),
    openAR:await authenticated("select public.get_open_invoices($1,'ar',$2::date) result",[branch,date]),
    openAP:await authenticated("select public.get_open_invoices($1,'ap',$2::date) result",[branch,date]),
    employees:await authenticated('select public.get_employee_receivable_balances($1,$2::date) result',[branch,date]),
    statement:await authenticated("select public.get_party_statement($1,'ar',$3,null,$2::date) result",[branch,date,customer])
  });
  const today=await scalar('select current_date::text result');
  const yesterday=await scalar('select (current_date-1)::text result');
  const before=[await reports(today),await reports(yesterday)];
  assert.equal(Number(before[0].summary.ar_open),80);assert.equal(Number(before[0].summary.ap_open),86);
  assert.equal(before[0].openAR.length,1);assert.equal(before[0].openAP.length,1);
  const tables=await oldTables(), initialRows=await dataSnapshot(tables), initialMetadata=await metadata();
  await q('SAVEPOINT upgrade_candidate');
  for(const name of proposalNames) await q(await readFile('supabase/proposals/'+name+'.sql','utf8'));
  assert.notEqual(hash(await metadata()),hash(initialMetadata),'candidate must actually change metadata');
  assert.deepEqual(await dataSnapshot(tables),initialRows,'upgrade changed existing physical rows');
  for(const [i,date] of [today,yesterday].entries()){
    const after=await reports(date);
    assert.equal(Number(after.openAR[0].native_paid),20);
    assert.equal(Number(after.openAR[0].instrument_paid),0);
    after.openAR=after.openAR.map(({native_paid,instrument_paid,...row})=>row);
    assert.deepEqual(after,before[i],'legacy report drift after upgrade');
  }
  assert.deepEqual(await pay(arAttempt,'ar',customer,'resolve',null),arPosted);
  assert.deepEqual(await pay(apAttempt,'ap',supplier,'resolve',null),apPosted);
  assert.deepEqual(await pay(arAttempt,'ar',customer,'submit',ar),arPosted);
  assert.deepEqual(await pay(apAttempt,'ap',supplier,'submit',ap),apPosted);
  assert.deepEqual(await dataSnapshot(tables),initialRows,'replaying preexisting attempts changed ledger');
  // Deliberately fail within the same migration transaction; rollback to
  // pre-install savepoint must restore all catalog metadata and old rows.
  await assert.rejects(q("select 1/0"),/division by zero/);
  await q('ROLLBACK TO SAVEPOINT upgrade_candidate');
  assert.equal(hash(await metadata()),hash(initialMetadata),'rollback metadata drift');
  assert.deepEqual(await dataSnapshot(tables),initialRows,'rollback changed old rows');
  assert.deepEqual([await reports(today),await reports(yesterday)],before);
  assert.equal(await scalar("select to_regprocedure('public.finance_incoming_cheque_attempt(uuid,uuid,uuid,uuid,text,text,jsonb)') is null result"),true);
  console.log('PASS preexisting AR/AP receipts, reporting, exact attempt replay, all existing table rows unchanged, and atomic migration failure rollback metadata restored. No hosted DB.');
}finally{
  await q('ROLLBACK');await db.end();
}
