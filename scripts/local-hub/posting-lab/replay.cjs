'use strict';
// Independent central simulation, no HTTP/cloud endpoint or production DB.
// The two databases both contain the canonical SQL and synthetic branch data.
// This is deliberately serial per branch and refuses invoice/date conflicts.
const {assertLocalUrl,prepare}=require('./engine.cjs');
function createReplayLab({localConnectionString,localPool,central,mode}={}){
 if(mode!=='isolated-posting-lab'||central?.side!=='central'||typeof central.post!=='function'||typeof localPool?.connect!=='function') throw Error('LOCAL_REPLAY_LAB_REQUIRED');
 assertLocalUrl(localConnectionString);
 async function syncNext(actor){
  const db=await localPool.connect();
  let open=false,commitAttempted=false,discard=false;
  try{
   await db.query('BEGIN');open=true;
   await db.query("SET LOCAL statement_timeout='20s'; SET LOCAL lock_timeout='10s'");
   const guard=(await db.query("select current_database() db, exists(select 1 from local_posting_lab.marker where singleton and version=1) enabled")).rows[0];
   if(guard?.db!=='premier_local_posting_lab'||guard.enabled!==true)throw Error('LOCAL_POSTING_LAB_DATABASE_REQUIRED');
   await db.query("select pg_advisory_xact_lock(hashtextextended($1,0))",['local-sync:'+actor.branchId]);
   const row=(await db.query(`select *, (created_at AT TIME ZONE 'UTC')::date = (now() AT TIME ZONE 'UTC')::date same_day
      from local_posting_lab.outbox where branch_id=$1 and organization_id=$2 and acknowledged_at is null
      order by posting_sequence limit 1 for update`,[actor.branchId,actor.organizationId])).rows[0];
   if(!row){await db.query('ROLLBACK');open=false;return {status:'empty'};}
   // Originator, payload and amount never come from the sync caller. A lab
   // branch-level controller may transport another operator's signed posting
   // record; the central engine re-checks that exact operator's permissions.
   const postingActor={organizationId:row.organization_id,branchId:row.branch_id,userId:row.actor_id};
   const parsed=prepare(postingActor,row.kind,row.payload);
   if(parsed.key!==row.operation_key||parsed.hash!==row.request_hash||row.response.sale_id!==row.sale_id) throw Error('LOCAL_OUTBOX_RECONCILIATION_REQUIRED');
   if(row.same_day!==true||row.payload.p_order_id!==null||row.payload.p_shift_id!==null) throw Error('LOCAL_PERIOD_OR_DEPENDENCY_RECONCILIATION_REQUIRED');
   const received=await central.post(postingActor,row.kind,row.payload,row.response.invoice_number);
   if(received?.success!==true||received.client_operation_key!==row.operation_key||received.invoice_number!==row.response.invoice_number||typeof received.sale_id!=='string')
     throw Error('CENTRAL_POSTING_NOT_CONFIRMED');
   const confirmed=await db.query(`update local_posting_lab.outbox set acknowledged_at=now(), central_sale_id=$1
      where branch_id=$2 and operation_key=$3 and request_hash=$4 and acknowledged_at is null`,[received.sale_id,row.branch_id,row.operation_key,row.request_hash]);
   if(confirmed.rowCount!==1)throw Error('LOCAL_OUTBOX_RECONCILIATION_REQUIRED');
   commitAttempted=true;
   await db.query('COMMIT');open=false;
   return {status:'acknowledged',operationKey:row.operation_key,localSaleId:row.sale_id,centralSaleId:received.sale_id};
  }catch(e){
   if(commitAttempted){discard=true;throw Error('LOCAL_ACK_UNCONFIRMED_RETRY_SAME_KEY');}
   if(open)try{await db.query('ROLLBACK');}catch{discard=true;throw Error('LOCAL_ACK_UNCONFIRMED_RETRY_SAME_KEY');}
   throw e;
  }finally{db.release(discard?Error('LOCAL_ACK_UNCONFIRMED'):undefined);}
 }
 return Object.freeze({syncNext});
}
module.exports={createReplayLab};
