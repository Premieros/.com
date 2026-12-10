// @vitest-environment node
import {describe,expect,it} from 'vitest';
import {assessOpenApi, inspectApi, assertApiConfig} from '../../scripts/db/check-production-parity.js';

const contract={rpcs:[{name:'example',params:['branch_id']}],tables:['example_table']};
const metadata={swagger:'2.0',paths:{
 '/rpc/example':{post:{parameters:[{in:'body',schema:{properties:{p_branch_id:{type:'string'}}}}]}},
 '/example_table':{get:{}}
}};
const config=assertApiConfig({VITE_SUPABASE_URL:'https://hvqlkapynjfjikqithvd.supabase.co',VITE_SUPABASE_ANON_KEY:'sb_publishable_fixture'});

describe('production parity metadata probes',()=>{
 it('never requests business rows or invokes business RPCs',async()=>{
  const seen:string[]=[];
  const result=await inspectApi(contract,config,async(url:string,opts:{method:string})=>{
   expect(opts.method).toBe('GET');
   seen.push(new URL(url).pathname);
   return {ok:true,json:async()=>url.endsWith('/rest/v1/')?metadata:true};
  });
  expect(seen).toEqual(['/rest/v1/','/rest/v1/rpc/_production_schema_contract_kitchen_v1']);
  expect(result.decision).toBe('METADATA_MATCH');
 });
 it('fails closed for HTTP 400/401/403/500 and missing relation metadata',async()=>{
  for(const status of [400,401,403,500]){
   await expect(inspectApi(contract,config,async()=>({ok:false,status}))).rejects.toThrow('METADATA_HTTP_FAILURE:ANON_OPENAPI:'+status);
  }
  const missing={swagger:'2.0',paths:{'/rpc/example':metadata.paths['/rpc/example']}};
  expect(assessOpenApi(contract,[missing]).missing_relations).toEqual(['example_table']);
  expect(assessOpenApi(contract,[missing]).decision).toBe('REVIEW_REQUIRED');
 });
});
