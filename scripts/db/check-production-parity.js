#!/usr/bin/env node
// ERP-001: inspect API metadata without invoking business RPCs.
// This verifies the generated contract, not runtime authorization or all callers.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = 'https://hvqlkapynjfjikqithvd.supabase.co';
const SENTINEL = '_production_schema_contract_kitchen_v1';

function resolveRef(doc, value) {
  const seen = new Set();
  while (value && typeof value.$ref === 'string') {
    const ref = value.$ref;
    if (!ref.startsWith('#/') || seen.has(ref)) return null;
    seen.add(ref);
    value = ref.slice(2).split('/').reduce((node, key) =>
      node?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], doc);
  }
  return value;
}

function namedArgs(doc, operation) {
  const params = (operation.parameters || []).map(p => resolveRef(doc, p));
  const body = params.find(p => p?.in === 'body');
  const requestBody = resolveRef(doc, operation.requestBody);
  const schema = resolveRef(doc, body?.schema || requestBody?.content?.['application/json']?.schema);
  if (schema?.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)) {
    return Object.keys(schema.properties).sort();
  }
  if (!body && !requestBody && !params.length) return [];
  return null;
}

export function assessOpenApi(contract, documents) {
  if (!Array.isArray(contract.rpcs) || !contract.rpcs.length || !Array.isArray(contract.tables) || !contract.tables.length) throw new Error('INVALID_CONTRACT');
  if (!Array.isArray(documents) || !documents.length || documents.some(d => !d || !(d.swagger || d.openapi) || !d.paths || typeof d.paths !== 'object' || Array.isArray(d.paths))) throw new Error('INVALID_OPENAPI');
  const missing_rpcs = [], unverified_signatures = [], missing_relations = [];
  for (const {name, params} of contract.rpcs) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) || !Array.isArray(params) || params.some(p => typeof p !== 'string' || !/^\w+$/.test(p))) throw new Error('INVALID_CONTRACT');
    const expected = params.map(p => 'p_' + p).sort();
    const routes = documents.map(doc => ({doc, post:doc.paths['/rpc/' + name]?.post})).filter(x => x.post);
    if (!routes.length) missing_rpcs.push(name);
    else if (!routes.some(({doc,post}) => JSON.stringify(namedArgs(doc, post)) === JSON.stringify(expected))) unverified_signatures.push(name);
  }
  for (const name of contract.tables) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) throw new Error('INVALID_CONTRACT');
    if (!documents.some(doc => doc.paths['/' + name]?.get)) missing_relations.push(name);
  }
  return {rpc_count:contract.rpcs.length, relation_count:contract.tables.length,
    missing_rpcs, unverified_signatures, missing_relations,
    decision:missing_rpcs.length || unverified_signatures.length || missing_relations.length ? 'REVIEW_REQUIRED' : 'METADATA_MATCH'};
}

export function assertApiConfig(env) {
  if ((env.VITE_SUPABASE_URL || '').replace(/\/$/, '') !== BASE) throw new Error('WRONG_PROJECT');
  const role = token => {
    try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).role; }
    catch { return null; }
  };
  const key = env.VITE_SUPABASE_ANON_KEY?.trim();
  if (!key || (!key.startsWith('sb_publishable_') && role(key) !== 'anon')) throw new Error('PUBLISHABLE_KEY_REQUIRED');
  const token = env.PARITY_AUTH_ACCESS_TOKEN?.trim();
  if (token && role(token) !== 'authenticated') throw new Error('AUTHENTICATED_TOKEN_REQUIRED');
  return {key, token};
}

