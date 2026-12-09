import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assessOpenApi, assertApiConfig, inspectApi, diagnoseApi} from './check-production-parity.js';

const contract={rpcs:[{name:'example',params:['branch_id','quantity']}],tables:['example_table']};
const good={swagger:'2.0',paths:{'/rpc/example':{post:{parameters:[{in:'body',schema:{$ref:'#/definitions/Args'}}]}},'/example_table':{get:{}}},definitions:{Args:{properties:{p_quantity:{type:'number'},p_branch_id:{type:'string'}}}}};
const env={VITE_SUPABASE_URL:'https://hvqlkapynjfjikqithvd.supabase.co',VITE_SUPABASE_ANON_KEY:'sb_publishable_fixture'};

test('valid metadata verifies exact named body properties and relation route',()=>{
 assert.equal(assessOpenApi(contract,[good]).decision,'METADATA_MATCH');
 const bad=structuredClone(good); delete bad.definitions.Args.properties.p_quantity;
 assert.deepEqual(assessOpenApi(contract,[bad]).unverified_signatures,['example']);
 assert.equal(assessOpenApi(contract,[bad]).decision,'REVIEW_REQUIRED');
});
test('absent routes or invalid OpenAPI fail closed',()=>{
 assert.deepEqual(assessOpenApi(contract,[{swagger:'2.0',paths:{}}]).missing_rpcs,['example']);
 assert.throws(()=>assessOpenApi(contract,[{}]),/INVALID_OPENAPI/);
});
test('pinned project and public or authenticated credentials only',()=>{
 assert.equal(assertApiConfig(env).key,env.VITE_SUPABASE_ANON_KEY);
 assert.throws(()=>assertApiConfig({...env,VITE_SUPABASE_URL:'https://other.example'}),/WRONG_PROJECT/);
 assert.throws(()=>assertApiConfig({...env,VITE_SUPABASE_ANON_KEY:'sb_secret_fixture'}),/PUBLISHABLE_KEY_REQUIRED/);
 assert.throws(()=>assertApiConfig({...env,PARITY_AUTH_ACCESS_TOKEN:'not-a-token'}),/AUTHENTICATED_TOKEN_REQUIRED/);
});
test('only GET metadata and known sentinel; never business RPC',async()=>{
 const seen=[];
 const result=await inspectApi(contract,assertApiConfig(env),async(url,opts)=>{
  seen.push([url,opts.method,opts.redirect]);
  return {ok:true,json:async()=>url.endsWith('/rest/v1/')?good:true};
 });
 assert.equal(result.decision,'METADATA_MATCH');
 assert.deepEqual(seen.map(x=>new URL(x[0]).pathname),['/rest/v1/','/rest/v1/rpc/_production_schema_contract_kitchen_v1']);
 assert.ok(seen.every(x=>x[1]==='GET'&&x[2]==='error'));
});
test('HTTP errors and false sentinel fail closed',async()=>{
 await assert.rejects(inspectApi(contract,assertApiConfig(env),async()=>({ok:false,status:500})),/METADATA_HTTP_FAILURE:ANON_OPENAPI:500/);
 const result=await inspectApi(contract,assertApiConfig(env),async(url)=>({ok:true,json:async()=>url.endsWith('/rest/v1/')?good:false}));
 assert.equal(result.decision,'REVIEW_REQUIRED');
});

test('diagnostics distinguish an OpenAPI denial from a working sentinel without passing parity',async()=>{
 const seen=[];
 const result=await diagnoseApi(assertApiConfig(env),async(url,opts)=>{
   seen.push([new URL(url).pathname,opts.method,opts.redirect]);
   return url.endsWith('/rest/v1/')?{ok:false,status:401}:{ok:true,status:200,json:async()=>true};
 });
 assert.deepEqual(result,[{stage:'ANON_OPENAPI',status:401},{stage:'KITCHEN_SENTINEL',status:200,contract_true:true}]);
 assert.deepEqual(seen,[['/rest/v1/','GET','error'],['/rest/v1/rpc/_production_schema_contract_kitchen_v1','GET','error']]);
});
test('diagnostic transport failures reveal no request or credential data',async()=>{
 const result=await diagnoseApi(assertApiConfig(env),async()=>{throw Error('sensitive fixture');});
 assert.deepEqual(result,[{stage:'ANON_OPENAPI',status:'UNVERIFIED'},{stage:'KITCHEN_SENTINEL',status:'UNVERIFIED'}]);
});

test('explicit authenticated metadata can be inspected after anonymous 401 without treating anonymous as verified',async()=>{
 const token='fixture.'+Buffer.from(JSON.stringify({role:'authenticated'})).toString('base64url')+'.fixture';
 const config=assertApiConfig({...env,PARITY_AUTH_ACCESS_TOKEN:token});
 const seen=[];
 const result=await inspectApi(contract,config,async(url,opts)=>{
  seen.push([new URL(url).pathname,opts.method,!!opts.headers.Authorization]);
  if(url.endsWith('/rest/v1/')&&!opts.headers.Authorization)return {ok:false,status:401};
  return {ok:true,json:async()=>url.endsWith('/rest/v1/')?good:true};
 });
 assert.equal(result.decision,'METADATA_MATCH');
 assert.equal(result.anonymous_metadata,false);
 assert.equal(result.authenticated_metadata,true);
 assert.ok(result.unverified.includes('anonymous OpenAPI visibility'));
 assert.deepEqual(seen,[['/rest/v1/','GET',false],['/rest/v1/','GET',true],['/rest/v1/rpc/_production_schema_contract_kitchen_v1','GET',false]]);
});
test('authenticated inspection never hides server failure or authenticated denial',async()=>{
 const token='fixture.'+Buffer.from(JSON.stringify({role:'authenticated'})).toString('base64url')+'.fixture';
 const config=assertApiConfig({...env,PARITY_AUTH_ACCESS_TOKEN:token});
 await assert.rejects(inspectApi(contract,config,async()=>({ok:false,status:500})),/ANON_OPENAPI:500/);
 await assert.rejects(inspectApi(contract,config,async()=>({ok:false,status:401})),/AUTH_OPENAPI:401/);
});
