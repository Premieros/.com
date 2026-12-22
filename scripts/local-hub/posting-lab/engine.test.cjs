'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {prepare,assertLocalUrl,createLocalPostingLab}=require('./engine.cjs');
const actor={organizationId:randomUUID(),branchId:randomUUID(),userId:randomUUID()};
function payload(){return {p_client_operation_key:'sale:'+randomUUID(),p_invoice_number:'LOCAL-1',p_branch_id:actor.branchId,
 p_warehouse_id:randomUUID(),p_customer_id:null,p_salesperson_id:actor.userId,p_subtotal:20,p_discount_amount:0,
 p_discount_type:'amount',p_tax_amount:0,p_bonus_amount:0,p_total:20,p_paid_amount:20,p_payment_method:'cash',p_status:'completed',
 p_items:[{product_id:randomUUID(),unit_name:'piece',quantity:1,unit_price:20,discount_amount:0,bonus_quantity:0,total:20,modifier_option_ids:[]}],
 p_shift_id:null,p_order_type:'takeaway',p_table_id:null,p_order_id:null,p_guest_count:1};}
test('only dedicated loopback database and explicit laboratory mode',()=>{
 const valid='postgresql://postgres:postgres@127.0.0.1:5432/premier_local_posting_lab';
 assert.equal(assertLocalUrl(valid),valid);
 for(const url of ['postgresql://postgres:postgres@example.com/premier_local_posting_lab','postgresql://postgres@localhost/postgres','postgresql://postgres@localhost/premier_local_posting_lab?host=elsewhere'])
  assert.throws(()=>assertLocalUrl(url),/LOCAL_POSTING_LAB_DATABASE_REQUIRED/);
 assert.throws(()=>createLocalPostingLab({mode:'production',pool:{connect(){}},connectionString:valid}),/LOCAL_POSTING_LAB_REQUIRED/);
});
test('canonical RPC arguments, stable payload hash and branch constraints',()=>{
 const input=payload(),a=prepare(actor,'normal',input),b=prepare(actor,'normal',Object.fromEntries(Object.entries(input).reverse()));
 assert.equal(a.hash,b.hash);
 assert.match(a.sql,/^select public\.process_sale_idempotent\(/);
 assert.equal(a.argValues[2],actor.branchId);
 assert.throws(()=>prepare(actor,'normal',{...input,p_branch_id:randomUUID()}),/LOCAL_SALE_SCOPE_INVALID/);
 assert.throws(()=>prepare(actor,'normal',{...input,p_salesperson_id:randomUUID()}),/LOCAL_OPERATOR_MISMATCH/);
 assert.throws(()=>prepare(actor,'normal',{...input,p_payment_method:'card'}),/LOCAL_TENDER_UNSUPPORTED/);
 assert.throws(()=>prepare(actor,'normal',{...input,card_number:'not-stored'}),/LOCAL_SALE_SHAPE_INVALID/);
 assert.throws(()=>prepare(actor,'normal',{...input,p_items:[{...input.p_items[0],card_number:'not-stored'}]}),/LOCAL_SALE_ITEMS_INVALID/);
 assert.throws(()=>prepare(actor,'normal',{...input,p_total:Infinity}),/LOCAL_SALE_SHAPE_INVALID/);
 const {p_paid_amount:paid,p_payment_method:method,...rest}=input;
 const split={...rest,p_payments:[{payment_method:'cash',amount:paid/2},{payment_method:'card',amount:paid/2}]};
 assert.match(prepare(actor,'split',split).sql,/^select public\.process_sale_split_idempotent\(/);
 assert.notEqual(a.hash,prepare(actor,'split',split).hash);
 assert.throws(()=>prepare(actor,'split',{...split,p_payments:[{payment_method:method,amount:1,account:'not-stored'},{payment_method:'card',amount:19}]}),/LOCAL_TENDER_UNSUPPORTED/);
});
test('posting cannot proceed without isolated database marker',async()=>{
 const calls=[];
 const client={async query(sql){calls.push(sql);if(sql.startsWith('select current_database'))return {rows:[{db:'postgres',enabled:false}]};return {rows:[]};},release(){}};
 const engine=createLocalPostingLab({mode:'isolated-posting-lab',connectionString:'postgresql://postgres@localhost/premier_local_posting_lab',pool:{connect:async()=>client}});
 await assert.rejects(engine.post(actor,'normal',payload()),/LOCAL_POSTING_LAB_DATABASE_REQUIRED/);
 assert.equal(calls.at(-1),'ROLLBACK');assert.equal(calls.some(x=>x.includes('process_sale_idempotent')),false);
});
test('a post-commit loss is not falsely reported as failure or reissued',async()=>{
 const input=payload(),saleId=randomUUID(),calls=[];
 let discarded=false;
 const client={async query(sql){
  calls.push(sql);
  if(sql.startsWith('select current_database'))return {rows:[{db:'premier_local_posting_lab',enabled:true}]};
  if(sql.startsWith('select public.user_may_access_branch'))return {rows:[{allowed:true,permitted:true,scope:true}]};
  if(sql.startsWith('select public.process_sale_idempotent'))return {rows:[{result:{success:true,invoice_number:'#101',sale_id:saleId,client_operation_key:input.p_client_operation_key,idempotent_replay:false}}]};
  if(sql.startsWith('select id from public.sales'))return {rows:[{id:saleId}]};
  if(sql==='COMMIT')throw Error('DROPPED_CONNECTION');
  return {rows:[]};
 },release(err){discarded=Boolean(err);}};
 const engine=createLocalPostingLab({mode:'isolated-posting-lab',connectionString:'postgresql://postgres@localhost/premier_local_posting_lab',pool:{connect:async()=>client}});
 await assert.rejects(engine.post(actor,'normal',input),/LOCAL_COMMIT_UNCONFIRMED_RETRY_SAME_KEY/);
 assert.equal(discarded,true);
 assert.equal(calls.filter(x=>x.includes('process_sale_idempotent')).length,1);
 assert.ok(calls.findIndex(x=>x.startsWith('insert into local_posting_lab.outbox'))<calls.indexOf('COMMIT'));
 assert.equal(calls.includes('ROLLBACK'),false);
});
test('simulated central authority is separate, and both sides refuse remote databases',()=>{
 const {createReplayLab}=require('./replay.cjs');
 const local='postgresql://postgres@localhost/premier_local_posting_lab';
 const central='postgresql://postgres@localhost/premier_central_posting_lab';
 assert.equal(assertLocalUrl(central,'central'),central);
 assert.throws(()=>assertLocalUrl(local,'central'),/LOCAL_POSTING_LAB_DATABASE_REQUIRED/);
 assert.throws(()=>assertLocalUrl(central),/LOCAL_POSTING_LAB_DATABASE_REQUIRED/);
 assert.throws(()=>createReplayLab({mode:'isolated-posting-lab',localConnectionString:local,localPool:{connect(){}},central:{side:'local',post(){}}}),/LOCAL_REPLAY_LAB_REQUIRED/);
});
