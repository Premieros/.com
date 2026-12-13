import { isExactSevenReplayInstalled } from './helpers/exactSevenReplay';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const disposable=Boolean(url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname) && process.env.CI==='true');
(disposable ? describe : describe.skip)('ERP-005 legacy bulk deletion guard (rollback only)',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect()});
 afterAll(async()=>{await db.end()});
 it('denies bulk cleanup before any destructive statement for financial or stock history',async()=>{
  const [org,finance,stock,empty,user,journal,dr,cr,wh,unit,raw,areaA,areaB,areaC]=Array.from({length:14},()=>randomUUID());
  const tag=randomUUID().slice(0,8);
  await db.query('BEGIN');
  try {
   const aclSql=`select proacl::text acl,prosecdef,proconfig from pg_proc
    where oid in ('public.admin_data_delete_section(uuid,text)'::regprocedure,'public.admin_data_seed_all(uuid)'::regprocedure) order by oid`;
   const before=(await db.query(aclSql)).rows;
   const archivedInstalled = await isExactSevenReplayInstalled(db);
   if(process.env.ERP_TEST_SCHEMA!=='erp-security-candidates' && !archivedInstalled){
    await db.query(readFileSync(new URL('../../scripts/db/candidates/erp005_admin_bulk_delete_guard_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8'));
   }
   expect((await db.query(aclSql)).rows).toEqual(before);
   await db.query("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]'::jsonb,'global',true) on conflict(role) do nothing");
   await db.query("select set_config('app.register_branch','on',true)");
   await db.query("insert into public.organizations(id,name,slug) values($1,'CI ERP delete',$2)",[org,'ci-delete-'+tag]);
   await db.query("insert into public.branches(id,name,organization_id,is_active) values($1,'CI finance',$4,true),($2,'CI stock',$4,true),($3,'CI empty',$4,true)",[finance,stock,empty,org]);
   const email='ci-erp-delete-'+tag+'@example.invalid';
   await db.query("insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())",[user,email]);
   await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI admin','super_admin',$3,true)",[user,email,finance]);
   await db.query("select set_config('app.register_branch','off',true),set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
   await db.query("insert into public.chart_of_accounts(id,branch_id,code,name,account_type) values($1,$3,$4,'CI Cash','asset'),($2,$3,$5,'CI Revenue','income')",[dr,cr,finance,'CI-'+tag+'A','CI-'+tag+'R']);
   await db.query("insert into public.journal_entries(id,branch_id,entry_number,description,posting_status) values($1,$2,$3,'CI rollback','DRAFT')",[journal,finance,'CI-JRN-'+tag]);
   await db.query("insert into public.journal_entry_lines(journal_entry_id,account_id,debit,credit) values($1,$2,10,0),($1,$3,0,10)",[journal,dr,cr]);
   await db.query("update public.journal_entries set posting_status='POSTED' where id=$1",[journal]);
   await db.query("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI stock warehouse',$2,true,true)",[wh,stock]);
   await db.query("insert into public.measurement_units(id,code,name,symbol,is_active) values($1,$2,'CI unit','u',true)",[unit,'CI-DEL-'+tag]);
   await db.query("insert into public.raw_materials(id,code,name,unit_id,branch_id,is_active,default_cost) values($1,$2,'CI raw',$3,$4,true,2)",[raw,'CI-RM-'+tag,unit,stock]);
   const movement=(await db.query("select public._raw_add($1::uuid,$2::uuid,$3::uuid,5::numeric,2::numeric,null::text,null::date,null::date,'purchase','purchase',$4::uuid,null::text,$5::uuid) result",[raw,stock,wh,randomUUID(),user])).rows[0].result;
   expect(movement.success,JSON.stringify(movement)).toBe(true);
   await db.query("insert into public.dining_areas(id,branch_id,name) values($1,$4,'CI protected finance'),($2,$5,'CI protected stock'),($3,$6,'CI empty cleanup')",[areaA,areaB,areaC,finance,stock,empty]);
   const defaultLayoutSql=`select a.id area_id,t.id table_id,t.name,t.is_active
     from public.dining_areas a left join public.dining_tables t
       on t.area_id=a.id and t.branch_id=a.branch_id
     where a.branch_id=$1 and a.is_default order by t.id`;
   const defaultLayout=(await db.query(defaultLayoutSql,[empty])).rows;
   expect(defaultLayout).not.toHaveLength(0);
   const call=async(branch:string,section:string)=>(await db.query("select public.admin_data_delete_section($1,$2) result",[branch,section])).rows[0].result;
   const seed=async(branch:string)=>(await db.query("select public.admin_data_seed_all($1) result",[branch])).rows[0].result;
   const seedStateSql=`select
     (select count(*)::int from public.products where branch_id=$1) products,
     (select count(*)::int from public.raw_materials where branch_id=$1) raws,
     (select count(*)::int from public.raw_material_batches where branch_id=$1) batches,
     (select count(*)::int from public.inventory_ledger where branch_id=$1) ledger,
     (select count(*)::int from public.journal_entries where branch_id=$1) journals,
     (select count(*)::int from public.sales where branch_id=$1) sales,
     (select count(*)::int from public.purchases where branch_id=$1) purchases,
     (select count(*)::int from public.expenses where branch_id=$1) expenses`;
   const seedState=(await db.query(seedStateSql,[empty])).rows[0];
   await db.query('SET LOCAL ROLE authenticated');
   await db.query("select set_config('app.user_id',$1,true)",[randomUUID()]);
   expect(await call(finance,'accounting')).toMatchObject({success:false,error:'SUPER_ADMIN_ONLY'});
   expect(await seed(empty)).toMatchObject({success:false,error:'SUPER_ADMIN_ONLY'});
   await db.query("select set_config('app.user_id',$1,true)",[user]);
   expect(await call(randomUUID(),'all')).toMatchObject({success:false,error:'BRANCH_NOT_FOUND'});
   expect(await seed(randomUUID())).toMatchObject({success:false,error:'BRANCH_NOT_FOUND'});
   expect(await seed(empty)).toMatchObject({success:false,error:'DEMO_SEED_REQUIRES_ISOLATION'});
   expect(await seed(stock)).toMatchObject({success:false,error:'DEMO_SEED_REQUIRES_ISOLATION'});
   expect(await call(finance,'invalid')).toMatchObject({success:false,error:'INVALID_SECTION'});

   // The shipped guard refuses every section below, but routes tables/all to
   // the safe floor-plan workflow before inspecting history. The older
   // staged candidate checks history first. Assert each exact contract.
   const busyDenial = (section: string) => archivedInstalled
     ? (section === 'tables' || section === 'all'
         ? 'USE_SAFE_FLOOR_PLAN_WORKFLOW'
         : 'BRANCH_HAS_OPERATIONAL_HISTORY_OR_LINKS')
     : 'BRANCH_HAS_ACCOUNTING_OR_STOCK_HISTORY';
   for(const section of ['accounting','customers','suppliers','catalog','sales','orders','purchasing','manufacturing','shifts','warehouses','expenses','tables','all']){
    expect(await call(finance,section)).toMatchObject({success:false,error:busyDenial(section)});
   }
   for(const section of ['manufacturing','warehouses','catalog','all']){
    expect(await call(stock,section)).toMatchObject({success:false,error:busyDenial(section)});
   }
   // Bulk floor-plan deletion is not a valid positive control: even a new
   // branch has protected system-managed tables. Use its supported workflow.
   expect(await call(empty,'tables')).toMatchObject({success:false,error:'USE_SAFE_FLOOR_PLAN_WORKFLOW'});
   expect(await call(empty,'all')).toMatchObject({success:false,error:'USE_SAFE_FLOOR_PLAN_WORKFLOW'});
   const permitted=await call(empty,'expenses');
   expect(permitted,JSON.stringify(permitted)).toMatchObject({success:true});
   const safeArea=(await db.query("select public.floor_plan_remove_custom_area($1,false) result",[areaC])).rows[0].result;
   expect(safeArea,JSON.stringify(safeArea)).toMatchObject({success:true});
   await db.query('RESET ROLE');
   expect((await db.query(seedStateSql,[empty])).rows[0]).toEqual(seedState);
   expect((await db.query(defaultLayoutSql,[empty])).rows).toEqual(defaultLayout);
   expect((await db.query("select count(*)::int n,coalesce(sum(debit-credit),0)::float8 net from public.journal_entry_lines where journal_entry_id=$1",[journal])).rows[0]).toEqual({n:2,net:0});
   expect((await db.query("select posting_status from public.journal_entries where id=$1",[journal])).rows[0].posting_status).toBe('POSTED');
   expect((await db.query("select sum(quantity)::float8 q from public.inventory_ledger where branch_id=$1 and raw_material_id=$2",[stock,raw])).rows[0].q).toBe(5);
   expect((await db.query("select sum(quantity)::float8 q from public.raw_material_batches where branch_id=$1 and raw_material_id=$2",[stock,raw])).rows[0].q).toBe(5);
   expect((await db.query("select count(*)::int n from public.dining_areas where id=any($1::uuid[])",[[areaA,areaB]])).rows[0].n).toBe(2);
   expect((await db.query("select count(*)::int n from public.dining_areas where id=$1",[areaC])).rows[0].n).toBe(0);
  }finally{await db.query('ROLLBACK')}
 });
});
