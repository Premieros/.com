import { isExactSevenReplayInstalled } from './helpers/exactSevenReplay';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Candidate DDL + synthetic fixtures must never execute on hosted Supabase.
const url = process.env.SUPABASE_DB_URL;
const disposable = Boolean(url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname) && process.env.CI === 'true');

(disposable ? describe : describe.skip)('ERP-002 inventory branch candidate (rollback only)',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect()});
 afterAll(async()=>{await db.end()});
 it('denies a branchless inventory-capable user and foreign branch without widening home-branch scope',async()=>{
  const [orgA,orgB,branchA,branchB,whA,whB,productA,productB,invA,invB,unit,rawA,rawB,homeUser,orphanUser,deniedUser]=Array.from({length:16},()=>randomUUID());
  const tag=randomUUID().slice(0,8), role='ci_adj_'+tag, deniedRole='ci_noadj_'+tag;
  await db.query('BEGIN');
  try {
   // Apply candidate transactionally. Preserve current ACLs and compare them.
   const aclSql=`select p.proname,p.proacl::text acl,p.prosecdef,p.proconfig
     from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname in ('add_inventory_batch','adjust_raw_stock','adjust_stock') order by p.proname,p.oid`;
   const before=(await db.query(aclSql)).rows;
   if (!(await isExactSevenReplayInstalled(db))) {
    await db.query(readFileSync(new URL('../../scripts/db/candidates/erp002_inventory_branch_guard_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8'));
   }
   expect((await db.query(aclSql)).rows).toEqual(before);

   await db.query("select set_config('app.register_branch','on',true)");
   await db.query(`insert into public.roles(role,name_ar,name_en,permissions,scope,is_active)
     values($1,'CI adjust','CI adjust','["inventory.adjust"]'::jsonb,'global',true),
           ($2,'CI no adjust','CI no adjust','[]'::jsonb,'global',true)`,[role,deniedRole]);
   await db.query("insert into public.organizations(id,name,slug) values($1,'CI ERP A',$3),($2,'CI ERP B',$4)",[orgA,orgB,'ci-erp-a-'+tag,'ci-erp-b-'+tag]);
   await db.query("insert into public.branches(id,name,organization_id,is_active) values($1,'CI A',$3,true),($2,'CI B',$4,true)",[branchA,branchB,orgA,orgB]);
   await db.query("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI WH A',$3,true,true),($2,'CI WH B',$4,true,true)",[whA,whB,branchA,branchB]);
   await db.query("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,'CI PA',$3,1,2,2,true,'ready',$5),($2,'CI PB',$4,1,2,2,true,'ready',$6)",[productA,productB,'CI-PA-'+tag,'CI-PB-'+tag,branchA,branchB]);
   await db.query("insert into public.inventory(id,product_id,warehouse_id,branch_id,quantity) values($1,$3,$5,$7,2),($2,$4,$6,$8,2)",[invA,invB,productA,productB,whA,whB,branchA,branchB]);
   await db.query("insert into public.measurement_units(id,code,name,symbol,is_active) values($1,$2,'CI Adj Unit','u',true)",[unit,'CI-ADJ-'+tag]);
   await db.query("insert into public.raw_materials(id,code,name,unit_id,default_cost,is_active,branch_id) values($1,$3,'CI raw A',$5,1,true,$6),($2,$4,'CI raw B',$5,1,true,$7)",[rawA,rawB,'CI-RA-'+tag,'CI-RB-'+tag,unit,branchA,branchB]);
   for(const [id,home,assignedRole,suffix] of [[homeUser,branchA,role,'home'],[orphanUser,null,role,'orphan'],[deniedUser,branchA,deniedRole,'denied']] as const){
    const email='ci-adj-'+suffix+'-'+tag+'@example.invalid';
    await db.query("insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())",[id,email]);
    await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI adjust user',$3,$4,true)",[id,email,assignedRole,home]);
   }
   await db.query("select set_config('app.register_branch','off',true)");
   const countsSql=`select (select count(*) from public.inventory_ledger where branch_id in ($1,$2)) ledger,
    (select count(*) from public.journal_entries where branch_id in ($1,$2)) journals,
    (select coalesce(sum(quantity),0) from public.inventory where branch_id in ($1,$2)) stock`;
   const snapshot=(await db.query(countsSql,[branchA,branchB])).rows[0];
   await db.query('SET LOCAL ROLE authenticated');
   const become=async(id:string)=>{await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})])};
   const call=async(sql:string,args:unknown[]) => (await db.query(sql,args)).rows[0].result;
   const reject=async(id:string, expected:string)=>{
    await become(id);
    expect(await call('select public.add_inventory_batch($1,$2,$3,1) result',[productB,whB,branchB])).toMatchObject({success:false,error:expected});
    expect(await call('select public.adjust_raw_stock($1,$2,5) result',[rawB,branchB])).toMatchObject({success:false,error:expected});
    expect(await call('select public.adjust_stock($1,5) result',[invB])).toMatchObject({success:false,error:expected});
   };
   await reject(orphanUser,'BRANCH_MISMATCH');
   await reject(homeUser,'BRANCH_MISMATCH');
   await reject(deniedUser,'NOT_ALLOWED');
   await become(homeUser);
   expect(await call('select public.adjust_stock($1,2) result',[invA])).toMatchObject({success:true,no_change:true});
   await db.query('RESET ROLE');
   expect((await db.query(countsSql,[branchA,branchB])).rows[0]).toEqual(snapshot);
  } finally { await db.query('ROLLBACK'); }
 });
});
