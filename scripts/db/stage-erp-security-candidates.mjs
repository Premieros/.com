// CI-only combined ERP security, stock, finance and performance rehearsal. No production execution path.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const LOCAL_FIXTURE = 'postgresql://postgres:postgres@localhost:5432/postgres';
const candidates = Object.freeze([
  'erp002_inventory_branch_guard_NOT_FOR_PRODUCTION.sql',
  'erp002_return_branch_guard_NOT_FOR_PRODUCTION.sql',
  'erp003_client_least_privilege_NOT_FOR_PRODUCTION.sql',
  'erp004_raw_warehouse_projection_NOT_FOR_PRODUCTION.sql',
  'erp005_admin_bulk_delete_guard_NOT_FOR_PRODUCTION.sql',
  'erp006_inventory_unit_recipe_raw_index_NOT_FOR_PRODUCTION.sql',
  'erp006_rls_identity_initplan_NOT_FOR_PRODUCTION.sql'
]);

export function assertDisposable(env) {
  if (env.CI !== 'true' || env.GITHUB_ACTIONS !== 'true' ||
      env.ERP_SECURITY_CANDIDATES_CI_ONLY !== 'true' ||
      env.SUPABASE_DB_URL !== LOCAL_FIXTURE) {
    throw new Error('ERP_SECURITY_CANDIDATES_DISPOSABLE_GITHUB_CI_ONLY');
  }
  return LOCAL_FIXTURE;
}

const readCandidate = name => readFileSync(new URL('./candidates/' + name, import.meta.url),'utf8');

// Metadata only. Compare definitions, grants, owners, policies, index
// definitions/validity and relation RLS flags. Never log the snapshot.
export const REHEARSAL_SNAPSHOT_SQL = `SELECT jsonb_build_object(
 'functions', (SELECT coalesce(jsonb_agg(jsonb_build_object(
   'oid',p.oid,'schema',n.nspname,'name',p.proname,'definition',pg_get_functiondef(p.oid),
   'owner',p.proowner,'acl',p.proacl,'config',p.proconfig) ORDER BY p.oid),'[]'::jsonb)
   FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname IN ('public','private') AND p.prokind IN ('f','p')),
 'relations', (SELECT coalesce(jsonb_agg(jsonb_build_object(
   'oid',c.oid,'schema',n.nspname,'name',c.relname,'owner',c.relowner,'acl',c.relacl,
   'rls',c.relrowsecurity,'force_rls',c.relforcerowsecurity,'options',c.reloptions) ORDER BY c.oid),'[]'::jsonb)
   FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname IN ('public','private') AND c.relkind IN ('r','p','v','m','f','i','I')),
 'policies', (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.schemaname,p.tablename,p.policyname),'[]'::jsonb)
   FROM pg_policies p WHERE p.schemaname IN ('public','private')),
 'indexes', (SELECT coalesce(jsonb_agg(jsonb_build_object(
   'oid',i.indexrelid,'definition',pg_get_indexdef(i.indexrelid),'valid',i.indisvalid,'ready',i.indisready)
   ORDER BY i.indexrelid),'[]'::jsonb) FROM pg_index i
   JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname IN ('public','private'))
 ) AS snapshot`;

async function snapshot(db) {
  const {rows}=await db.query(REHEARSAL_SNAPSHOT_SQL);
  if(rows.length!==1 || !rows[0].snapshot ||
     !['functions','relations','policies','indexes'].every(k=>Array.isArray(rows[0].snapshot[k])))
    throw Error('ERP_REHEARSAL_INVALID_SNAPSHOT');
  return JSON.stringify(rows[0].snapshot);
}

async function applyCandidates(db,read) {
  for(const file of candidates)await db.query(read(file));
}

// Rehearse transaction abort on the freshly replayed disposable database.
// This does not prove recovery after COMMIT or a hosted backup restoration.
export async function rehearseRollback(db,read=readCandidate) {
  const before=await snapshot(db);
  await db.query('BEGIN');
  try {
    await applyCandidates(db,read);
    if(await snapshot(db)===before)throw Error('ERP_REHEARSAL_NO_METADATA_CHANGE');
  } finally {
    await db.query('ROLLBACK');
  }
  if(await snapshot(db)!==before)throw Error('ERP_REHEARSAL_ROLLBACK_DRIFT');
  return {candidate_count:candidates.length,metadata_restored:true,post_commit_restore_verified:false};
}

export async function stageCandidates(db, read = readCandidate) {
  await db.query('BEGIN');
  try {
    await applyCandidates(db,read);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  const connectionString = assertDisposable(process.env);
  const {default:pg} = await import('pg');
  const db = new pg.Client({connectionString,ssl:false,connectionTimeoutMillis:5000});
  await db.connect();
  try {
    if(process.argv.includes('--rehearse-rollback')){
      const result=await rehearseRollback(db);
      console.log(JSON.stringify(result));
    }else{
      await stageCandidates(db);
      console.log('ERP-002 + ERP-003 + ERP-004 + ERP-005 + ERP-006 candidates staged on disposable CI only');
    }
  } finally { await db.end(); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    console.error(error.code || 'ERP_SECURITY_CANDIDATE_STAGE_FAILED', error.message === 'ERP_SECURITY_CANDIDATES_DISPOSABLE_GITHUB_CI_ONLY' ? error.message : '');
    process.exitCode=1;
  });
}
