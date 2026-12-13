import { isExactSevenReplayInstalled } from './helpers/exactSevenReplay';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const disposable=Boolean(url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname) && process.env.CI==='true');
(disposable ? describe : describe.skip)('ERP-004 raw warehouse projection candidate (rollback only)',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect()});
 afterAll(async()=>{await db.end()});
 it('synchronizes receipt, kitchen reversal and FIFO removal without changing unrelated warehouse or ledger effects',async()=>{
  const [org,branch,whA,whB,unit,raw,user]=Array.from({length:7},()=>randomUUID());
  const tag=randomUUID().slice(0,8);
  await db.query('BEGIN');
  try {
   const aclSql=`select p.oid,p.proacl::text acl,p.prosecdef,p.proconfig
     from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where (n.nspname='public' and p.proname in ('_raw_add','_raw_remove_fifo'))
        or (n.nspname='private' and p.proname='consume_kitchen_raw_without_fifo_v1') order by p.oid`;
   const acl=(await db.query(aclSql)).rows;
   // Baseline rehearses the guarded DDL and ACL preservation; combined CI
   // already applied all four candidates atomically on its fresh database.
   if(process.env.ERP_TEST_SCHEMA!=='erp-security-candidates' && !(await isExactSevenReplayInstalled(db))){
    await db.query(readFileSync(new URL('../../scripts/db/candidates/erp004_raw_warehouse_projection_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8'));
   }
   expect((await db.query(aclSql)).rows).toEqual(acl);
   await db.query("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]'::jsonb,'global',true) on conflict(role) do nothing");
   await db.query("select set_config('app.register_branch','on',true)");
   await db.query("insert into public.organizations(id,name,slug) values($1,'CI ERP raw',$2)",[org,'ci-raw-'+tag]);
   await db.query("insert into public.branches(id,name,organization_id,is_active) values($1,'CI ERP raw',$2,true)",[branch,org]);
   const email='ci-erp-raw-'+tag+'@example.invalid';
   await db.query("insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())",[user,email]);
   await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI raw','super_admin',$3,true)",[user,email,branch]);
   await db.query("select set_config('app.register_branch','off',true),set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
   await db.query("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI raw A',$3,true,true),($2,'CI raw B',$3,true,false)",[whA,whB,branch]);
   await db.query("insert into public.measurement_units(id,code,name,symbol,is_active) values($1,$2,'CI raw unit','u',true)",[unit,'CI-RAW-'+tag]);
   await db.query("insert into public.raw_materials(id,code,name,unit_id,branch_id,is_active,default_cost) values($1,$2,'CI raw',$3,$4,true,2)",[raw,'CI-RM-'+tag,unit,branch]);
   const add=async(warehouse:string,qty:number,kind:string)=>{
    const res=(await db.query("select public._raw_add($1::uuid,$2::uuid,$3::uuid,$4::numeric,2::numeric,null::text,null::date,null::date,$5::text,$5::text,$6::uuid,null::text,$7::uuid) result",[raw,branch,warehouse,qty,kind,randomUUID(),user])).rows[0].result;
    expect(res.success,JSON.stringify(res)).toBe(true);
   };
   const state=async(warehouse:string)=>(await db.query(`select
     (select coalesce(sum(quantity),0)::float8 from public.raw_material_batches where branch_id=$1 and warehouse_id=$2 and raw_material_id=$3) batches,
     (select quantity::float8 from private.raw_warehouse_balances_v2 where branch_id=$1 and warehouse_id=$2 and raw_material_id=$3) projection,
     (select coalesce(sum(quantity),0)::float8 from public.inventory_ledger where branch_id=$1 and warehouse_id=$2 and raw_material_id=$3) ledger`,[branch,warehouse,raw])).rows[0];
   const scopeSql=readFileSync(new URL('../../scripts/readiness/inventory-ownership.sql',import.meta.url),'utf8');
   const scope=async():Promise<Record<string,number>>=>Object.fromEntries(Object.entries((await db.query(scopeSql)).rows[0]).map(([key,value])=>[key,Number(value)]));
   const beforeScope=await scope();
   await add(whA,5,'purchase');
   expect(await state(whA)).toEqual({batches:5,projection:5,ledger:5});
   await add(whB,3,'purchase');
   expect(await state(whB)).toEqual({batches:3,projection:3,ledger:3});
   const event=randomUUID();
   const consumed=(await db.query("select private.consume_kitchen_raw_without_fifo_v1($1,$2,$3,2,$4,null,$5) result",[raw,branch,whA,event,user])).rows[0].result;
   expect(consumed.success,JSON.stringify(consumed)).toBe(true);
   expect(await state(whA)).toEqual({batches:3,projection:3,ledger:3});
   const replay=(await db.query("select private.consume_kitchen_raw_without_fifo_v1($1,$2,$3,2,$4,null,$5) result",[raw,branch,whA,event,user])).rows[0].result;
   expect(replay).toMatchObject({success:false,error:'KITCHEN_MATERIAL_EVENT_ALREADY_DEDUCTED'});
   expect(await state(whA)).toEqual({batches:3,projection:3,ledger:3});
   // The existing kitchen snapshot restoration delegates to this same explicit _raw_add overload.
   // Simulate the stale projection observed in the read-only production audit.
   // A normal reversal must recompute from batches, not increment a stale cache.
   await db.query("update private.raw_warehouse_balances_v2 set quantity=-6 where branch_id=$1 and warehouse_id=$2 and raw_material_id=$3",[branch,whA,raw]);
   expect(await state(whA)).toEqual({batches:3,projection:-6,ledger:3});
   await add(whA,2,'kitchen_void');
   expect(await state(whA)).toEqual({batches:5,projection:5,ledger:5});
   // Simulate a missing projection for an existing warehouse. A subsequent
   // ordinary receipt must reconstruct the full balance, not just its delta.
   await db.query("delete from private.raw_warehouse_balances_v2 where branch_id=$1 and warehouse_id=$2 and raw_material_id=$3",[branch,whB,raw]);
   expect(await state(whB)).toEqual({batches:3,projection:null,ledger:3});
   await add(whB,2,'purchase');
   expect(await state(whB)).toEqual({batches:5,projection:5,ledger:5});
   const removed=(await db.query("select public._raw_remove_fifo($1::uuid,$2::uuid,$3::uuid,1::numeric,'production','production',$4::uuid,null,$5::uuid,false) result",[raw,branch,whA,randomUUID(),user])).rows[0].result;
   expect(removed).toMatchObject({success:true,removed:1,shortage:0});
   expect(await state(whA)).toEqual({batches:4,projection:4,ledger:4});
   expect(await state(whB)).toEqual({batches:5,projection:5,ledger:5});
   expect((await db.query("select quantity::float8 q from public.raw_material_inventory where branch_id=$1 and raw_material_id=$2",[branch,raw])).rows[0].q).toBe(9);
   const afterScope=await scope();
   expect(afterScope.stock_rows).toBeGreaterThan(beforeScope.stock_rows);
   for(const key of Object.keys(beforeScope).filter(k=>k!=='stock_rows')){
    expect(afterScope[key],key).toBe(beforeScope[key]);
   }
  }finally{await db.query('ROLLBACK')}
 });
});
