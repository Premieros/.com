import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const markers = ['__CRAFTY_ORG_ID__', '__CRAFTY_ORG_SLUG__', '__CRAFTY_BRANCH_ID__'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const slug = /^[a-z0-9][a-z0-9-]{0,127}$/;
const source = new URL('./crafty-existing-tenant-commit.template.sql', import.meta.url);

export function renderCraftyDemoCommit(orgId, orgSlug, branchId) {
  const values = [orgId, orgSlug, branchId];
  if (!uuid.test(orgId) || !slug.test(orgSlug) || !uuid.test(branchId) || orgId.toLowerCase() === branchId.toLowerCase()) {
    throw new Error('Provide verified CRAFTY organization UUID, slug and distinct branch UUID');
  }
  let sql = readFileSync(source, 'utf8');
  for (const [i, marker] of markers.entries()) {
    if (sql.split(marker).length !== 2) throw new Error('CRAFTY SQL template marker missing or ambiguous');
    sql = sql.replace(marker, values[i]);
  }
  if (!/\bCOMMIT;\s*$/.test(sql) || (sql.match(/\bCOMMIT\s*;/gi) ?? []).length !== 1) {
    throw new Error('CRAFTY one-time operator SQL must end with exactly one COMMIT');
  }
  return sql;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 6 || process.argv[2] !== '--persist-crafty-demo-v1') {
    throw new Error('Usage: node render-crafty-demo-commit.mjs --persist-crafty-demo-v1 ORGANIZATION_UUID ORGANIZATION_SLUG BRANCH_UUID');
  }
  process.stdout.write(renderCraftyDemoCommit(...process.argv.slice(3)));
}
