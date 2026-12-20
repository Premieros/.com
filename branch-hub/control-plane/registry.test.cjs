'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {postgresRegistry}=require('./registry.cjs');

function fakePool({role={rolsuper:false,rolbypassrls:false,issuer:true,owner:false},commitError=false,bigint='1797768000000'}={}){
 const calls=[],released=[];
 return {calls,released,pool:{connect:async()=>({
  query:async(sql,args)=>{
   calls.push({sql,args});
   if(sql.includes('FROM pg_roles'))return {rows:[role]};
   if(sql.includes('FOR UPDATE'))return {rows:[{clock_ms:bigint,key_fingerprint:'fingerprint'}]};
   if(sql==='COMMIT'&&commitError)throw Error('COMMIT_CONNECTION_LOST');
   return {rows:[],rowCount:1};
  },release:error=>released.push(error)
 })}};
}
test('PG adapter uses one connection and parameter binding, checked bigint, commits before returning',async()=>{
 const f=fakePool(),db=postgresRegistry(f.pool);
 const value=await db.transaction(async tx=>{
  const state=await tx.lockState();assert.equal(state.clock_ms,1797768000000);
  await tx.run('UPDATE issuer_state SET clock_ms=? WHERE singleton=?',state.clock_ms,1);
  return 'envelope';
 });
 assert.equal(value,'envelope');
 assert.deepEqual(f.calls.find(x=>x.sql.startsWith('UPDATE')),{
  sql:'UPDATE issuer_state SET clock_ms=$1 WHERE singleton=$2',args:[1797768000000,1]});
 assert.equal(f.calls.at(-1).sql,'COMMIT');assert.equal(f.released.length,1);
});
test('PG adapter rejects elevated role, missing role, or unsafe numeric state before returning',async()=>{
 for(const role of [{rolsuper:true,issuer:true},{rolbypassrls:true,issuer:true},{issuer:false},{issuer:true,owner:true},null]){
  const f=fakePool({role});await assert.rejects(postgresRegistry(f.pool).transaction(()=>assert.fail('must not execute transaction')),/POSTGRES_REGISTRY_ROLE_REQUIRED/);
  assert.equal(f.calls.at(-1).sql,'ROLLBACK');
 }
 const f=fakePool({bigint:'9007199254740992'});
 await assert.rejects(postgresRegistry(f.pool).transaction(tx=>tx.lockState()),/REGISTRY_INTEGER_OUT_OF_RANGE/);
});
test('PG commit outcome unknown returns no signed value and does not retry transaction',async()=>{
 const f=fakePool({commitError:true});let issued=0;
 await assert.rejects(postgresRegistry(f.pool).transaction(()=>{issued++;return 'must not escape';}),/COMMIT_CONNECTION_LOST/);
 assert.equal(issued,1);assert.equal(f.calls.at(-1).sql,'ROLLBACK');assert.equal(f.released.length,1);
});