// Independent diagnostics: fixed read-only paths, status and a boolean only.
// Do not use this result as a replacement for the parity gate.
export async function diagnoseApi(config, request = fetch) {
  const headers = {apikey:config.key, Accept:'application/openapi+json'};
  if (!config.key.startsWith('sb_publishable_')) headers.Authorization = 'Bearer ' + config.key;
  const targets = [
    ['ANON_OPENAPI', '/rest/v1/', headers],
    ['KITCHEN_SENTINEL', '/rest/v1/rpc/' + SENTINEL, {...headers,Accept:'application/json'}]
  ];
  if (config.token) targets.push(['AUTH_OPENAPI','/rest/v1/',{...headers,Authorization:'Bearer ' + config.token}]);
  return Promise.all(targets.map(async ([stage,path,requestHeaders]) => {
    try {
      const res = await request(BASE + path, {method:'GET',headers:requestHeaders,redirect:'error',signal:AbortSignal.timeout(15000)});
      if (stage === 'KITCHEN_SENTINEL' && res.ok) {
        const value = await res.json().catch(() => null);
        return {stage,status:res.status,contract_true:value === true};
      }
      return {stage,status:res.status};
    } catch {
      return {stage,status:'UNVERIFIED'};
    }
  }));
}

export async function inspectApi(contract, config, request = fetch) {
  const headers = {apikey:config.key, Accept:'application/openapi+json'};
  if (!config.key.startsWith('sb_publishable_')) headers.Authorization = 'Bearer ' + config.key;
  async function getJson(path, requestHeaders, stage) {
    const res = await request(BASE + path, {method:'GET',headers:requestHeaders,redirect:'error',signal:AbortSignal.timeout(15000)});
    if (!res.ok) throw new Error('METADATA_HTTP_FAILURE:' + stage + ':' + res.status);
    return res.json();
  }
  const documents = [];
  let anonymous_metadata = true;
  try {
    documents.push(await getJson('/rest/v1/', headers, 'ANON_OPENAPI'));
  } catch (error) {
    // With an explicitly configured authenticated session, an anon metadata
    // denial is not a reason to skip inspecting the authenticated document.
    // Never swallow transport failures, 400 or 5xx.
    if (!config.token || !/^METADATA_HTTP_FAILURE:ANON_OPENAPI:(401|403)$/.test(error.message)) throw error;
    anonymous_metadata = false;
  }
  if (config.token) documents.push(await getJson('/rest/v1/', {...headers,Authorization:'Bearer ' + config.token}, 'AUTH_OPENAPI'));
  const result = assessOpenApi(contract, documents);
  // This existing STABLE sentinel was inspected in SQL; it checks only catalog metadata.
  // GET is read-only in PostgREST; never POST to the sentinel or business RPCs.
  const sentinel = await getJson('/rest/v1/rpc/' + SENTINEL, {...headers,Accept:'application/json'}, 'KITCHEN_SENTINEL');
  return {...result, kitchen_schema:sentinel === true, anonymous_metadata, authenticated_metadata:!!config.token,
    decision:result.decision === 'METADATA_MATCH' && sentinel === true ? 'METADATA_MATCH' : 'REVIEW_REQUIRED',
    unverified:[...(!anonymous_metadata ? ['anonymous OpenAPI visibility'] : []),'per-user authorization and RLS','business RPC runtime behavior','complete frontend call extraction']};
}

async function main() {
  const config = assertApiConfig(process.env);
  if (process.argv.includes('--diagnose')) {
    console.log(JSON.stringify({diagnostics:await diagnoseApi(config),decision:'DIAGNOSTIC_ONLY'},null,2));
    return;
  }
  const contract = JSON.parse(readFileSync(new URL('../../supabase/api-contract.json', import.meta.url),'utf8'));
  const result = await inspectApi(contract, config);
  console.log(JSON.stringify(result,null,2));
  process.exitCode = result.decision === 'METADATA_MATCH' ? 0 : 2;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    const safe = new Set(['WRONG_PROJECT','PUBLISHABLE_KEY_REQUIRED','AUTHENTICATED_TOKEN_REQUIRED','INVALID_CONTRACT','INVALID_OPENAPI','METADATA_HTTP_FAILURE']);
    const diagnostic = /^METADATA_HTTP_FAILURE:(ANON_OPENAPI|AUTH_OPENAPI|KITCHEN_SENTINEL):[1-5][0-9]{2}$/.test(error.message);
    console.error(safe.has(error.message) || diagnostic ? error.message : 'PRODUCTION_METADATA_CHECK_FAILED');
    process.exitCode = 1;
  });
}
