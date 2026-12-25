'use strict';
// Isolated PostgreSQL parity harness, not an installed branch service.
// Uses the existing Premier RPCs: no parallel inventory/accounting logic.
const crypto = require('node:crypto');
const DATABASES = Object.freeze({local:'premier_local_posting_lab',central:'premier_central_posting_lab'});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = v => typeof v === 'string' && UUID.test(v);
const fields = ['p_client_operation_key','p_invoice_number','p_branch_id','p_warehouse_id','p_customer_id','p_salesperson_id','p_subtotal','p_discount_amount','p_discount_type','p_tax_amount','p_bonus_amount','p_total'];
const suffix = ['p_status','p_items','p_shift_id','p_order_type','p_table_id','p_order_id','p_guest_count'];
const itemFields = ['product_id','unit_name','quantity','unit_price','discount_amount','bonus_quantity','total','modifier_option_ids','notes'];
const money = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e9;
const string = (v,n) => typeof v === 'string' && v.length > 0 && v.length <= n && !/[\x00-\x1f]/.test(v);
const plain = v => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const only = (v,names) => plain(v) && Object.keys(v).every(k => names.includes(k));
const fail = code => { throw Error(code); };
function assertLocalUrl(url, side='local') {
 const database=DATABASES[side];
 if(!database) fail('LOCAL_POSTING_LAB_DATABASE_REQUIRED');
 const u = new URL(url);
 if (!['postgres:','postgresql:'].includes(u.protocol) || !['localhost','127.0.0.1','[::1]'].includes(u.hostname) ||
   u.pathname !== '/'+database || u.search || u.hash) fail('LOCAL_POSTING_LAB_DATABASE_REQUIRED');
 return url;
}
function stable(v) {
 if (Array.isArray(v)) return v.map(stable);
 if (plain(v)) return Object.fromEntries(Object.keys(v).sort().map(k => [k,stable(v[k])]));
 return v;
}
function prepare(actor, kind, input) {
 if (!actor || ![actor.organizationId,actor.branchId,actor.userId].every(uuid)) fail('LOCAL_ACTOR_REQUIRED');
 if (!['normal','split'].includes(kind)) fail('LOCAL_OPERATION_UNSUPPORTED');
 const split = kind === 'split';
 const args = [...fields,...(split?['p_payments']:['p_paid_amount','p_payment_method']),...suffix];
 if (!only(input,args)||args.some(k=>!Object.hasOwn(input,k))) fail('LOCAL_SALE_SHAPE_INVALID');
 if (input.p_branch_id !== actor.branchId || !uuid(input.p_warehouse_id) ||
   ['p_customer_id','p_salesperson_id','p_shift_id','p_table_id','p_order_id'].some(k=>input[k]!==null&&!uuid(input[k]))) fail('LOCAL_SALE_SCOPE_INVALID');
 if (input.p_salesperson_id!==null&&input.p_salesperson_id!==actor.userId) fail('LOCAL_OPERATOR_MISMATCH');
 if (typeof input.p_client_operation_key!=='string'||!/^[a-zA-Z0-9:_-]{16,128}$/.test(input.p_client_operation_key)||
   !string(input.p_invoice_number,100)||!['amount','percent'].includes(input.p_discount_type)||
   !['completed'].includes(input.p_status)||!string(input.p_order_type,50)||
   !(input.p_guest_count===null||Number.isSafeInteger(input.p_guest_count)&&input.p_guest_count>=0&&input.p_guest_count<=10000)||
   ['p_subtotal','p_discount_amount','p_tax_amount','p_bonus_amount','p_total'].some(k=>!money(input[k]))) fail('LOCAL_SALE_SHAPE_INVALID');
 if(!Array.isArray(input.p_items)||input.p_items.length<1||input.p_items.length>500||
    input.p_items.some(x=>!only(x,itemFields)||!uuid(x.product_id)||!string(x.unit_name,80)||!money(x.quantity)||x.quantity<=0||
      ['unit_price','discount_amount','bonus_quantity','total'].some(k=>Object.hasOwn(x,k)&&!money(x[k]))||
      (Object.hasOwn(x,'modifier_option_ids')&&(!Array.isArray(x.modifier_option_ids)||x.modifier_option_ids.length>100||!x.modifier_option_ids.every(uuid)))||
      (Object.hasOwn(x,'notes')&&x.notes!==null&&!string(x.notes,300)))) fail('LOCAL_SALE_ITEMS_INVALID');
 // Tender metadata describes a recorded tender only; there is no card processor,
 // card/account number, approval secret or external payment action here.
 if(split) {
  if(!Array.isArray(input.p_payments)||input.p_payments.length<2||input.p_payments.length>12||
    input.p_payments.some(x=>!only(x,['payment_method','amount'])||Object.keys(x).length!==2||
      !['cash','card'].includes(x.payment_method)||!money(x.amount)||x.amount<=0)) fail('LOCAL_TENDER_UNSUPPORTED');
 } else if(input.p_payment_method!=='cash'||!money(input.p_paid_amount)) fail('LOCAL_TENDER_UNSUPPORTED');
 const json = JSON.stringify(stable(input));
 if(Buffer.byteLength(json)>256*1024) fail('LOCAL_SALE_TOO_LARGE');
 const serialized=JSON.parse(json);
 const argValues=args.map(k=>['p_items','p_payments'].includes(k)?JSON.stringify(serialized[k]):serialized[k]);
 const sqlArgs=args.map((k,i)=>'$'+(i+1)+(['p_items','p_payments'].includes(k)?'::jsonb':'')).join(',');
 return {key:serialized.p_client_operation_key,json,hash:crypto.createHash('sha256').update(kind+'\n'+json).digest('hex'),
  sql:'select public.'+(split?'process_sale_split_idempotent':'process_sale_idempotent')+'('+sqlArgs+') result',argValues};
}
// The caller is a trusted fixture/controller, not an HTTP body. It must resolve
// the actor through real authorization prior to any future runtime integration.
function createLocalPostingLab({connectionString, pool, mode, side='local'}={}) {
 if(mode!=='isolated-posting-lab'||typeof pool?.connect!=='function') fail('LOCAL_POSTING_LAB_REQUIRED');
 assertLocalUrl(connectionString,side);
 const database=DATABASES[side];
 async function post(actor,kind,input,expectedInvoice=null) {
  if(expectedInvoice!==null&&(side!=='central'||!string(expectedInvoice,100))) fail('LOCAL_EXPECTED_INVOICE_INVALID');
  actor=Object.freeze({organizationId:actor?.organizationId,branchId:actor?.branchId,userId:actor?.userId});
  const req=prepare(actor,kind,input);
  const db=await pool.connect();
  let started=false,commitAttempted=false,discard=false;
  const rollback=async()=>{if(started){await db.query('ROLLBACK');started=false;}};
  try{
   await db.query('BEGIN');started=true;
   await db.query("SET LOCAL statement_timeout='20s'; SET LOCAL lock_timeout='10s'");
   const guard=await db.query("select current_database() db, exists(select 1 from local_posting_lab.marker where singleton and version=1) enabled");
   if(guard.rows[0]?.db!==database||guard.rows[0]?.enabled!==true) fail('LOCAL_POSTING_LAB_DATABASE_REQUIRED');
   await db.query("select pg_advisory_xact_lock(hashtextextended($1,0))",['local-posting:'+actor.branchId+':'+req.key]);
   // Use the transaction-local auth context from the repository's *CI-only*
   // Supabase auth stub. Never apply that stub to an actual Supabase project.
   await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[actor.userId,JSON.stringify({sub:actor.userId,role:'authenticated'})]);
   await db.query('SET LOCAL ROLE authenticated');
   const auth=await db.query("select public.user_may_access_branch($1) allowed, public.can_permission('pos.payment.take') permitted, exists(select 1 from public.branches where id=$1 and organization_id=$2 and is_active) scope",[actor.branchId,actor.organizationId]);
   if(auth.rows[0]?.allowed!==true||auth.rows[0]?.permitted!==true||auth.rows[0]?.scope!==true) fail('LOCAL_PERMISSION_DENIED');
   await db.query('RESET ROLE');
   const previous=(await db.query('select * from local_posting_lab.outbox where branch_id=$1 and operation_key=$2',[actor.branchId,req.key])).rows[0];
   if(previous){
    if(previous.actor_id!==actor.userId||previous.request_hash!==req.hash||previous.organization_id!==actor.organizationId) fail('LOCAL_OPERATION_CONFLICT');
    if(expectedInvoice!==null&&previous.response.invoice_number!==expectedInvoice) fail('LOCAL_INVOICE_RECONCILIATION_REQUIRED');
    await rollback();
    return {...previous.response,idempotent_replay:true,local_posted:true,sync_state:previous.acknowledged_at?'acknowledged':'pending'};
   }
   await db.query('SET LOCAL ROLE authenticated');
   const rows=(await db.query(req.sql,req.argValues)).rows;
   const result=rows[0]?.result;
   if(result?.success!==true){await rollback();return result?.success===false?result:{success:false,error:'LOCAL_SALE_NOT_CONFIRMED'};}
   // A successful replay without a matching atomic outbox row indicates a
   // bypass/old inconsistency. Never manufacture a replacement sale/receipt.
   if(result.idempotent_replay===true||result.client_operation_key!==req.key||!uuid(result.sale_id)||!string(result.invoice_number,100))
     fail('LOCAL_POSTING_RECONCILIATION_REQUIRED');
   if(expectedInvoice!==null&&result.invoice_number!==expectedInvoice) fail('LOCAL_INVOICE_RECONCILIATION_REQUIRED');
   await db.query('RESET ROLE');
   const confirmed=(await db.query('select id from public.sales where id=$1 and branch_id=$2 and invoice_number=$3',[result.sale_id,actor.branchId,result.invoice_number])).rows;
   if(confirmed.length!==1) fail('LOCAL_POSTING_RECONCILIATION_REQUIRED');
   await db.query('insert into local_posting_lab.outbox(organization_id,branch_id,operation_key,kind,actor_id,request_hash,payload,sale_id,response) values($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::jsonb)',[actor.organizationId,actor.branchId,req.key,kind,actor.userId,req.hash,req.json,result.sale_id,JSON.stringify(result)]);
   commitAttempted=true;
   await db.query('COMMIT');started=false;
   return {...result,local_posted:true,sync_state:'pending'};
  }catch(e){
   if(commitAttempted){discard=true;fail('LOCAL_COMMIT_UNCONFIRMED_RETRY_SAME_KEY');}
   try{await rollback();}catch{discard=true;fail('LOCAL_COMMIT_UNCONFIRMED_RETRY_SAME_KEY');}
   throw e;
  }finally{db.release(discard?Error('LOCAL_CONNECTION_UNCONFIRMED'):undefined);}
 }
 return Object.freeze({post,side});
}
module.exports={assertLocalUrl,prepare,createLocalPostingLab};
