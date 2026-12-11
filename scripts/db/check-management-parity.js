#!/usr/bin/env node
// ERP-001: isolated production schema probe. Does not deploy or invoke business RPCs.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assessOpenApi, assertApiConfig } from './check-production-parity.js';

const dataRoot = 'https://hvqlkapynjfjikqithvd.supabase.co';
const managementUrl = 'https://api.supabase.com/v1/projects/hvqlkapynjfjikqithvd/database/openapi?schema=public';
const kitchenUrl = dataRoot + '/rest/v1/rpc/_production_schema_contract_kitchen_v1';

function managementCredential(env) {
  const value = env.PARITY_MANAGEMENT_READ_TOKEN?.trim();
  if (!value || /[\s\x00-\x1f\x7f]/.test(value) || /^sb_(publishable|secret)_/.test(value) ||
      /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) throw new Error('MANAGEMENT_READ_TOKEN_REQUIRED');
  return value;
}

async function readJson(request, url, headers, stage) {
  const response = await request(url, { method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(stage + '_HTTP_' + response.status);
  try { return await response.json(); }
  catch { throw new Error(stage + '_INVALID_JSON'); }
}

export async function inspectManagementParity(contract, env, request = fetch) {
  const { key } = assertApiConfig(env);
  const token = managementCredential(env);
  const spec = await readJson(request, managementUrl, { Authorization: 'Bearer ' + token, Accept: 'application/json' }, 'MANAGEMENT_OPENAPI');
  const result = assessOpenApi(contract, [spec]);
  const headers = { apikey: key, Accept: 'application/json' };
  if (!key.startsWith('sb_publishable_')) headers.Authorization = 'Bearer ' + key;
  const kitchen = await readJson(request, kitchenUrl, headers, 'KITCHEN_SENTINEL');
  return {
    rpc_count: result.rpc_count,
    relation_count: result.relation_count,
    missing_rpc_count: result.missing_rpcs.length,
    unverified_signature_count: result.unverified_signatures.length,
    missing_relation_count: result.missing_relations.length,
    kitchen_schema: kitchen === true,
    decision: result.decision === 'METADATA_MATCH' && kitchen === true ? 'METADATA_MATCH' : 'REVIEW_REQUIRED',
    unverified: ['browser role visibility', 'per-user authorization and RLS', 'business RPC execution'],
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  Promise.resolve().then(async () => {
    const contract = JSON.parse(readFileSync(new URL('../../supabase/api-contract.json', import.meta.url), 'utf8'));
    const result = await inspectManagementParity(contract, process.env);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.decision === 'METADATA_MATCH' ? 0 : 2;
  }).catch(error => {
    const allow = /^(?:WRONG_PROJECT|PUBLISHABLE_KEY_REQUIRED|MANAGEMENT_READ_TOKEN_REQUIRED|INVALID_(?:OPENAPI|CONTRACT)|(?:MANAGEMENT_OPENAPI|KITCHEN_SENTINEL)_(?:HTTP_[1-5][0-9]{2}|INVALID_JSON))$/;
    console.error(allow.test(error.message) ? error.message : 'MANAGEMENT_PARITY_CHECK_FAILED');
    process.exitCode = 1;
  });
}
