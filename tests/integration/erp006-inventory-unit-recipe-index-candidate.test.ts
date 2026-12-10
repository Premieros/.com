import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const disposable=url==='postgresql://postgres:postgres@localhost:5432/postgres' && process.env.CI==='true' && process.env.GITHUB_ACTIONS==='true';

type Plan={ 'Node Type':string; 'Total Cost':number; 'Index Name'?:string; Plans?:Plan[] };
const nodes=(plan:Plan):Plan[]=>[plan,...(plan.Plans??[]).flatMap(nodes)];

(disposable?describe:describe.skip)('ERP-006 FK lookup index (disposable rollback only)',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect()});
 afterAll(async()=>{await db.end()});
 it('adds only missing valid FK coverage, preserves constraints and reduces synthetic reverse lookup cost',async()=>{
  await db.query('BEGIN');
  try {
   const metadataSql=`select c.relacl::text acl,c.relrowsecurity,c.relforcerowsecurity,
    (select array_agg(pg_get_constraintdef(k.oid) order by k.conname) from pg_constraint k where k.conrelid=c.oid) constraints,
    (select count(*)::int from pg_policy p where p.polrelid=c.oid) policies
    from pg_class c where c.oid='public.inventory_unit_recipes'::regclass`;
   const indexSql=`select ic.relname from pg_index i
    join pg_class ic on ic.oid=i.indexrelid join pg_am am on am.oid=ic.relam
    join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
    where i.indrelid='public.inventory_unit_recipes'::regclass and a.attname='raw_material_id'
      and i.indisvalid and i.indisready and i.indislive and i.indpred is null and am.amname='btree'
    order by ic.relname`;
   const candidate=readFileSync(new URL('../../scripts/db/candidates/erp006_inventory_unit_recipe_raw_index_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8');
   const metadata=(await db.query(metadataSql)).rows;
   const oldIndexes=(await db.query(indexSql)).rows;
   if(process.env.ERP_TEST_SCHEMA==='erp-security-candidates')expect(oldIndexes.length).toBeGreaterThan(0);
   const beforeRows=(await db.query('select count(*)::int n from public.inventory_unit_recipes')).rows;
   await db.query(candidate);
   const newIndexes=(await db.query(indexSql)).rows;
   expect(newIndexes.length).toBe(oldIndexes.length||1);
   if(oldIndexes.length)expect(newIndexes).toEqual(oldIndexes);
   await db.query(candidate);
   expect((await db.query(indexSql)).rows).toEqual(newIndexes);
   expect((await db.query(metadataSql)).rows).toEqual(metadata);
   expect((await db.query('select count(*)::int n from public.inventory_unit_recipes')).rows).toEqual(beforeRows);

   // Representative scaled synthetic fixture, not a production benchmark.
   // Same key types and original leading unit_id / composite index order.
   await db.query(`create temp table erp006_recipe_lookup_fixture(
     id uuid primary key,unit_id uuid not null,raw_material_id uuid not null,
     unique(unit_id,raw_material_id));
     create index on erp006_recipe_lookup_fixture(unit_id);
     insert into erp006_recipe_lookup_fixture
     select md5('row-'||g)::uuid,md5('unit-'||g)::uuid,
       md5('raw-'||(g%5000))::uuid from generate_series(1,50000) g;
     analyze erp006_recipe_lookup_fixture;`);
   const query="select id from erp006_recipe_lookup_fixture where raw_material_id=md5('raw-42')::uuid";
   const explain=async()=> (await db.query('explain (analyze, buffers, format json) '+query)).rows[0]['QUERY PLAN'][0].Plan as Plan;
   const originalPlan=await explain();
   const matches=(await db.query(query+' order by id')).rows;
   expect(matches).toHaveLength(10);
   expect(originalPlan['Node Type']).toBe('Seq Scan');
   await db.query('create index erp006_fixture_raw_idx on erp006_recipe_lookup_fixture(raw_material_id)');
   await db.query('analyze erp006_recipe_lookup_fixture');
   const indexedPlan=await explain();
   expect(nodes(indexedPlan).some(p=>p['Index Name']==='erp006_fixture_raw_idx')).toBe(true);
   expect(indexedPlan['Total Cost']).toBeLessThan(originalPlan['Total Cost']);
   expect((await db.query(query+' order by id')).rows).toEqual(matches);
   console.log('ERP006 synthetic 50000-row reverse lookup cost: '+originalPlan['Total Cost']+' -> '+indexedPlan['Total Cost']);
  }finally{await db.query('ROLLBACK')}
 });
});
