import { randomUUID as u } from 'node:crypto';
import { Client } from 'pg';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
(local?describe:describe.skip)('Shift raw net recorded consumption (disposable native PG)',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect();expect((await db.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);});
 afterAll(async()=>db.end());
 const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
 const actor=(id:string)=>q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
 it('subtracts the three void units and one refunded unit from gross four, retains exact boundaries and zero/negative net',async()=>{
  const [org,otherOrg,a,b,c,whA,whB,whC,raw,zeroRaw,siblingRaw,otherRaw,unit,reader,denied,sale,admin]=Array.from({length:17},()=>u());
  const tag=u().slice(0,8),role='ci_shift_report_'+tag,deniedRole='ci_shift_denied_'+tag;
  await q('BEGIN');
  try{
   await q("insert into public.organizations(id,name,slug,business_type) values($1,'CI shift report',$1::uuid::text,'restaurant'),($2,'CI other org',$2::uuid::text,'restaurant')",[org,otherOrg]);
   await q("insert into public.branches(id,name,organization_id,is_active) values($1,'CI net A',$4,true),($2,'CI net B',$4,true),($3,'CI net C',$5,true)",[a,b,c,org,otherOrg]);
   await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values($1,'CI shift reader','CI shift reader','[\"shifts.report.shift\",\"history.unlimited\"]','branch',true),($2,'CI denied','CI denied','[\"products.view\"]','branch',true)",[role,deniedRole]);
   await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]'::jsonb,'global',true) on conflict(role) do nothing");
   await q("select set_config('app.register_branch','on',true)");
   for(const [id,r] of [[admin,'super_admin'],[reader,role],[denied,deniedRole]]){
    await q('insert into auth.users(id,email) values($1,$2)',[id,id+'@ci.invalid']);
    await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI operator',$3,$4,true)",[id,id+'@ci.invalid',r,a]);
   }
   await q("select set_config('app.register_branch','off',true)");
   // Fixture setup uses the existing synthetic authorized seed actor.
   // The report itself is tested only as the ordinary branch reader.
   await actor(admin);
   await q("insert into public.warehouses(id,branch_id,name,warehouse_type) values($1,$4,'CI raw A','raw'),($2,$5,'CI raw B','raw'),($3,$6,'CI raw C','raw')",[whA,whB,whC,a,b,c]);
   await q("insert into public.measurement_units(id,code,name,symbol,is_active) values($1,$2,'CI piece','pc',true)",[unit,'CIU-'+tag]);
   for(const [id,branch,name] of [[raw,a,'CI tissue'],[zeroRaw,a,'CI zero'],[siblingRaw,b,'CI sibling'],[otherRaw,c,'CI other']]){
    await q("insert into public.raw_materials(id,branch_id,code,name,unit_id,default_cost,is_active) values($1,$2,$3,$4,$5,99,true)",[id,branch,id,name,unit]);
   }
   const time=Number((await q("select extract(epoch from now())*1000 as ms")).rows[0].ms);
   const from=new Date(time-3600000).toISOString(),to=new Date(time-600000).toISOString();
   const at=(offset:number)=>new Date(time-3600000+offset).toISOString();
   await q("insert into public.sales(id,branch_id,warehouse_id,cashier_id,invoice_number,subtotal,total,paid_amount,status,created_at) values($1,$2,$3,$4,$5,10,10,10,'refunded',$6)",[sale,a,whA,reader,'CI-NET-'+tag,at(1200000)]);
   const ledger=async(branch:string,wh:string,material:string,qty:number,cost:number,entry:string,reference:string,refId:string|null,created:string)=>
    q("insert into public.inventory_ledger(branch_id,warehouse_id,raw_material_id,quantity,unit_cost,total_cost,entry_type,reference_type,reference_id,created_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",[branch,wh,material,qty,qty===0?0:Math.abs(cost/qty),cost,entry,reference,refId,created]);
   // All 7 rows are synthetic canonical ledger shapes; no writer is called.
   await ledger(a,whA,raw,-1,-4,'kitchen_send','kitchen_send',u(),from);
   await ledger(a,whA,raw,-2,-8,'kitchen_send','kitchen_send',u(),at(60000));
   await ledger(a,whA,raw,-1,-4,'kitchen_send','kitchen_send',u(),at(120000));
   for(const offset of [1260000,1320000,1380000]) await ledger(a,whA,raw,1,4,'kitchen_void','kitchen_send',u(),at(offset));
   await ledger(a,whA,raw,1,4,'refund','sale',sale,to);
   // Exclude out-of-window and unrelated movements.
   await ledger(a,whA,raw,-90,-360,'kitchen_send','kitchen_send',u(),at(-1));
   await ledger(a,whA,raw,-80,-320,'kitchen_send','kitchen_send',u(),at(3000001));
   await ledger(a,whA,raw,-7,-28,'waste','waste',u(),at(800000));
   await ledger(a,whA,raw,10,40,'purchase','purchase',u(),at(800000));
   await ledger(a,whA,zeroRaw,-1,0,'sale','sale',sale,at(800000));
   await ledger(a,whA,zeroRaw,1,0,'refund','sale',sale,at(1500000));
   await ledger(b,whB,siblingRaw,-3,-12,'kitchen_send','kitchen_send',u(),at(800000));
   await ledger(c,whC,otherRaw,-9,-36,'kitchen_send','kitchen_send',u(),at(800000));
   const read=async(branch:string,start:string=from,end:string=to)=>(await q('select * from public.get_shift_raw_net_consumption($1,$2,$3)',[branch,start,end])).rows;
   const rejects=async(branch:string,start:string,end:string,reason:RegExp)=>{
    await q('SAVEPOINT report_reject');
    try{await expect(read(branch,start,end)).rejects.toThrow(reason);}
    finally{await q('ROLLBACK TO SAVEPOINT report_reject');await q('RELEASE SAVEPOINT report_reject');}
   };
   await actor(reader);await q('SET LOCAL ROLE authenticated');
   expect((await q("select public.can_permission('shifts.report.shift') shift,public.can_permission('reports.costing') costing,public.is_pos_admin() admin")).rows[0]).toEqual({shift:true,costing:false,admin:false});
   const rows=await read(a);
   expect(rows).toHaveLength(2);
   const tissue=rows.find(r=>r.raw_material_id===raw)!;
   expect(tissue).toMatchObject({raw_material_name:'CI tissue',unit_name:'pc',cost_unknown:false});
   expect([tissue.consumed_quantity,tissue.returned_quantity,tissue.net_quantity,tissue.recorded_issue_cost,tissue.recorded_return_cost,tissue.net_recorded_cost].map(Number)).toEqual([4,4,0,16,16,0]);
   const zero=rows.find(r=>r.raw_material_id===zeroRaw)!;
   expect([zero.consumed_quantity,zero.returned_quantity,zero.net_quantity,zero.net_recorded_cost,zero.zero_cost_issued_quantity,zero.zero_cost_returned_quantity].map(Number)).toEqual([1,1,0,0,1,1]);
   expect(zero.cost_unknown).toBe(false);
   const returnOnly=(await read(a,at(1250000),to)).find(r=>r.raw_material_id===raw)!;
   expect([returnOnly.consumed_quantity,returnOnly.returned_quantity,returnOnly.net_quantity,returnOnly.net_recorded_cost].map(Number)).toEqual([0,4,-4,-16]);
   await rejects(a,to,from,/INVALID_RANGE/);
   await rejects(b,from,to,/BRANCH_MISMATCH/);
   await rejects(c,from,to,/BRANCH_MISMATCH/);
   // Gross RPC remains the unchanged old contract (quantity four).
   const original=(await q('select * from public.get_raw_consumption_cost_breakdown($1,$2,$3)',[a,from,to])).rows.find(r=>r.raw_material_id===raw)!;
   expect(Number(original.consumed_quantity)).toBe(4);
   await q('RESET ROLE');await actor(denied);await q('SET LOCAL ROLE authenticated');
   await rejects(a,from,to,/NOT_ALLOWED/);
   await q('RESET ROLE');
   expect((await q("select has_function_privilege('anon','public.get_shift_raw_net_consumption(uuid,timestamptz,timestamptz)','execute') anon,has_function_privilege('service_role','public.get_shift_raw_net_consumption(uuid,timestamptz,timestamptz)','execute') service")).rows[0]).toEqual({anon:false,service:false});
  } finally {await q('ROLLBACK');}
 });
});
