import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const disposable=url==='postgresql://postgres:postgres@localhost:5432/postgres' && process.env.CI==='true' && process.env.GITHUB_ACTIONS==='true';
(disposable?describe:describe.skip)('ERP-007 canonical catalog audit (rollback only)',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect()});
 afterAll(async()=>{await db.end()});
 it('detects field drift at equal counts and missing links/sites, and follows legacy updates',async()=>{
  const [org,branch,unit,raw]=Array.from({length:4},()=>randomUUID());
  const tag=randomUUID().slice(0,8);
  const sql=readFileSync(new URL('../../scripts/readiness/catalog-reconciliation.sql',import.meta.url),'utf8');
  const snapshot=async():Promise<Record<string,number>>=>Object.fromEntries(Object.entries((await db.query(sql)).rows[0]).map(([k,v])=>[k,Number(v)]));
  await db.query('BEGIN');
  try{
   const initial=await snapshot();
   await db.query("select set_config('app.register_branch','on',true)");
   await db.query("insert into public.organizations(id,name,slug) values($1,'CI ERP catalog',$2)",[org,'ci-cat-'+tag]);
   await db.query("insert into public.branches(id,name,organization_id,is_active) values($1,'CI ERP catalog',$2,true)",[branch,org]);
   await db.query("insert into public.measurement_units(id,code,name,symbol,is_active) values($1,$2,'CI catalog unit','u',true)",[unit,'CI-CAT-'+tag]);
   await db.query("insert into public.raw_materials(id,code,name,unit_id,branch_id,is_active,default_cost) values($1,$2,'CI raw',$3,$4,true,2)",[raw,'CI-CAT-RAW-'+tag,unit,branch]);
   const linked=(await db.query("select item_id from private.item_legacy_links where source_table='raw_materials' and source_id=$1",[raw])).rows[0].item_id;
   const clean=await snapshot();
   expect(clean).toEqual({...initial,legacy_rows:initial.legacy_rows+1,canonical_items:initial.canonical_items+1,canonical_sites:initial.canonical_sites+1});
   await db.query("update public.raw_materials set name='CI renamed raw',min_stock=7 where id=$1",[raw]);
   expect(await snapshot()).toEqual(clean);
   await db.query("savepoint drift");
   await db.query("update public.items set name='CI stale projection' where id=$1",[linked]);
   expect(await snapshot()).toEqual({...clean,item_field_mismatches:clean.item_field_mismatches+1});
   await db.query('rollback to savepoint drift');
   await db.query("delete from public.item_sites where item_id=$1 and branch_id=$2",[linked,branch]);
   expect(await snapshot()).toEqual({...clean,canonical_sites:clean.canonical_sites-1,missing_sites:clean.missing_sites+1});
   await db.query('rollback to savepoint drift');
   await db.query("delete from private.item_legacy_links where source_table='raw_materials' and source_id=$1",[raw]);
   expect(await snapshot()).toEqual({...clean,missing_links:clean.missing_links+1,unlinked_items:clean.unlinked_items+1});
   await db.query('rollback to savepoint drift');
   await db.query("delete from public.raw_materials where id=$1",[raw]);
   expect(await snapshot()).toEqual(initial);
  }finally{await db.query('ROLLBACK')}
 });
});
