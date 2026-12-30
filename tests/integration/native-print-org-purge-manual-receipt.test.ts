import {randomUUID} from 'node:crypto';import assert from 'node:assert/strict';import {Client} from 'pg';
import {describe,it} from 'vitest';
const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname);
(local?describe:describe.skip)('native print derivatives during explicit full organization purge',()=>{
it('removes only the confirmed synthetic tenant print records and refuses mismatched references',async()=>{
const db=new Client({connectionString:url});await db.connect();
const q=(s:string,v:unknown[]=[])=>db.query(s,v);
const one=async(s:string,v:unknown[]=[])=> (await q(s,v)).rows[0];
try{
assert.equal((await one('select auth.is_ci_stub() ok')).ok,true);
const auth=async(c:Client,admin:string)=>{await c.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[admin,JSON.stringify({sub:admin,role:'authenticated'})]);await c.query('set local role authenticated');};
async function fixture(mode:string){
const [org,branch,warehouse,admin,product,category,device,manager]=Array.from({length:8},()=>randomUUID());
await q("insert into public.organizations(id,name,slug) values($1::uuid,'CI only','ci-'||$1::uuid::text)",[org]);await q("insert into public.branches(id,name,is_active,organization_id) values($1,'CI branch',true,$2)",[branch,org]);await q("select set_config('app.register_branch','on',true)");await q("insert into auth.users(id,email) values($1,$2)",[admin,admin+'@ci.invalid']);await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI admin','super_admin',$3,true)",[admin,admin+'@ci.invalid',branch]);await q("insert into auth.users(id,email) values($1,$2)",[manager,manager+'@ci.invalid']);await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI manager','branch_manager',$3,true)",[manager,manager+'@ci.invalid',branch]);await q("update public.roles set permissions=coalesce(permissions,'[]'::jsonb)||'[\"settings.manage\",\"pos.view\",\"pos.print_kitchen\"]'::jsonb where role='branch_manager'");await q("select set_config('app.register_branch','off',true),set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[admin,JSON.stringify({sub:admin,role:'authenticated'})]);
await q("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI WH',$2,true,true)",[warehouse,branch]);await q("insert into public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock,remote_kitchen_print_enabled,kitchen_receipt_print_enabled) values($1,false,0,false,true,true) on conflict(branch_id) do update set remote_kitchen_print_enabled=true,kitchen_receipt_print_enabled=true",[branch]);await q("select public.seed_account_mappings($1)",[branch]);const station=(await one("select id from public.kitchen_stations where branch_id=$1 and code='drinks' and is_active",[branch])).id;
await q("insert into public.categories(id,name,branch_id,kitchen_station_id) values($1,'CI prep',$2,$3)",[category,branch,station]);await q("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id,category_id) values($1,'CI coffee',$2,5,20,20,true,'ready',$3,$4)",[product,'SKU-'+product,branch,category]);const purchase=(await one("select public.process_purchase($1,null,$2,$3,100,0,0,100,100,'cash','completed','CI stock',jsonb_build_array(jsonb_build_object('product_id',$4::text,'quantity',20,'unit_cost',5,'unit_name','piece','batch_number',$5::text))) result",['PUR-'+product,branch,warehouse,product,'LOT-'+product])).result;assert.equal(purchase.success,true,JSON.stringify(purchase));
await auth(db,admin);if(mode==='exact'){const en=(await one('select public.desktop_portable_enable_exact_station($1,$2) r',[branch,station])).r;assert.equal(en.success,true)}else if(mode==='native'){await q('reset role');await auth(db,manager);const en=(await one("select public.bind_desktop_print_station($1,$2,'bar','CI printer',80,$3) r",[branch,device,station])).r;assert.equal(en.success,true,JSON.stringify(en));}await q('reset role');return {branch,admin,manager,product,station,device,mode};}
async function make(f:Awaited<ReturnType<typeof fixture>>,qty:number){await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[f.admin,JSON.stringify({sub:f.admin,role:'authenticated'})]);const order=(await one("insert into public.orders(order_number,branch_id,order_type,status,cashier_id,subtotal,total) values($1,$2,'takeaway','open',$3,$4,$4) returning id",['CI-'+randomUUID(),f.branch,f.admin,qty*20])).id;const line=(await one('insert into public.order_items(order_id,product_id,quantity,unit_price,total) values($1,$2,$3,20,$4) returning id',[order,f.product,qty,qty*20])).id;await auth(db,f.admin);const send=(await one('select public.send_to_kitchen_with_branch_print($1,null,true) r',[order])).r;assert.equal(send.success,true,JSON.stringify(send));assert.equal((await one('select public.send_to_kitchen_with_branch_print($1,null,true) r',[order])).r.branch_print_stations.length,0);await q('reset role');const origin=await one('select * from premier_native_print.kitchen_job_origins where branch_id=$1 and order_id=$2',[f.branch,order]);assert.equal(origin.events[0][0].quantity,qty);const job=await getJob(origin);assert.equal(job.state,'pending');return {...f,order,line,origin,job};}
const getJob=async(o:{queue_kind:string;job_id:string})=>o.queue_kind==='exact'?one('select state,template from premier_native_print.exact_station_jobs where id=$1',[o.job_id]):one('select status state,payload template from public.cloud_print_jobs where id=$1',[o.job_id]);
async function reserveManualReceipt(f:Awaited<ReturnType<typeof make>>) {
  const saleId=randomUUID();
  await q("reset role");
  await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[f.admin,JSON.stringify({sub:f.admin,role:'authenticated'})]);
  await q("insert into premier_native_print.routes(branch_id,station,device_id,staff_id,printer_name,paper_width_mm) values($1,'cashier',$2,$3,'CI cashier route',80)",[f.branch,f.device,f.admin]);
  await q("insert into public.sales(id,branch_id,invoice_number,payment_method,total,paid_amount,status) values($1,$2,$3,'cash',20,20,'completed')",[saleId,f.branch,'CI-MANUAL-'+saleId]);
  await auth(db,f.admin);
  const out=(await one("select public.desktop_print_reserve_manual_receipt($1,$2,1,null,$3::jsonb,$4) r",[f.branch,saleId,JSON.stringify({kind:'customer',title:'CI receipt'}),'CI receipt'])).r;
  assert.equal(out.success,true);
  await q('reset role');
  assert.equal((await one('select manual_job_id from premier_native_print.receipt_attempts where sale_id=$1',[saleId])).manual_job_id,out.ticketId);
  return {saleId,jobId:out.ticketId};
}
for(const mode of ['exact','native','manual','portable','receipt','manual-receipt']){
 await q('begin');try{
  const target=await make(await fixture(mode==='manual'?'native':mode==='portable'||mode==='receipt'||mode==='manual-receipt'?'cloud':mode),1);
  if(mode==='manual'){
    await auth(db,target.manager);
    assert.equal((await one('select public.desktop_print_handoff_manual($1,$2) r',[target.branch,target.origin.job_id])).r.success,true);
    await q('reset role');
  }else if(mode==='portable'){
    await auth(db,target.admin);
    assert.equal((await one("select public.desktop_portable_mobile_claim($1,'bar') r",[target.branch])).r.job.id,target.origin.job_id);
    assert.equal((await one("select public.desktop_portable_print_reserve($1,'kitchen',$2) r",[target.branch,'CI-reserve-'+randomUUID()])).r.success,true);
    await q('reset role');
  }else if(mode==='manual-receipt'){
    await reserveManualReceipt(target);
  }else if(mode==='receipt'){
    const saleId=randomUUID();
    await q("insert into public.sales(id,branch_id,invoice_number,payment_method,total) values($1,$2,$3,'cash',20)",[saleId,target.branch,'CI-SALE-'+saleId]);
    await q("insert into premier_native_print.receipt_attempts(sale_id,print_number,branch_id,staff_id,device_id) values($1,1,$2,$3,$4)",[saleId,target.branch,target.manager,target.device]);
  }
  await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[target.admin,JSON.stringify({sub:target.admin,role:'authenticated'})]);
  const foreign=await make(await fixture(mode==='exact'?'native':'exact'),1);
  const tOrg=(await one('select organization_id id from public.branches where id=$1',[target.branch])).id;
  const tName=(await one('select name from public.organizations where id=$1',[tOrg])).name;
  const fOrg=(await one('select organization_id id from public.branches where id=$1',[foreign.branch])).id;
  await auth(db,foreign.admin);
  const preview=(await one('select public.super_admin_preview_organization_deletion($1) r',[tOrg])).r;
  console.log(mode+' PREVIEW',JSON.stringify({success:preview.success,eligible:preview.eligible,blockers:preview.blockers,error:preview.error}));
  await q('savepoint deletion_attempt');
  try {
    const result=(await one("select public.super_admin_delete_organization($1,$2,'DELETE') r",[tOrg,tName])).r;
    console.log(mode+' RESULT',JSON.stringify({success:result.success,deleted:result.deleted,error:result.error,detail:result.detail}));assert.equal(result.success,true);assert.equal(result.deleted,true);
    await q('reset role');
    const check=await one("select exists(select 1 from public.organizations where id=$1) target_org, exists(select 1 from public.organizations where id=$2) foreign_org,exists(select 1 from premier_native_print.kitchen_job_origins where job_id=$3) target_origin,exists(select 1 from premier_native_print.kitchen_job_origins where job_id=$4) foreign_origin",[tOrg,fOrg,target.origin.job_id,foreign.origin.job_id]);
    assert.equal(check.foreign_org,true);assert.equal(check.foreign_origin,true);assert.deepEqual(check,{target_org:false,foreign_org:true,target_origin:false,foreign_origin:true});
    const leftovers=await one("select (select count(*) from premier_native_print.routes where branch_id=$1)+(select count(*) from premier_native_print.tickets where branch_id=$1)+(select count(*) from premier_native_print.exact_station_branches where branch_id=$1)+(select count(*) from premier_native_print.exact_station_jobs where branch_id=$1)+(select count(*) from premier_native_print.manual_handoffs where branch_id=$1)+(select count(*) from premier_native_print.portable_mobile_claims where branch_id=$1)+(select count(*) from premier_native_print.portable_jobs where branch_id=$1)+(select count(*) from premier_native_print.receipt_attempts where branch_id=$1) n",[target.branch]);
    assert.equal(Number(leftovers.n),0);assert.equal(Number((await one('select count(*) n from public.cloud_print_jobs where branch_id=$1',[target.branch])).n),0);console.log('PASS '+mode+' full scoped deletion, foreign queue/provenance intact, no private leftovers');
  }catch(e){
    console.log(mode+' ERROR',e instanceof Error?e.message:String(e));
    await q('rollback to savepoint deletion_attempt');await q('reset role');
    const check=await one("select exists(select 1 from public.organizations where id=$1) target_org, exists(select 1 from public.organizations where id=$2) foreign_org,exists(select 1 from premier_native_print.kitchen_job_origins where job_id=$3) target_origin,exists(select 1 from premier_native_print.kitchen_job_origins where job_id=$4) foreign_origin",[tOrg,fOrg,target.origin.job_id,foreign.origin.job_id]);
    assert.deepEqual(check,{target_org:true,foreign_org:true,target_origin:true,foreign_origin:true});throw e;
  }
 }finally{await q('rollback');}
}
for(const kind of ['ticket-parent','exact-station','foreign-claimed-user','manual-receipt-parent','manual-receipt-parent-in']){
 await q('begin');try{
  const target=await make(await fixture('cloud'),1);
  const foreign=await make(await fixture('cloud'),1);
  const tOrg=(await one('select organization_id id from public.branches where id=$1',[target.branch])).id;
  const tName=(await one('select name from public.organizations where id=$1',[tOrg])).name;
  const fOrg=(await one('select organization_id id from public.branches where id=$1',[foreign.branch])).id;
  // Deliberately inconsistent rows are synthetic local schema fixtures.
  // Verify guarded purge rejects them instead of modifying another tenant.
  let receiptLinks: {saleId:string;manualJobId:string|null}[]=[];
  if(kind==='ticket-parent'){
    await q("insert into premier_native_print.tickets(job_id,branch_id,device_id,owner_staff_id,station,body) values($1,$2,$3,$4,'bar','{}')",[foreign.origin.job_id,target.branch,target.device,target.manager]);
  }else if(kind==='exact-station'){
    await q("insert into premier_native_print.exact_station_jobs(branch_id,station_id,event_key,template) values($1,$2,$3,$4::jsonb)",[foreign.branch,target.station,'CI-cross-'+randomUUID(),JSON.stringify({kind:'kitchen'})]);
  }else if(kind==='manual-receipt-parent'||kind==='manual-receipt-parent-in'){
    const linked=await reserveManualReceipt(target);
    const other=await reserveManualReceipt(foreign);
    // Synthetic pre-existing mismatched link; no actual customer or production data.
    if(kind==='manual-receipt-parent'){
      await q("update premier_native_print.receipt_attempts set manual_job_id=null,device_id=$2 where sale_id=$1",[other.saleId,foreign.device]);
      await q("update premier_native_print.receipt_attempts set manual_job_id=$2 where sale_id=$1",[linked.saleId,other.jobId]);
    }else{
      await q("update premier_native_print.receipt_attempts set manual_job_id=null,device_id=$2 where sale_id=$1",[linked.saleId,target.device]);
      await q("update premier_native_print.receipt_attempts set manual_job_id=$2 where sale_id=$1",[other.saleId,linked.jobId]);
    }
    receiptLinks=[{saleId:linked.saleId,manualJobId:kind==='manual-receipt-parent'?other.jobId:null},{saleId:other.saleId,manualJobId:kind==='manual-receipt-parent'?null:linked.jobId}];
  }else{
    await q("update public.cloud_print_jobs set claimed_by_user=$2 where id=$1",[foreign.origin.job_id,target.manager]);
  }
  await auth(db,foreign.admin);
  const preview=(await one('select public.super_admin_preview_organization_deletion($1) r',[tOrg])).r;
  assert.equal(preview.eligible,false);assert.ok(preview.blockers.includes('CROSS_ORGANIZATION_PRINT_REFERENCE'));
  const result=(await one("select public.super_admin_delete_organization($1,$2,'DELETE') r",[tOrg,tName])).r;
  assert.equal(result.success,false);assert.equal(result.error,'CROSS_ORGANIZATION_DEPENDENCIES');
  await q('reset role');
  const check=await one("select exists(select 1 from public.organizations where id=$1) target_org, exists(select 1 from public.organizations where id=$2) foreign_org,exists(select 1 from premier_native_print.kitchen_job_origins where job_id=$3) target_origin,exists(select 1 from premier_native_print.kitchen_job_origins where job_id=$4) foreign_origin",[tOrg,fOrg,target.origin.job_id,foreign.origin.job_id]);
  assert.deepEqual(check,{target_org:true,foreign_org:true,target_origin:true,foreign_origin:true});
  for(const link of receiptLinks){
    const actual=await one('select manual_job_id from premier_native_print.receipt_attempts where sale_id=$1',[link.saleId]);
    assert.equal(actual.manual_job_id,link.manualJobId);
    if(link.manualJobId)assert.equal((await one('select exists(select 1 from premier_native_print.manual_handoffs where job_id=$1) present',[link.manualJobId])).present,true);
  }
  console.log('PASS '+kind+' cross-tenant relationship blocks preview and purge; both synthetic tenants intact');
 }finally{await q('rollback');}
}
}finally{await db.end();}
},120000);
});
