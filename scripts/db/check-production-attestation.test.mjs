import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {collectAlternativeEvidence,inspectSentinel} from './check-production-attestation.mjs';
import {CATALOG_SQL} from './check-production-catalog.mjs';
const contract=JSON.stringify({rpcs:[{name:'example',params:['branch_id']}],tables:['example_table']});
const config={key:'sb_publishable_fixture'};
const client=(allow=true)=>({async query(sql){
 if(sql===CATALOG_SQL.functions)return {rows:[{name:'example',args:['p_branch_id'],authenticated_execute:true,anon_execute:false}]};
 if(sql===CATALOG_SQL.relations)return {rows:[{name:'example_table',authenticated_select:allow,anon_select:false}]};
 return {rows:[]};
}});
test('combines actual catalog assessment with a single fixed GET sentinel, never claims OpenAPI or deployment approval',async()=>{
 const requests=[];
 const r=await collectAlternativeEvidence(client(),contract,config,async(url,opts)=>{
  requests.push([url,opts.method,opts.redirect]);return {ok:true,status:200,json:async()=>true};
 });
 assert.equal(r.decision,'ALTERNATIVE_EVIDENCE_READY_FOR_REVIEW');
 assert.equal(r.openapi_verified,false);assert.equal(r.deployment_authorized,false);
 assert.equal(r.contract_sha256,createHash('sha256').update(contract).digest('hex'));
 assert.deepEqual(requests,[['https://hvqlkapynjfjikqithvd.supabase.co/rest/v1/rpc/_production_schema_contract_kitchen_v1','GET','error']]);
});
test('any grant failure, HTTP rejection or non-boolean sentinel is insufficient',async()=>{
 for(const [allow,status,value] of [[false,200,true],[true,401,true],[true,200,false],[true,200,'true']]){
  const r=await collectAlternativeEvidence(client(allow),contract,config,async()=>({ok:status===200,status,json:async()=>value}));
  assert.equal(r.decision,'REVIEW_REQUIRED');assert.equal(r.deployment_authorized,false);
 }
});
test('transport errors do not reveal raw failure or credentials',async()=>{
 const r=await inspectSentinel(config,async()=>{throw Error('sensitive fixture')});
 assert.deepEqual(r,{status:'UNVERIFIED',contract_true:false});
});
