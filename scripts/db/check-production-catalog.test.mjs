import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assessCatalog, assertCatalogTarget, inspectCatalog, CATALOG_SQL} from './check-production-catalog.mjs';

const ref='hvqlkapynjfjikqithvd';
const contract={rpcs:[{name:'example',params:['b','a']}],tables:['example_table']};
const fn={name:'example',args:['p_a','p_b'],authenticated_execute:true,anon_execute:false};
const relations=[{name:'example_table',authenticated_select:true,anon_select:false}];

test('exact named argument sets are order independent; match does not certify API',()=>{
 const r=assessCatalog(contract,[fn],relations);
 assert.equal(r.decision,'CATALOG_MATCH');
 assert.ok(r.unverified.some(x=>x.includes('PostgREST')));
});
test('missing, denied and ambiguous signatures fail closed',()=>{
 assert.equal(assessCatalog(contract,[{...fn,args:['p_a']}],relations).missing.length,1);
 assert.equal(assessCatalog(contract,[{...fn,authenticated_execute:false}],relations).denied.length,1);
 assert.equal(assessCatalog(contract,[fn,fn],relations).ambiguous.length,1);
 assert.equal(assessCatalog(contract,[fn],[]).missing_relations.length,1);
 assert.equal(assessCatalog(contract,[fn],[]).decision,'REVIEW_REQUIRED');
});
test('empty or malformed contract rejected',()=>{
 assert.throws(()=>assessCatalog({rpcs:[],tables:[]},[],[]),/INVALID_CONTRACT/);
 assert.throws(()=>assessCatalog({...contract,rpcs:[{name:'example',params:['a','a']}]},[],[]),/INVALID_CONTRACT/);
});
test('explicit canonical target and verified TLS required',()=>{
 const env={SUPABASE_PROJECT_REF:ref,SUPABASE_DB_URL:'postgresql://postgres:placeholder@db.'+ref+'.supabase.co/postgres'};
 const args=['--confirm-project='+ref];
 assert.equal(assertCatalogTarget(args,env),env.SUPABASE_DB_URL);
 assert.throws(()=>assertCatalogTarget([],env),/PROJECT_CONFIRMATION_REQUIRED/);
 assert.throws(()=>assertCatalogTarget(args,{...env,SUPABASE_DB_URL:'postgresql://postgres@other.example/postgres?ref='+ref}),/WRONG_PROJECT_CONNECTION/);
 assert.throws(()=>assertCatalogTarget(args,{...env,SUPABASE_DB_URL:env.SUPABASE_DB_URL+'?sslmode=disable'}),/VERIFIED_TLS_REQUIRED/);
 assert.throws(()=>assertCatalogTarget(args,{...env,SUPABASE_DB_URL:env.SUPABASE_DB_URL+'?host=other.example'}),/UNSUPPORTED_DATABASE_OPTIONS/);
});
test('only catalog SELECTs inside read-only transaction; rollback on success or failure',async()=>{
 for(const fail of [false,true]){
   const seen=[];
   const client={async query(sql){seen.push(sql);if(sql===CATALOG_SQL.functions){if(fail)throw Error('fixture failure');return {rows:[fn]};}if(sql===CATALOG_SQL.relations)return {rows:relations};return {rows:[]};}};
   if(fail)await assert.rejects(inspectCatalog(client,contract),/fixture failure/);
   else assert.equal((await inspectCatalog(client,contract)).decision,'CATALOG_MATCH');
   assert.equal(seen[0],'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
   assert.equal(seen.at(-1),'ROLLBACK');
   assert.ok(seen.filter(s=>s.startsWith('SELECT')).every(s=>s.includes('pg_catalog.')));
 }
});

test('existing relations without proven client SELECT grants fail closed',()=>{
 for(const relation of [{name:'example_table'},{name:'example_table',authenticated_select:false,anon_select:false}]){
  const r=assessCatalog(contract,[fn],[relation]);
  assert.deepEqual(r.denied_relations,['example_table']);
  assert.equal(r.decision,'REVIEW_REQUIRED');
 }
});

test('strict target guard rejects deceptive hosts, usernames, DB paths, ports and query overrides',()=>{
 const args=['--confirm-project='+ref];
 const direct='postgresql://postgres:placeholder@db.'+ref+'.supabase.co/postgres';
 const pool='postgresql://postgres.'+ref+':placeholder@aws-0-eu-central-1.pooler.supabase.com:6543/postgres';
 const guard=url=>assertCatalogTarget(args,{SUPABASE_PROJECT_REF:ref,SUPABASE_DB_URL:url});
 assert.equal(guard(direct),direct);
 assert.equal(guard(pool+'?sslmode=verify-full'),pool);
 assert.equal(guard(direct+'?sslmode=verify-ca'),direct);
 for(const url of [
  'postgresql://postgres.'+ref+'@unrelated.example/postgres',
  'postgresql://postgres@db.'+ref+'.supabase.co.attacker.example/postgres',
  'postgresql://postgres.'+ref+'@aws-0.pooler.supabase.com.attacker.example/postgres',
  'postgresql://postgres.fake.'+ref+'@aws-0.pooler.supabase.com/postgres',
  direct.replace(/\/postgres$/,'/other'),direct+'#fragment',
  direct.replace('.supabase.co/','.supabase.co:6543/'),
  direct+'?sslmode=verify-full&sslmode=disable',direct+'?sslmode=require',
  direct+'?application_name=unexpected',direct+'?hostaddr=127.0.0.1',
  direct+'?sslmode=verify-full&ssl=false'
 ])assert.throws(()=>guard(url));
 assert.throws(()=>assertCatalogTarget([...args,'--confirm-project=another'],{SUPABASE_PROJECT_REF:ref,SUPABASE_DB_URL:direct}),/PROJECT_CONFIRMATION_REQUIRED/);
 // Construct a format-valid foreign ref at runtime; it is not a configured project.
 const foreignRef='a'.repeat(20);
 assert.throws(()=>assertCatalogTarget(['--confirm-project='+foreignRef],{SUPABASE_PROJECT_REF:foreignRef,SUPABASE_DB_URL:direct}),/PROJECT_CONFIRMATION_REQUIRED/);
});
