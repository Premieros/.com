// CI-only combined ERP security, stock, finance and performance rehearsal. No production execution path.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const LOCAL_FIXTURE = 'postgresql://postgres:postgres@localhost:5432/postgres';
const candidates = [
  'erp002_inventory_branch_guard_NOT_FOR_PRODUCTION.sql',
  'erp002_return_branch_guard_NOT_FOR_PRODUCTION.sql',
  'erp003_client_least_privilege_NOT_FOR_PRODUCTION.sql',
  'erp004_raw_warehouse_projection_NOT_FOR_PRODUCTION.sql',
  'erp005_admin_bulk_delete_guard_NOT_FOR_PRODUCTION.sql',
  'erp006_inventory_unit_recipe_raw_index_NOT_FOR_PRODUCTION.sql',
  'erp006_rls_identity_initplan_NOT_FOR_PRODUCTION.sql'
];

export function assertDisposable(env) {
  if (env.CI !== 'true' || env.GITHUB_ACTIONS !== 'true' ||
      env.ERP_SECURITY_CANDIDATES_CI_ONLY !== 'true' ||
      env.SUPABASE_DB_URL !== LOCAL_FIXTURE) {
    throw new Error('ERP_SECURITY_CANDIDATES_DISPOSABLE_GITHUB_CI_ONLY');
  }
  return LOCAL_FIXTURE;
}

export async function stageCandidates(db, read = name => readFileSync(new URL('./candidates/' + name, import.meta.url),'utf8')) {
  await db.query('BEGIN');
  try {
    for (const file of candidates) await db.query(read(file));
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
    await stageCandidates(db);
    console.log('ERP-002 + ERP-003 + ERP-004 + ERP-005 + ERP-006 candidates staged on disposable CI only');
  } finally { await db.end(); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    console.error(error.code || 'ERP_SECURITY_CANDIDATE_STAGE_FAILED', error.message === 'ERP_SECURITY_CANDIDATES_DISPOSABLE_GITHUB_CI_ONLY' ? error.message : '');
    process.exitCode=1;
  });
}
