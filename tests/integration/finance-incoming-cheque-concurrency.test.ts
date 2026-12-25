import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const enabled = process.env.GITHUB_ACTIONS === 'true'
  && process.env.INCOMING_CHEQUE_CONCURRENCY_CI_ONLY === 'true'
  && !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
const proposals = [
  'finance_instruments_register.sql',
  'finance_instrument_document_locking.sql',
  'finance_instrument_cheque_write.sql',
  'finance_instrument_cheque_clear.sql',
  'finance_instrument_cleared_cheque_return.sql',
  'finance_incoming_cheque_record.sql',
  'finance_incoming_cheque_list.sql',
  'finance_incoming_cheque_allocations_as_of.sql',
  'finance_incoming_cheque_aging_candidate.sql',
  'finance_incoming_cheque_aging_summary_candidate.sql',
  'finance_incoming_cheque_open_invoices_candidate.sql',
  'finance_incoming_cheque_collection_candidate.sql',
  'finance_incoming_cheque_employee_aging_candidate.sql',
  'finance_incoming_cheque_collection_choices.sql',
  'finance_incoming_cheque_attempts.sql',
];

(enabled ? it : it.skip)('serializes concurrent cheque and protected cash operations on disposable CI PostgreSQL', async () => {
  const admin = new Client({ connectionString: url });
  const a = new Client({ connectionString: url });
  const b = new Client({ connectionString: url });
  // This test commits proposal objects and synthetic fixtures ONLY in
  // the final baseline step on the ephemeral GitHub Actions database.
  await admin.connect();
  const q = (sql: string, args: unknown[] = []) => admin.query(sql, args);
  const scalar = async (db: Client, sql: string, args: unknown[] = []) =>
    (await db.query(sql, args)).rows[0].result;
  try {
    expect(await scalar(admin, 'select auth.is_ci_stub() result')).toBe(true);
    expect(await scalar(admin, "select to_regprocedure('public.finance_instrument_receive_cheque(uuid,uuid)') is null result")).toBe(true);
    await a.connect();
    await b.connect();
    const aPid = await scalar(a, 'select pg_backend_pid() result');
    const bPid = await scalar(b, 'select pg_backend_pid() result');
    await q('BEGIN');
    await q("SET LOCAL TIME ZONE 'Africa/Cairo'");
    for (const name of proposals) await q(readFileSync('supabase/proposals/'+name,'utf8'));
    await q('GRANT EXECUTE ON FUNCTION public.finance_incoming_cheque_record(uuid,uuid,uuid,text,uuid,uuid,numeric,date,date) TO authenticated');
    await q('GRANT EXECUTE ON FUNCTION public.finance_incoming_cheque_attempt(uuid,uuid,uuid,uuid,text,text,jsonb) TO authenticated');
    const [org,branch,user,holding] = Array.from({length:4},()=>randomUUID());
    const prefix = 'CIC-'+org.slice(0,8);
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
    await q("insert into public.organizations(id,name,slug,is_active,business_type) values($1,'CI concurrent cheque',$1::uuid::text,true,'restaurant')",[org]);
    await q("insert into public.branches(id,name,organization_id,is_active) values($1,'CI concurrent cheque',$2,true)",[branch,org]);
    await q("insert into private.finance_incoming_cheque_pilots(branch_id,enabled) values($1,true)",[branch]);
    await q("select set_config('app.register_branch','on',true)");
    await q("insert into auth.users(id,email) values($1,$2)",[user,user+'@ci.invalid']);
    await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI holder','super_admin',$3,true)",[user,user+'@ci.invalid',branch]);
    await q("select set_config('app.register_branch','off',true)");
    await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
    await q('select public.seed_account_mappings($1)',[branch]);
    await q("insert into public.chart_of_accounts(id,branch_id,code,name,account_type) values($1,$2,'CI-CHEQUE','CI cheque holding','asset')",[holding,branch]);
    await q("insert into private.finance_instrument_posting_accounts(branch_id,kind,party_account_id,holding_account_id) values($1,'incoming_cheque',public.resolve_account_key($1,'ar','1100'),$2)",[branch,holding]);
    const warehouse=randomUUID(),product=randomUUID();
    await q("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI cheque WH',$2,true,true)",[warehouse,branch]);
    await q("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,'CI cheque product',$2,7,100,100,true,'ready',$3)",[product,prefix+'-PROD',branch]);
    const fixtures = [];
    for (const label of ['receipt-first','cash-first','duplicate','return-first','attempt-submit-first','attempt-resolve-first','attempt-conflict','refund-after-receipt','correction-after-receipt','receive-before-close','receive-after-close']) {
      const [party,sale,cheque,receiptRequest,operation,returnRequest] = Array.from({length:6},()=>randomUUID());
      await q("insert into public.customers(id,branch_id,name,customer_type) values($1,$2,$3,'employee')",[party,branch,prefix+'-'+label]);
      await q("insert into public.sales(id,branch_id,customer_id,invoice_number,subtotal,total,paid_amount,refunded_amount,status,payment_method) values($1,$2,$3,$4,100,100,0,0,'completed','credit')",[sale,branch,party,prefix+'-'+label]);
      const item=randomUUID();
      if(label==='refund-after-receipt'||label==='correction-after-receipt'){
        await q("update public.sales set warehouse_id=$2,cashier_id=$3 where id=$1",[sale,warehouse,user]);
        await q("insert into public.sale_items(id,sale_id,product_id,quantity,unit_price,total) values($1,$2,$3,1,100,100)",[item,sale,product]);
      }
      if(label==='correction-after-receipt')await q("update public.sales set payment_method='cash' where id=$1",[sale]);
      fixtures.push({party,sale,cheque,receiptRequest,operation,returnRequest,label,item});
    }
    // The native resolver SELECT INTO requires a real branch_settings row.
    // A missing row yields a NULL window; do not bypass the archive validator.
    await q("insert into public.branch_settings(branch_id,business_day_mode,business_day_start,business_day_end) values($1,'fixed_time','00:00','00:00') on conflict(branch_id) do update set business_day_mode='fixed_time',business_day_start='00:00',business_day_end='00:00'",[branch]);
    const closeWindow=await scalar(admin,'select public._resolve_business_day_window($1,current_date) result',[branch]);
    expect(closeWindow).toMatchObject({mode:'fixed_time',start_at:expect.any(String),end_at:expect.any(String)});
    await q('COMMIT');
    type Fixture = typeof fixtures[number];
    const begin = async (client:Client, internal=false) => {
      await client.query('BEGIN');
      await client.query("SET LOCAL TIME ZONE 'Africa/Cairo'");
      await client.query("SET LOCAL lock_timeout='12s'");
      await client.query("SET LOCAL statement_timeout='15s'");
      await client.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
      if (!internal) await client.query('SET LOCAL ROLE authenticated');
    };
    const record = (db:Client,f:Fixture,amount=70) => scalar(db,
      'select public.finance_incoming_cheque_record($1,$2,$3,$4,$5,$6,$7,current_date,current_date+2) result',
      [f.cheque,f.receiptRequest,branch,prefix+'-'+f.label,f.party,f.sale,amount]);
    const collect = (db:Client,f:Fixture,amount:number,action='submit') => scalar(db,
      "select public.guard_accounting_payment($1,$2,$3,'ar',$4,$5,$6::jsonb) result",
      [f.operation,user,branch,f.party,action,action==='submit'?JSON.stringify({amount,method:'cash',invoice_id:null,notes:'CI concurrency'}):null]);
    const attempt = (db:Client,f:Fixture,mode:'submit'|'resolve',amount='70.00') => scalar(db,
      `select public.finance_incoming_cheque_attempt($1,$2,$3,$4,'receive',$5,
        case when $5='submit' then jsonb_build_object('number',$6::text,'customer_id',$7::uuid,
          'sale_id',$8::uuid,'amount',$9::text,'issued_on',current_date::text,'due_on',(current_date+2)::text)
        else null::jsonb end) result`,
      [f.operation,user,branch,f.cheque,mode,prefix+'-'+f.label,f.party,f.sale,amount]);
    const attemptRows = (f:Fixture) => scalar(admin,
      'select count(*)::int result from private.finance_incoming_cheque_attempts where operation_id=$1',[f.operation]);
    // Fixture setup COMMIT clears transaction-local auth claims. Read the
    // gated private projection with the same verified synthetic actor in a
    // new short read transaction, rather than weakening its authorization.
    const position = async (f:Fixture) => {
      await begin(admin,true);
      try { return await scalar(admin, 'select private.finance_instrument_invoice_position($1) result',[f.cheque]); }
      finally { await admin.query('ROLLBACK'); }
    };
    const payments = (f:Fixture) => scalar(admin,'select count(*)::int result from public.customer_payments where customer_id=$1',[f.party]);
    const receiptCount = (f:Fixture) => scalar(admin,"select count(*)::int result from public.journal_entries where reference_id=$1 and reference_type='finance_instrument_recognition'",[f.cheque]);
    const waitForBlock = async () => {
      for (let i=0;i<50;i++) {
        if (await scalar(admin,'select $1::int=any(pg_blocking_pids($2::int)) result',[aPid,bPid])) return;
        await delay(100);
      }
      throw new Error('The second native operation did not block on the first transaction');
    };
    const release = async <T>(pending:Promise<T>) => {
      // Attach rejection immediately: an early failure must not become an
      // unhandled Promise or be mistaken for an observed lock wait.
      try { await waitForBlock(); }
      finally { await a.query('COMMIT'); }
      return pending;
    };

    // Cheque first: cash must re-check headroom after the locked receipt
    // commits, reject 40 against only 30 available and create no payment.
    const one = fixtures[0];
    await begin(a);
    const firstJournal = await record(a,one);
    await begin(b);
    const cashPending = collect(b,one,40).then(result=>({result}),error=>({error}));
    const cashOutcome = await release(cashPending);
    expect(cashOutcome).toMatchObject({result:{status:'rejected'}});
    await b.query('COMMIT');
    expect(await position(one)).toMatchObject({native_paid:0,instrument_paid:70,open:30});
    expect(await payments(one)).toBe(0);
    expect(await receiptCount(one)).toBe(1);
    expect(firstJournal).toMatch(/^[a-f0-9-]{36}$/);

    // Cash first: the late cheque attempt must re-check the newly posted
    // cash, and the rejected atomic draft/event cannot leave partial data.
    const two = fixtures[1];
    await begin(a);
    const posted = await collect(a,two,40);
    expect(posted).toMatchObject({status:'posted'});
    await begin(b);
    const receiptPending = record(b,two).then(result=>({result}),error=>({error}));
    const receiptOutcome = await release(receiptPending);
    expect(receiptOutcome).toHaveProperty('error');
    expect(String('error' in receiptOutcome ? receiptOutcome.error : '')).toMatch(/PAYMENT_EXCEEDS_AVAILABLE_INVOICE/);
    await b.query('ROLLBACK');
    expect(await scalar(admin,'select count(*)::int result from private.finance_instruments where id=$1',[two.cheque])).toBe(0);
    expect(await receiptCount(two)).toBe(0);
    expect(await payments(two)).toBe(1);
    await begin(b);
    expect(await collect(b,two,40)).toEqual(posted);
    expect(await collect(b,two,0,'resolve')).toEqual(posted);
    await b.query('COMMIT');
    expect(await payments(two)).toBe(1);

    // Concurrent retry of the same instrument and request is one journal.
    const three=fixtures[2];
    await begin(a);
    const original=await record(a,three);
    await begin(b);
    const duplicatePending=record(b,three).then(result=>({result}),error=>({error}));
    expect(await release(duplicatePending)).toEqual({result:original});
    await b.query('COMMIT');
    expect(await receiptCount(three)).toBe(1);
    expect(await position(three)).toMatchObject({native_paid:0,instrument_paid:70,open:30});

    // Pending return restores available AR once; a concurrent collection
    // only sees the restored balance after the return commits.
    const four=fixtures[3];
    await begin(a);
    const recognition=await record(a,four);
    await a.query('COMMIT');
    // The internal candidate is not granted to any application role.
    await begin(a,true);
    expect(await scalar(a,'select public.finance_instrument_return_pending($1,$2,$3,current_date) result',
      [four.cheque,four.returnRequest,'CI concurrent return'])).toBe('returned');
    await begin(b);
    const returnedPending=collect(b,four,100).then(result=>({result}),error=>({error}));
    expect(await release(returnedPending)).toMatchObject({result:{status:'posted'}});
    await b.query('COMMIT');
    expect(await position(four)).toMatchObject({native_paid:100,instrument_paid:0,open:0});
    expect(await scalar(admin,'select count(*)::int result from public.journal_entries where reversal_of=$1',[recognition])).toBe(1);
    expect(await payments(four)).toBe(1);

    // Protected submit commits first: resolve blocks on the operation lock
    // and reads the exact posted outcome, rather than creating a tombstone.
    const five=fixtures[4];
    await begin(a);
    const submitted=await attempt(a,five,'submit');
    expect(submitted).toMatchObject({status:'posted',operation_id:five.operation,instrument_id:five.cheque});
    await begin(b);
    const resolvePending=attempt(b,five,'resolve').then(result=>({result}),error=>({error}));
    expect(await release(resolvePending)).toEqual({result:submitted});
    await b.query('COMMIT');
    expect(await attemptRows(five)).toBe(1);
    expect(await receiptCount(five)).toBe(1);
    expect(await position(five)).toMatchObject({native_paid:0,instrument_paid:70,open:30});

    // Resolve commits first: a delayed submit must block, then replay the
    // same durable not-posted result, never write a cheque or journal.
    const six=fixtures[5];
    await begin(a);
    const closed=await attempt(a,six,'resolve');
    expect(closed).toMatchObject({status:'not_posted',operation_id:six.operation,instrument_id:six.cheque});
    await begin(b);
    const latePending=attempt(b,six,'submit').then(result=>({result}),error=>({error}));
    expect(await release(latePending)).toEqual({result:closed});
    await b.query('COMMIT');
    expect(await attemptRows(six)).toBe(1);
    expect(await receiptCount(six)).toBe(0);
    expect(await scalar(admin,'select count(*)::int result from private.finance_instruments where id=$1',[six.cheque])).toBe(0);
    expect(await scalar(admin,'select paid_amount::numeric::text result from public.sales where id=$1',[six.sale])).toMatch(/^0(?:\.0+)?$/);

    // Different payload using the same operation UUID cannot replace the
    // posted original, even if the conflicting request was already waiting.
    const seven=fixtures[6];
    await begin(a);
    const originalAttempt=await attempt(a,seven,'submit','70.00');
    expect(originalAttempt).toMatchObject({status:'posted'});
    await begin(b);
    const conflictPending=attempt(b,seven,'submit','60.00').then(result=>({result}),error=>({error}));
    const conflict=await release(conflictPending);
    expect(conflict).toHaveProperty('error');
    expect(String('error' in conflict ? conflict.error : '')).toMatch(/REQUEST_CONFLICT/);
    await b.query('ROLLBACK');
    await begin(b);
    expect(await attempt(b,seven,'resolve')).toEqual(originalAttempt);
    await b.query('COMMIT');
    expect(await attemptRows(seven)).toBe(1);
    expect(await receiptCount(seven)).toBe(1);
    expect(await position(seven)).toMatchObject({native_paid:0,instrument_paid:70,open:30});

    // Real native refund and payment-method correction wait behind the
    // already-started receipt and then refuse to alter its allocation.
    const refund=fixtures[7];
    await begin(a);
    await record(a,refund);
    await begin(b);
    const refundPending=scalar(b,'select public.process_refund($1,$2::jsonb,$3) result',
      [refund.sale,JSON.stringify([{sale_item_id:refund.item,quantity:1}]),'CI concurrent refund'])
      .then(result=>({result}),error=>({error}));
    expect(await release(refundPending)).toMatchObject({result:{success:false,detail:'ACTIVE_INSTRUMENT_ALLOCATION'}});
    await b.query('COMMIT');
    expect(await scalar(admin,"select refunded_quantity::float8 result from public.sale_items where id=$1",[refund.item])).toBe(0);
    expect(await scalar(admin,"select refunded_amount::float8 result from public.sales where id=$1",[refund.sale])).toBe(0);
    expect(await scalar(admin,"select count(*)::int result from public.journal_entries where reference_id=$1 and reference_type='refund'",[refund.sale])).toBe(0);
    expect(await position(refund)).toMatchObject({native_paid:0,instrument_paid:70,open:30});
    const correction=fixtures[8];
    await begin(a);
    await record(a,correction);
    await begin(b);
    const correctionPending=scalar(b,"select public.change_sale_payment_method($1,'card','CI concurrent correction') result",[correction.sale])
      .then(result=>({result}),error=>({error}));
    expect(await release(correctionPending)).toMatchObject({result:{success:false,detail:'ACTIVE_INSTRUMENT_ALLOCATION'}});
    await b.query('COMMIT');
    expect(await scalar(admin,"select payment_method result from public.sales where id=$1",[correction.sale])).toBe('cash');
    expect(await scalar(admin,"select count(*)::int result from private.sale_payment_method_changes where sale_id=$1",[correction.sale])).toBe(0);
    expect(await position(correction)).toMatchObject({native_paid:0,instrument_paid:70,open:30});

    // The actual native finalizer must see the receipt as part of its immutable
    // journal archive, or the receipt must reject without a journal. Neither
    // direction is allowed to create an unrepresented movement on a sealed day.
    const beforeClose=fixtures[9],afterClose=fixtures[10];
    await begin(a);
    const sealedJournal=await record(a,beforeClose);
    await begin(b,true);
    const closePending=scalar(b,'select public._finalize_day_close($1,current_date,$2) result',[branch,user])
      .then(result=>({result}),error=>({error}));
    // Commit the writer only after the native finalizer is observed waiting.
    const sealed=await release(closePending);
    expect(sealed).toMatchObject({result:{success:true,already_closed:false}});
    const closeId='result' in sealed?sealed.result.daily_close_id:null;
    // Hold the close transaction uncommitted while a separate receipt waits.
    // Reuse a as waiter; observe the inverse backend dependency explicitly.
    await begin(a);
    const lateReceipt=attempt(a,afterClose,'submit').then(result=>({result}),error=>({error}));
    try {
      let blocked=false;
      for(let i=0;i<50;i++){
        if(await scalar(admin,'select $1::int=any(pg_blocking_pids($2::int)) result',[bPid,aPid])){
          blocked=true;break;
        }
        await delay(100);
      }
      expect(blocked).toBe(true);
    } finally { await b.query('COMMIT'); }
    expect(await lateReceipt).toMatchObject({result:{status:'rejected',error:'CHEQUE_ACCOUNTING_DAY_CLOSED'}});
    await a.query('COMMIT');
    expect(await receiptCount(afterClose)).toBe(0);
    expect(await scalar(admin,'select count(*)::int result from private.finance_instruments where id=$1',[afterClose.cheque])).toBe(0);
    const archived=await scalar(admin,`select coalesce(jsonb_agg(evidence order by source_id),'[]'::jsonb) result
      from private.closed_day_detail_lines where close_id=$1 and kind='journal_line'
      and evidence->>'journal_id'=$2`,[closeId,sealedJournal]);
    expect(archived).toHaveLength(2);
    expect(archived.map((line:{debit:number,credit:number})=>[line.debit,line.credit]))
      .toEqual(expect.arrayContaining([[70,0],[0,70]]));
    await begin(a,true);
    // A retry of the original receipt still resolves the exact original
    // journal without mutating the day, despite the newly sealed date.
    expect(await record(a,beforeClose)).toBe(sealedJournal);
    expect(await scalar(a,'select public._finalize_day_close($1,current_date,$2) result',[branch,user]))
      .toMatchObject({success:true,already_closed:true,daily_close_id:closeId});
    await a.query('COMMIT');
    expect(await scalar(admin,`select coalesce(jsonb_agg(evidence order by source_id),'[]'::jsonb) result
      from private.closed_day_detail_lines where close_id=$1 and kind='journal_line'
      and evidence->>'journal_id'=$2`,[closeId,sealedJournal])).toEqual(archived);

    expect(await scalar(admin,`select count(*)::int result from (
      select j.id from public.journal_entries j join public.journal_entry_lines l on l.journal_entry_id=j.id
      where j.branch_id=$1 and j.posting_status='POSTED' group by j.id
      having sum(l.debit)<>sum(l.credit)
    ) unbalanced`,[branch])).toBe(0);
  } finally {
    // Release a first, then any waiter. All work is on a discarded CI DB.
    for (const db of [a,b,admin]) {
      try { await db.query('ROLLBACK'); } catch { /* not connected or transaction gone */ }
      await db.end();
    }
  }
}, 90000);
