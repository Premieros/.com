'use strict';
// Executed ONLY on the disposable dedicated PostgreSQL CI service.
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {Pool}=require('pg');
const {assertLocalUrl,createLocalPostingLab}=require('./engine.cjs');
const {createReplayLab}=require('./replay.cjs');
const {readFileSync}=require('node:fs'),path=require('node:path');
const connectionString=assertLocalUrl(process.env.SUPABASE_DB_URL);
const centralUrl=new URL(connectionString);centralUrl.pathname='/premier_central_posting_lab';
const centralConnectionString=assertLocalUrl(centralUrl.toString(),'central');
test('Premier native sale, split payments, atomic outbox, retries and stock/accounting parity',async()=>{
 const pool=new Pool({connectionString,max:5}),centralPool=new Pool({connectionString:centralConnectionString,max:5});
 const centralEngine=createLocalPostingLab({mode:'isolated-posting-lab',side:'central',pool:centralPool,connectionString:centralConnectionString});
 const engine=createLocalPostingLab({mode:'isolated-posting-lab',pool,connectionString});
 const actor=process.env.PREMIER_CI_POSTING_ACTOR&&process.env.CI==='true'?
  JSON.parse(process.env.PREMIER_CI_POSTING_ACTOR):{organizationId:randomUUID(),branchId:randomUUID(),userId:randomUUID()};
 assert.ok([actor.organizationId,actor.branchId,actor.userId].every(x=>typeof x==='string'&&/^[0-9a-f-]{36}$/i.test(x)));
 const {organizationId:org,branchId:branch,userId:user}=actor,warehouse=randomUUID(),product=randomUUID(),tag=randomUUID().slice(0,8);
 const db=await pool.connect(),centralDb=await centralPool.connect();
 try{
  async function seed(db){
  await db.query(readFileSync(path.join(__dirname,'schema.sql'),'utf8'));
  await db.query('BEGIN');
  try{
   // Fixture follows existing tests/integration/pos-split-tender-idempotent-cycle.test.ts.
   await db.query("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]'::jsonb,'global',true) on conflict(role) do nothing");
   await db.query("insert into public.organizations(id,name,slug) values($1,'CI Local Posting',$2)",[org,'ci-local-'+tag]);
   await db.query("insert into public.branches(id,name,is_active,organization_id) values($1,'CI Local Branch',true,$2)",[branch,org]);
   await db.query("insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())",[user,'ci-local-'+tag+'@ci.invalid']);
   await db.query("select set_config('app.register_branch','on',true)");
   await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI Local Owner','super_admin',$3,true)",[user,'ci-local-'+tag+'@ci.invalid',branch]);
   await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('app.register_branch','off',true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
   await db.query("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI Local WH',$2,true,true)",[warehouse,branch]);
   await db.query("insert into public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) values($1,false,0,false) on conflict(branch_id) do update set tax_enabled=false,tax_rate=0,allow_negative_stock=false,updated_at=now()",[branch]);
   await db.query("select public.seed_account_mappings($1)",[branch]);
   await db.query("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,'CI Local Product',$2,5,20,20,true,'ready',$3)",[product,'CILOC-'+tag,branch]);
   const seed=await db.query("select public.process_purchase($1,null,$2,$3,25,0,0,25,25,'cash','completed','CI local seed',jsonb_build_array(jsonb_build_object('product_id',$4::text,'quantity',5,'unit_cost',5,'unit_name','piece','batch_number',$5::text))) result",['PUR-LOCAL-'+tag,branch,warehouse,product,'B-'+tag]);
   assert.equal(seed.rows[0].result?.success,true,JSON.stringify(seed.rows[0].result));
   await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');throw e;}
  }
  await seed(db);await seed(centralDb);
  const base={p_client_operation_key:'sale:'+randomUUID(),p_invoice_number:'LOCAL-'+tag,p_branch_id:branch,
   p_warehouse_id:warehouse,p_customer_id:null,p_salesperson_id:user,p_subtotal:20,p_discount_amount:0,p_discount_type:'amount',
   p_tax_amount:0,p_bonus_amount:0,p_total:20,p_payments:[{payment_method:'cash',amount:8},{payment_method:'card',amount:12}],
   p_status:'completed',p_items:[{product_id:product,quantity:1,unit_name:'piece',discount_amount:0,modifier_option_ids:[]}],
   p_shift_id:null,p_order_type:'takeaway',p_table_id:null,p_order_id:null,p_guest_count:1};
  async function counts(conn=db){return (await conn.query("select (select count(*)::int from public.sales where branch_id=$1) sales,(select count(*)::int from local_posting_lab.outbox where branch_id=$1) outbox,(select quantity::float8 from public.inventory where warehouse_id=$2 and product_id=$3) stock",[branch,warehouse,product])).rows[0];}
  assert.deepEqual(await counts(),{sales:0,outbox:0,stock:5});
  await assert.rejects(engine.post({...actor,organizationId:randomUUID()},'split',base),/LOCAL_PERMISSION_DENIED/);
  await assert.rejects(engine.post({...actor,userId:randomUUID()},'split',{...base,p_salesperson_id:null}),/LOCAL_PERMISSION_DENIED/);
  const invalid=await engine.post(actor,'split',{...base,p_payments:[{payment_method:'cash',amount:8},{payment_method:'card',amount:11}]});
  assert.equal(invalid.success,false);
  assert.deepEqual(await counts(),{sales:0,outbox:0,stock:5});
  // A failure after the native RPC but before outbox insertion rolls back all
  // financial/stock effects. Simulate one disk/write failure with a trigger.
  await db.query("create function local_posting_lab.fail_insert() returns trigger language plpgsql as $$ begin raise exception 'CI_OUTBOX_FAILURE'; end $$; create trigger ci_fail BEFORE INSERT ON local_posting_lab.outbox FOR EACH ROW EXECUTE FUNCTION local_posting_lab.fail_insert()");
  await assert.rejects(engine.post(actor,'split',base),/CI_OUTBOX_FAILURE/);
  assert.deepEqual(await counts(),{sales:0,outbox:0,stock:5});
  await db.query('drop trigger ci_fail on local_posting_lab.outbox; drop function local_posting_lab.fail_insert()');

  // Two concurrent devices use one operation key; exactly one native sale and
  // one outbox row. The local PostgreSQL engine allocates the invoice number.
  const results=await Promise.all([engine.post(actor,'split',base),engine.post(actor,'split',base)]);
  assert.ok(results.every(x=>x.success===true&&x.sync_state==='pending'));
  assert.equal(results[0].sale_id,results[1].sale_id);
  assert.equal(results.filter(x=>x.idempotent_replay===true).length,1);
  assert.equal(results[0].invoice_number,'#101');
  assert.deepEqual(await counts(),{sales:1,outbox:1,stock:4});
  await assert.rejects(engine.post(actor,'split',{...base,p_payments:[{payment_method:'cash',amount:9},{payment_method:'card',amount:11}]}),/LOCAL_OPERATION_CONFLICT/);
  const rows=(await db.query(`select
    (select count(*)::int from public.sale_payments where sale_id=$1) tenders,
    (select sum(amount)::float8 from public.sale_payments where sale_id=$1) paid,
    (select coalesce(sum(l.debit-l.credit),0)::float8 from public.journal_entry_lines l join public.journal_entries j on j.id=l.journal_entry_id where j.reference_id=$1) journal_delta,
    (select coalesce(sum(l.debit-l.credit),0)::float8 from public.journal_entry_lines l join public.journal_entries j on j.id=l.journal_entry_id where j.reference_id=$1 and l.account_id=public.resolve_account_key($2,'cash')) cash_net,
    (select coalesce(sum(l.debit-l.credit),0)::float8 from public.journal_entry_lines l join public.journal_entries j on j.id=l.journal_entry_id where j.reference_id=$1 and l.account_id=public.resolve_account_key($2,'bank')) bank_net
   `,[results[0].sale_id,branch])).rows[0];
  assert.equal(rows.tenders,2);assert.equal(rows.paid,20);assert.ok(Math.abs(rows.journal_delta)<1e-5);
  assert.ok(Math.abs(rows.cash_net-8)<1e-5);assert.ok(Math.abs(rows.bank_net-12)<1e-5);

  // Lose the response AFTER a real COMMIT. Reopen using a new connection and
  // repeat exactly the same operation; the outbox and native sale stay unique.
  const lost={...base,p_client_operation_key:'sale:'+randomUUID(),p_invoice_number:'LOST-'+tag};
  const lostEngine=createLocalPostingLab({mode:'isolated-posting-lab',connectionString,pool:{async connect(){
   const client=await pool.connect();
   return {async query(sql,params){const result=await client.query(sql,params);if(sql==='COMMIT')throw Error('CI_LOST_REPLY');return result;},release(err){client.release(err);}};
  }}});
  await assert.rejects(lostEngine.post(actor,'split',lost),/LOCAL_COMMIT_UNCONFIRMED_RETRY_SAME_KEY/);
  const reopened=createLocalPostingLab({mode:'isolated-posting-lab',connectionString,pool});
  const recovered=await reopened.post(actor,'split',lost);
  assert.equal(recovered.idempotent_replay,true);assert.equal(recovered.invoice_number,'#102');
  assert.deepEqual(await counts(),{sales:2,outbox:2,stock:3});
  // Actual original normal cash-sale RPC, not a hand-built sales table.
  const {p_payments:_,...normal}=base;
  const cash=await reopened.post(actor,'normal',{...normal,p_client_operation_key:'sale:'+randomUUID(),p_invoice_number:'CASH-'+tag,p_paid_amount:20,p_payment_method:'cash'});
  assert.equal(cash.success,true,JSON.stringify(cash));assert.equal(cash.invoice_number,'#103');
  assert.deepEqual(await counts(),{sales:3,outbox:3,stock:2});
  const total=(await db.query('select count(*)::int n,count(distinct sale_id)::int distinct_sales from local_posting_lab.outbox where branch_id=$1',[branch])).rows[0];
  assert.deepEqual(total,{n:3,distinct_sales:3});
  // An independent database starts with the same canonical schema and seed.
  // Its receipts are written by the same RPC and operation key, not copied rows.
  assert.deepEqual(await counts(centralDb),{sales:0,outbox:0,stock:5});
  const replay=createReplayLab({mode:'isolated-posting-lab',localConnectionString:connectionString,localPool:pool,central:centralEngine});
  // Central commits, then the connection drops before the local ACK.
  const lostAck=createReplayLab({mode:'isolated-posting-lab',localConnectionString:connectionString,localPool:pool,central:{side:'central',async post(...args){
   await centralEngine.post(...args);throw Error('CI_CENTRAL_REPLY_LOST');
  }}});
  await assert.rejects(lostAck.syncNext(actor),/CI_CENTRAL_REPLY_LOST/);
  assert.deepEqual(await counts(centralDb),{sales:1,outbox:1,stock:4});
  assert.equal((await db.query("select count(*)::int n from local_posting_lab.outbox where acknowledged_at is null")).rows[0].n,3);
  for(let i=0;i<3;i++)assert.equal((await replay.syncNext(actor)).status,'acknowledged');
  assert.deepEqual(await replay.syncNext(actor),{status:'empty'});
  assert.deepEqual(await counts(centralDb),await counts(db));
  assert.equal((await db.query("select count(*)::int n from local_posting_lab.outbox where acknowledged_at is not null and central_sale_id is not null")).rows[0].n,3);
  assert.equal((await engine.post(actor,'split',base)).sync_state,'acknowledged');
  // Compare actual totals by invoice and account key, rather than copying
  // local primary keys (which differ on the two database instances).
  async function projection(conn){return (await conn.query(`select s.invoice_number, s.total::numeric::text total,
    (select coalesce(sum(amount),0)::numeric::text from public.sale_payments where sale_id=s.id) paid,
    (select coalesce(sum(l.debit-l.credit),0)::numeric::text from public.journal_entry_lines l join public.journal_entries j on j.id=l.journal_entry_id where j.reference_id=s.id) journal,
    (select coalesce(sum(l.debit-l.credit),0)::numeric::text from public.journal_entry_lines l join public.journal_entries j on j.id=l.journal_entry_id where j.reference_id=s.id and l.account_id=public.resolve_account_key($1,'cash')) cash,
    (select coalesce(sum(l.debit-l.credit),0)::numeric::text from public.journal_entry_lines l join public.journal_entries j on j.id=l.journal_entry_id where j.reference_id=s.id and l.account_id=public.resolve_account_key($1,'bank')) bank
    from public.sales s where s.branch_id=$1 order by s.invoice_number`,[branch])).rows;}
  assert.deepEqual(await projection(centralDb),await projection(db));
  // Simulate central and local writing independently. The central invoice
  // allocation would diverge: refuse and ROLLBACK the replay, retain pending.
  const competing={...normal,p_client_operation_key:'sale:'+randomUUID(),p_invoice_number:'CENTRAL-'+tag,p_paid_amount:20,p_payment_method:'cash'};
  const independent=await centralEngine.post(actor,'normal',competing);
  const unsynced=await engine.post(actor,'normal',{...competing,p_client_operation_key:'sale:'+randomUUID(),p_invoice_number:'OFFLINE-'+tag});
  assert.equal(independent.invoice_number,'#104');assert.equal(unsynced.invoice_number,'#104');
  const beforeConflict=await counts(centralDb);
  await assert.rejects(replay.syncNext(actor),/LOCAL_INVOICE_RECONCILIATION_REQUIRED/);
  assert.deepEqual(await counts(centralDb),beforeConflict);
  assert.equal((await db.query("select count(*)::int n from local_posting_lab.outbox where acknowledged_at is null")).rows[0].n,1);
 }finally{db.release();centralDb.release();await pool.end();await centralPool.end();}
});
