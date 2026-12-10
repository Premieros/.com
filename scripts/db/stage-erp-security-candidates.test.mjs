import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertDisposable,stageCandidates,rehearseRollback,REHEARSAL_SNAPSHOT_SQL} from './stage-erp-security-candidates.mjs';

const env={CI:'true',GITHUB_ACTIONS:'true',ERP_SECURITY_CANDIDATES_CI_ONLY:'true',SUPABASE_DB_URL:'postgresql://postgres:postgres@localhost:5432/postgres'};
test('requires exact disposable CI fixture and explicit opt-in',()=>{
 assert.equal(assertDisposable(env),env.SUPABASE_DB_URL);
 for(const bad of [{CI:'false'},{GITHUB_ACTIONS:''},{ERP_SECURITY_CANDIDATES_CI_ONLY:''},{SUPABASE_DB_URL:'postgresql://user:secret@db.example/postgres'},{SUPABASE_DB_URL:env.SUPABASE_DB_URL+'?host=remote.example'}]){
  assert.throws(()=>assertDisposable({...env,...bad}),/DISPOSABLE_GITHUB_CI_ONLY/);
 }
});
test('applies all seven fixed candidates in one transaction',async()=>{
 const calls=[];
 await stageCandidates({query:async sql=>calls.push(sql)},name=>name);
 assert.deepEqual(calls,['BEGIN','erp002_inventory_branch_guard_NOT_FOR_PRODUCTION.sql','erp002_return_branch_guard_NOT_FOR_PRODUCTION.sql','erp003_client_least_privilege_NOT_FOR_PRODUCTION.sql','erp004_raw_warehouse_projection_NOT_FOR_PRODUCTION.sql','erp005_admin_bulk_delete_guard_NOT_FOR_PRODUCTION.sql','erp006_inventory_unit_recipe_raw_index_NOT_FOR_PRODUCTION.sql','erp006_rls_identity_initplan_NOT_FOR_PRODUCTION.sql','COMMIT']);
});
test('rolls back on any candidate error',async()=>{
 const calls=[];
 await assert.rejects(stageCandidates({query:async sql=>{
  calls.push(sql);
  if(sql.startsWith('erp002_return'))throw Error('fixture failure');
 }},name=>name),/fixture failure/);
 assert.equal(calls.at(-1),'ROLLBACK');
 assert.ok(!calls.includes('COMMIT'));
});

test('rolls back if the inventory candidate fails',async()=>{
 const calls=[];
 await assert.rejects(stageCandidates({query:async sql=>{
  calls.push(sql);
  if(sql.startsWith('erp004_'))throw Error('inventory fixture failure');
 }},name=>name),/inventory fixture failure/);
 assert.equal(calls.at(-1),'ROLLBACK');
 assert.ok(calls.includes('erp003_client_least_privilege_NOT_FOR_PRODUCTION.sql'));
 assert.ok(!calls.includes('COMMIT'));
});

test('rolls back the entire staged set if the financial candidate fails',async()=>{
 const calls=[];
 await assert.rejects(stageCandidates({query:async sql=>{
  calls.push(sql);
  if(sql.startsWith('erp005_'))throw Error('finance fixture failure');
 }},name=>name),/finance fixture failure/);
 assert.equal(calls.at(-1),'ROLLBACK');
 assert.ok(calls.includes('erp004_raw_warehouse_projection_NOT_FOR_PRODUCTION.sql'));
 assert.ok(!calls.includes('COMMIT'));
});

test('rolls back every earlier candidate if the final RLS optimization fails',async()=>{
 const calls=[];
 await assert.rejects(stageCandidates({query:async sql=>{
  calls.push(sql);
  if(sql.startsWith('erp006_rls_'))throw Error('policy fixture failure');
 }},name=>name),/policy fixture failure/);
 assert.equal(calls.at(-1),'ROLLBACK');
 assert.ok(calls.includes('erp006_inventory_unit_recipe_raw_index_NOT_FOR_PRODUCTION.sql'));
 assert.ok(calls.includes('erp005_admin_bulk_delete_guard_NOT_FOR_PRODUCTION.sql'));
 assert.ok(!calls.includes('COMMIT'));
});

test('rehearsal proves metadata change and rollback, never commits',async()=>{
 const calls=[];let phase=0;
 const snap=v=>({rows:[{snapshot:{functions:[v],relations:[],policies:[],indexes:[]}}]});
 const result=await rehearseRollback({query:async sql=>{
  calls.push(sql);
  if(sql===REHEARSAL_SNAPSHOT_SQL)return snap(phase);
  if(sql==='BEGIN')phase=1;
  if(sql==='ROLLBACK')phase=0;
  return {rows:[]};
 }},name=>name);
 assert.deepEqual(result,{candidate_count:7,metadata_restored:true,post_commit_restore_verified:false});
 assert.equal(calls.filter(s=>s.endsWith('.sql')).length,7);
 assert.ok(!calls.includes('COMMIT'));
});
test('rehearsal rejects unchanged or incompletely restored metadata',async()=>{
 for(const mode of ['unchanged','drift']){
  let phase=0;const calls=[];
  await assert.rejects(rehearseRollback({query:async sql=>{
   calls.push(sql);
   if(sql===REHEARSAL_SNAPSHOT_SQL)return {rows:[{snapshot:{functions:[phase],relations:[],policies:[],indexes:[]}}]};
   if(sql==='BEGIN')phase=mode==='unchanged'?0:1;
   if(sql==='ROLLBACK')phase=mode==='drift'?2:0;
   return {rows:[]};
  }},name=>name),/ERP_REHEARSAL_(NO_METADATA_CHANGE|ROLLBACK_DRIFT)/);
  assert.ok(calls.includes('ROLLBACK'));assert.ok(!calls.includes('COMMIT'));
 }
});
