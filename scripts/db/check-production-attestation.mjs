#!/usr/bin/env node
// ERP-001 alternative evidence candidate. No deployment gate override.
// Run from a trusted operator machine, not a public runner. A secure read-only
// database connection is required; do not create new production credentials for CI.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { assertCatalogTarget,inspectCatalog } from './check-production-catalog.mjs';
import { assertApiConfig } from './check-production-parity.js';

const PROJECT='hvqlkapynjfjikqithvd';
const URL='https://'+PROJECT+'.supabase.co/rest/v1/rpc/_production_schema_contract_kitchen_v1';

export async function inspectSentinel(config,request=fetch){
 const headers={apikey:config.key,Accept:'application/json'};
 if(!config.key.startsWith('sb_publishable_'))headers.Authorization='Bearer '+config.key;
 try{
  const res=await request(URL,{method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(15000)});
  return {status:res.status,contract_true:res.status===200 && res.ok && (await res.json().catch(()=>null))===true};
 }catch{return {status:'UNVERIFIED',contract_true:false};}
}

export async function collectAlternativeEvidence(client,contractBytes,config,request=fetch){
 const contract=JSON.parse(contractBytes);
 const catalog=await inspectCatalog(client,contract);
 const sentinel=await inspectSentinel(config,request);
 const match=catalog.decision==='CATALOG_MATCH' && sentinel.status===200 && sentinel.contract_true===true;
 return {
  project_ref:PROJECT,checked_at:new Date().toISOString(),
  contract_sha256:createHash('sha256').update(contractBytes).digest('hex'),
  decision:match?'ALTERNATIVE_EVIDENCE_READY_FOR_REVIEW':'REVIEW_REQUIRED',
  catalog,sentinel,openapi_verified:false,deployment_authorized:false,
  unverified:[
   'Full PostgREST schema cache and exposed routes',
   'Exact input types and runtime authorization of business RPCs',
   'Per-operation and column privileges and RLS',
   'Complete frontend contract extraction',
   'Release commit binding, independent evidence approval and production rollout'
  ]
 };
}

async function main(){
 const url=assertCatalogTarget(process.argv.slice(2),process.env);
 const config=assertApiConfig(process.env);
 const contractBytes=readFileSync(new URL('../../supabase/api-contract.json',import.meta.url),'utf8');
 const {default:pg}=await import('pg');
 const client=new pg.Client({connectionString:url,ssl:{rejectUnauthorized:true},connectionTimeoutMillis:8000});
 try{
  await client.connect();
  const result=await collectAlternativeEvidence(client,contractBytes,config);
  console.log(JSON.stringify(result,null,2));
  process.exitCode=result.decision==='ALTERNATIVE_EVIDENCE_READY_FOR_REVIEW'?0:2;
 }finally{await client.end()}
}

if(process.argv[1] && fileURLToPath(import.meta.url)===process.argv[1]){
 main().catch(()=>{console.error('ALTERNATIVE_EVIDENCE_FAILED');process.exitCode=1;});
}
