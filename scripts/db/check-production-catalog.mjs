#!/usr/bin/env node
// ERP-001: metadata-only preflight. Never invokes application RPCs or reads business rows.
// Not a replacement for verified PostgREST compatibility or a deployment authorization.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PROJECT = 'hvqlkapynjfjikqithvd';

export const CATALOG_SQL = Object.freeze({
  functions: `SELECT p.proname AS name,
    ARRAY(SELECT p.proargnames[i]
      FROM pg_catalog.generate_series(1, coalesce(cardinality(p.proallargtypes),p.pronargs)) i
      WHERE p.proargmodes IS NULL OR p.proargmodes[i] IN ('i','b','v')
      ORDER BY p.proargnames[i]) AS args,
    pg_catalog.has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute,
    pg_catalog.has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.prokind='f'`,
  relations: `SELECT c.relname AS name,
    pg_catalog.has_table_privilege('authenticated',c.oid,'SELECT') AS authenticated_select,
    pg_catalog.has_table_privilege('anon',c.oid,'SELECT') AS anon_select
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')`
});

export function assessCatalog(contract, functions, relations) {
  if (!Array.isArray(contract.rpcs) || !contract.rpcs.length || !Array.isArray(contract.tables) || !contract.tables.length) throw new Error('INVALID_CONTRACT');
  const missing = [], denied = [], ambiguous = [];
  const signatures = new Set();
  for (const rpc of contract.rpcs) {
    if (typeof rpc.name !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rpc.name) || !Array.isArray(rpc.params) || rpc.params.some(p => typeof p !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(p)) || new Set(rpc.params).size !== rpc.params.length) throw new Error('INVALID_CONTRACT');
    const args = rpc.params.map(p => 'p_' + p).sort();
    const signature = rpc.name + '(' + args.join(',') + ')';
    if (signatures.has(signature)) throw new Error('INVALID_CONTRACT');
    signatures.add(signature);
    const matches = functions.filter(f => f.name === rpc.name && JSON.stringify([...f.args].sort()) === JSON.stringify(args));
    if (!matches.length) missing.push(signature);
    else if (!matches.some(f => f.authenticated_execute === true || f.anon_execute === true)) denied.push(signature);
    else if (matches.filter(f => f.authenticated_execute === true || f.anon_execute === true).length > 1) ambiguous.push(signature);
  }
  if (contract.tables.some(t => typeof t !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(t)) || new Set(contract.tables).size !== contract.tables.length) throw new Error('INVALID_CONTRACT');
  const missingRelations = contract.tables.filter(t => !relations.some(r => r.name === t));
  const deniedRelations = contract.tables.filter(t => relations.some(r=>r.name===t) &&
    !relations.some(r=>r.name===t && (r.authenticated_select===true || r.anon_select===true)));
  return { decision: missing.length || denied.length || ambiguous.length || missingRelations.length || deniedRelations.length ? 'REVIEW_REQUIRED' : 'CATALOG_MATCH', rpc_count: contract.rpcs.length, relation_count: contract.tables.length, missing, denied, ambiguous, missing_relations: missingRelations, denied_relations: deniedRelations, unverified: ['PostgREST schema cache and exposed schemas','RPC argument types and runtime authorization','required per-operation table grants, column grants and RLS behavior','release workflow parity'] };
}

export function assertCatalogTarget(args, env) {
  if (env.SUPABASE_PROJECT_REF !== PROJECT ||
      args.filter(arg=>arg.startsWith('--confirm-project=')).length!==1 ||
      !args.includes('--confirm-project=' + PROJECT)) throw new Error('PROJECT_CONFIRMATION_REQUIRED');
  if (!env.SUPABASE_DB_URL) throw new Error('SUPABASE_DB_URL_REQUIRED');
  let uri,username;
  try { uri = new URL(env.SUPABASE_DB_URL); username=decodeURIComponent(uri.username); }
  catch { throw new Error('INVALID_DATABASE_URL'); }
  if (!['postgres:', 'postgresql:'].includes(uri.protocol) || uri.hash || !username || uri.pathname!=='/postgres')
    throw new Error('INVALID_DATABASE_URL');
  const direct = uri.hostname === 'db.' + PROJECT + '.supabase.co' && (!uri.port || uri.port==='5432');
  const pooled = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(uri.hostname) &&
    new RegExp('^[a-zA-Z0-9_-]+\\.'+PROJECT+'$').test(username) &&
    (!uri.port || ['5432','6543'].includes(uri.port));
  if (!direct && !pooled) throw new Error('WRONG_PROJECT_CONNECTION');
  // Disallow every query option except a single verified TLS mode.
  // pg-connection-string can otherwise override the URL host, credentials,
  // database or SSL configuration. Strip the accepted sslmode so the
  // explicit ssl:{rejectUnauthorized:true} client setting is authoritative.
  const modes=uri.searchParams.getAll('sslmode');
  if (modes.length>1 || (modes.length && !['verify-full','verify-ca'].includes(modes[0])))
    throw new Error('VERIFIED_TLS_REQUIRED');
  if ([...uri.searchParams.keys()].some(key=>key!=='sslmode'))
    throw new Error('UNSUPPORTED_DATABASE_OPTIONS');
  uri.search='';
  return uri.toString();
}

export async function inspectCatalog(client, contract) {
  await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout = '12000ms'");
    const {rows: functions} = await client.query(CATALOG_SQL.functions);
    const {rows: relations} = await client.query(CATALOG_SQL.relations);
    return assessCatalog(contract, functions, relations);
  } finally {
    await client.query('ROLLBACK');
  }
}

async function main() {
  const url = assertCatalogTarget(process.argv.slice(2), process.env);
  const contract = JSON.parse(readFileSync(new URL('../../supabase/api-contract.json', import.meta.url), 'utf8'));
  const {default: pg} = await import('pg');
  const client = new pg.Client({connectionString:url, ssl:{rejectUnauthorized:true}, connectionTimeoutMillis:8000});
  try {
    await client.connect();
    const result = await inspectCatalog(client, contract);
    console.log(JSON.stringify(result,null,2));
    process.exitCode = result.decision === 'CATALOG_MATCH' ? 0 : 2;
  } finally { await client.end(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    const safe = new Set(['PROJECT_CONFIRMATION_REQUIRED','SUPABASE_DB_URL_REQUIRED','INVALID_DATABASE_URL','WRONG_PROJECT_CONNECTION','VERIFIED_TLS_REQUIRED','UNSUPPORTED_DATABASE_OPTIONS','INVALID_CONTRACT']);
    console.error(safe.has(error.message) ? error.message : 'CATALOG_PREFLIGHT_FAILED');
    process.exitCode = 1;
  });
}
