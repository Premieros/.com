import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';

// A disposable CI PostgreSQL transaction only, never the customer production DB.
const url=process.env.SUPABASE_DB_URL;
const isLocal=!!url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
(isLocal ? describe : describe.skip)('Linked split order payment header', () => {
 const db = new Client({ connectionString: url });
 beforeAll(async () => { await db.connect(); expect((await db.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true); });
 afterAll(async () => { await db.end(); });
 it.each(['cash','split'])('keeps pending charges partial after %s and preserves prior bills', async (firstMethod) => {
  const org=randomUUID(),branch=randomUUID(),warehouse=randomUUID(),user=randomUUID(),product=randomUUID();
  const tag=randomUUID().replace(/-/g,'').slice(0,12);
  const email=`ci-split-${tag}@ci.invalid`;
  await db.query('BEGIN');
  try{
   await db.query("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]'::jsonb,'global',true) on conflict(role) do nothing");
   await db.query("insert into public.organizations(id,name,slug) values($1,'CI Split Payment',$2)",[org,`ci-split-${tag}`]);
   await db.query("insert into public.branches(id,name,is_active,organization_id) values($1,'CI Split Branch',true,$2)",[branch,org]);
   await db.query("insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())",[user,email]);
   await db.query("select set_config('app.register_branch','on',true)");
   await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI Split Owner','super_admin',$3,true)",[user,email,branch]);
   await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('app.register_branch','off',true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
   await db.query("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI Split WH',$2,true,true)",[warehouse,branch]);
   await db.query("insert into public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) values($1,false,0,false) on conflict(branch_id) do update set tax_enabled=false,tax_rate=0,allow_negative_stock=false,updated_at=now()",[branch]);
   await db.query("select public.seed_account_mappings($1)",[branch]);
   await db.query("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,'CI Split Product',$2,5,20,20,true,'ready',$3)",[product,`CISP-${tag}`,branch]);
   const purchase=await db.query<{result:{success:boolean,error?:string}}>(
     "select public.process_purchase($1,null,$2,$3,25,0,0,25,25,'cash','completed','CI split seed',jsonb_build_array(jsonb_build_object('product_id',$4::text,'quantity',5,'unit_cost',5,'unit_name','piece','batch_number',$5::text))) result",
     [`PUR-SPLIT-${tag}`,branch,warehouse,product,`B-${tag}`]);
   expect(purchase.rows[0].result?.success,JSON.stringify(purchase.rows[0].result)).toBe(true);
   const shift = randomUUID();
   await db.query(`insert into public.shifts(id,branch_id,cashier_id,status,opening_amount)
     values($1,$2,$3,'open',0)`, [shift, branch, user]);

   const q=(sql:string,params:unknown[]=[])=>db.query(sql,params);
   const rpc=async(sql:string,params:unknown[]=[]) => (await q(sql,params)).rows[0].result;
   const table=(await q("insert into public.dining_tables(branch_id,name,status) values($1,'CI split table','occupied') returning id",[branch])).rows[0].id;
   const storedOrder=(await q("insert into public.orders(order_number,branch_id,order_type,status,cashier_id,subtotal,total,table_id) values($1,$2,'dine_in','open',$3,20,20,$4) returning id",['ORDER-'+tag,branch,user,table])).rows[0].id;
   const tableState=async()=>(await q("select status from public.dining_tables where id=$1",[table])).rows[0].status;
   const addItem=(notes:string)=>q("insert into public.order_items(order_id,product_id,quantity,unit_price,total,notes) values($1,$2,1,20,20,$3)",[storedOrder,product,notes]);
   await addItem('First saved line');
   const send = () => rpc('select public.send_to_kitchen($1,null::uuid) result',[storedOrder]);
   const events = async () => (await q("select count(*)::int n from public.order_kitchen_inventory_events where order_id=$1",[storedOrder])).rows[0].n;
   expect(await send()).toMatchObject({success:true,sent:[expect.objectContaining({quantity:1})]});
   // Ignore the first response, as a caller would after its request timed out.
   expect(await send()).toMatchObject({success:true,sent:[]});
   expect(await events()).toBe(1);

   // A repeated acknowledgement request with the same station key must reuse
   // the pending queue row. No agent is connected to this fixture.
   const station = (await q("select code from public.kitchen_stations where branch_id=$1 and is_active and code<>'cashier' order by code limit 1",[branch])).rows[0].code;
   const queueKey = `ci-kitchen:${storedOrder}:${station}`;
   const enqueue = () => rpc('select public.enqueue_cloud_kitchen_print($1,$2,$3::jsonb,$4) result',
     [branch,station,JSON.stringify({ text: 'CI queue fixture' }),queueKey]);
   const queued = await enqueue();
   expect(queued).toMatchObject({success:true,job_id:expect.any(String)});
   expect(await enqueue()).toMatchObject({success:true,job_id:queued.job_id});
   expect((await q("select count(*)::int n from public.cloud_print_jobs where branch_id=$1 and idempotency_key=$2 and station_code=$3",[branch,queueKey,station])).rows[0].n).toBe(1);

   await q("select public.set_kitchen_status($1,'served')",[storedOrder]);
   await addItem('Still unsent');
   const header=async()=>(await q("select status,payment_status,payment_at from public.orders where id=$1",[storedOrder])).rows[0];
   const preview=()=>rpc('select public.get_order_settlement_preview($1) result',[storedOrder]);
   const splitSql=(amount:number)=>`select public.process_sale_split_idempotent($1,$2,$3,$4,null,$5,${amount},0,'amount',0,0,${amount},$6::jsonb,'completed',$7::jsonb,$8,'dine_in',$10,$9,1) result`;
   const sql=splitSql(20);
   const payment=JSON.stringify([{payment_method:'cash',amount:8},{payment_method:'card',amount:12}]);
   const firstPreview=await preview();
   expect(firstPreview).toMatchObject({success:true,total:20});
   const params=['sale:'+randomUUID(),'BILL-ONE-'+tag,branch,warehouse,user,payment,JSON.stringify(firstPreview.items),shift,storedOrder,table];
   const deniedForeign=randomUUID(),foreignShift=randomUUID();
   await q("insert into public.branches(id,name,organization_id) values($1,'Foreign test branch',$2)",[deniedForeign,org]);
   await q("insert into public.shifts(id,branch_id,cashier_id,status,opening_amount) values($1,$2,$3,'open',0)",[foreignShift,deniedForeign,user]);
   const before=await header();
   if(firstMethod==='split') {
    await q('SAVEPOINT permission_scope');
    const outsider=randomUUID(),email=outsider+'@ci.invalid';
    await q("select set_config('app.register_branch','on',true)");
    await q('insert into auth.users(id,email) values($1,$2)',[outsider,email]);
    await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI other branch','branch_manager',$3,true)",[outsider,email,deniedForeign]);
    await q("update public.roles set permissions=coalesce(permissions,'[]'::jsonb)||$1::jsonb where role='branch_manager'",[JSON.stringify(['pos.payment.take'])]);
    await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('app.register_branch','off',true)",[outsider,JSON.stringify({sub:outsider,role:'authenticated'})]);
    await q('SET LOCAL ROLE authenticated');
    expect(await rpc(sql,params)).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
    await q('ROLLBACK TO SAVEPOINT permission_scope');
    expect(await header()).toEqual(before);

    // Artificial late failure on this order only. Rolling back to the
    // savepoint removes the fixture hook and releases its DDL lock promptly.
    await q('SAVEPOINT late_header_failure');
    await q(`create function pg_temp.ci_fail_split_header() returns trigger language plpgsql
      as $body$ begin raise exception 'CI_SPLIT_HEADER_FAILURE'; end $body$`);
    await q(`create trigger ci_fail_split_header before update of payment_status on public.orders
      for each row when (old.id='${storedOrder}'::uuid and new.payment_status='partial')
      execute function pg_temp.ci_fail_split_header()`);
    const failedLate=await rpc(sql,params);
    expect(failedLate).toMatchObject({success:false,error:'TRANSACTION_FAILED',detail:'CI_SPLIT_HEADER_FAILURE'});
    expect(await header()).toEqual(before);
    expect((await q("select count(*)::int n from public.sales where invoice_number=$1",[params[1]])).rows[0].n).toBe(0);
    expect((await q("select count(*)::int n from public.sale_payments where branch_id=$1",[branch])).rows[0].n).toBe(0);
    expect((await q("select count(*)::int n from public.journal_entries where branch_id=$1 and reference_type in ('sale','sale_split_tender_reclass')",[branch])).rows[0].n).toBe(0);
    expect((await q("select count(*)::int n from public.order_kitchen_inventory_events where order_id=$1 and settled_sale_id is not null",[storedOrder])).rows[0].n).toBe(0);
    await q('ROLLBACK TO SAVEPOINT late_header_failure');
   }

   const bad=await rpc(sql,[...params.slice(0,7),foreignShift,storedOrder,table]);
   expect(bad).toMatchObject({success:false,error:'NO_OPEN_SHIFT'});
   expect(await header()).toEqual(before);
   expect((await q("select count(*)::int n from public.sales where branch_id=$1 and invoice_number=$2",[branch,params[1]])).rows[0].n).toBe(0);
   const failed=await rpc(sql,[...params.slice(0,5),JSON.stringify([{payment_method:'cash',amount:8},{payment_method:'card',amount:9}]),...params.slice(6)]);
   expect(failed).toMatchObject({success:false,error:'SPLIT_PAYMENT_TOTAL_MISMATCH'});
   expect(await header()).toEqual(before);
   const normalSql=`select public.process_sale_idempotent($1,$2,$3,$4,null,$5,20,0,'amount',0,0,20,20,'cash','completed',$6::jsonb,$7,'dine_in',$9,$8,1) result`;
   const normalParams=[...params.slice(0,5), ...params.slice(6)];
   const firstSql=firstMethod==='split'?sql:normalSql;
   const firstParams=firstMethod==='split'?params:normalParams;
   const first=await rpc(firstSql,firstParams);
   expect(first,JSON.stringify(first)).toMatchObject({success:true});
   expect(await header()).toMatchObject({payment_status:'partial',payment_at:expect.any(Date)});
   expect(await rpc(firstSql,firstParams)).toMatchObject({success:true,idempotent_replay:true,sale_id:first.sale_id});
   expect(await header()).toMatchObject({status:'open'});
   expect((await q("select source_order_id from public.sales where id=$1",[first.sale_id])).rows[0].source_order_id).toBe(storedOrder);
   expect(await tableState()).toBe('occupied');
   const appended=['First saved line','Still unsent','Added after first bill'].map(notes=>({
    product_id:product,unit_name:'piece',quantity:1,unit_price:20,discount_amount:0,bonus_quantity:0,total:20,notes,
   }));
   expect(await rpc("select public.update_order(p_order_id=>$1,p_order_type=>'dine_in',p_table_id=>$2,p_items=>$3::jsonb,p_subtotal=>60,p_total=>60,p_status=>'open') result",[storedOrder,table,JSON.stringify(appended)])).toMatchObject({success:true});
   expect((await q("select count(*)::int n from public.order_items where order_id=$1",[storedOrder])).rows[0].n).toBe(3);
   const additions = await send();
   expect(additions).toMatchObject({success:true});
   expect(additions.sent.map((item: { notes: string }) => item.notes).sort()).toEqual(['Added after first bill','Still unsent']);
   expect(await send()).toMatchObject({success:true,sent:[]});
   expect(await events()).toBe(3);
   const nextPreview=await preview();
   expect(nextPreview).toMatchObject({success:true,total:40});
   const finalPayment=JSON.stringify([{payment_method:'cash',amount:16},{payment_method:'card',amount:24}]);
   const finalSql=splitSql(40);
   const finalParams=['sale:'+randomUUID(),'BILL-TWO-'+tag,branch,warehouse,user,finalPayment,JSON.stringify(nextPreview.items),shift,storedOrder,table];
   if(firstMethod==='cash') {
    // Another bill at the same table must stay occupied when this order closes.
    const peer=(await q("insert into public.orders(order_number,branch_id,order_type,status,cashier_id,subtotal,total,table_id) values($1,$2,'dine_in','open',$3,20,20,$4) returning id",['PEER-'+tag,branch,user,table])).rows[0].id;
    await q("insert into public.order_items(order_id,product_id,quantity,unit_price,total) values($1,$2,1,20,20)",[peer,product]);
   } else {
    // Force an error at the paid-header write, after the candidate already
    // tried to complete/vacate. Both updates and the final bill must roll back.
    await q('SAVEPOINT final_header_failure');
    await q(`create function pg_temp.ci_fail_paid_split_header() returns trigger language plpgsql
      as $body$ begin raise exception 'CI_FINAL_SPLIT_HEADER_FAILURE'; end $body$`);
    await q(`create trigger ci_fail_paid_split_header before update of payment_status on public.orders
      for each row when (old.id='${storedOrder}'::uuid and new.payment_status='paid')
      execute function pg_temp.ci_fail_paid_split_header()`);
    expect(await rpc(finalSql,finalParams)).toMatchObject({success:false,error:'TRANSACTION_FAILED',detail:'CI_FINAL_SPLIT_HEADER_FAILURE'});
    expect(await header()).toMatchObject({status:'open',payment_status:'partial'});
    expect(await tableState()).toBe('occupied');
    expect((await q("select count(*)::int n from public.sales where invoice_number=$1",[finalParams[1]])).rows[0].n).toBe(0);
    expect((await q("select count(distinct settled_sale_id)::int n from public.order_kitchen_inventory_events where order_id=$1",[storedOrder])).rows[0].n).toBe(1);
    await q('ROLLBACK TO SAVEPOINT final_header_failure');
   }
   const final=await rpc(finalSql,finalParams);
   expect(final,JSON.stringify(final)).toMatchObject({success:true});
   const completed=await header();
   expect(completed).toMatchObject({status:'completed',payment_status:'paid',payment_at:expect.any(Date)});
   expect((await q("select source_order_id from public.sales where id=$1",[final.sale_id])).rows[0].source_order_id).toBe(storedOrder);
   // Replaying the first served bill after finishing another bill must not downgrade the header.
   expect(await rpc(firstSql,firstParams)).toMatchObject({success:true,idempotent_replay:true,sale_id:first.sale_id});
   expect(await rpc(finalSql,finalParams)).toMatchObject({success:true,idempotent_replay:true,sale_id:final.sale_id});
   expect(await header()).toEqual(completed);
   expect(await tableState()).toBe(firstMethod==='split'?'vacant':'occupied');
   expect((await q("select count(distinct settled_sale_id)::int n from public.order_kitchen_inventory_events where order_id=$1 and branch_id=$2",[storedOrder,branch])).rows[0].n).toBe(2);
   expect((await q("select count(*)::int n, sum(amount)::float8 total from public.sale_payments where sale_id=any($1::uuid[])",[[first.sale_id,final.sale_id]])).rows[0]).toEqual(firstMethod==='split'?{n:4,total:60}:{n:2,total:40});
  } finally {await db.query('ROLLBACK');}
 });
});
