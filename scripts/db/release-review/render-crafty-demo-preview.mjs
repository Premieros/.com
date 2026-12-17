import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const markers = ['__CRAFTY_ORG_ID__', '__CRAFTY_ORG_SLUG__', '__CRAFTY_BRANCH_ID__'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const slug = /^[a-z0-9][a-z0-9-]{0,127}$/;
const source = new URL('./crafty-existing-tenant-preview.template.sql', import.meta.url);

export function renderCraftyDemoPreview(orgId, orgSlug, branchId) {
  const values = [orgId, orgSlug, branchId];
  if (!uuid.test(orgId) || !slug.test(orgSlug) || !uuid.test(branchId) || orgId === branchId) {
    throw new Error('Provide verified CRAFTY organization UUID, slug and distinct branch UUID');
  }
  let sql = readFileSync(source, 'utf8');
  for (const [i, marker] of markers.entries()) {
    if (sql.split(marker).length !== 2) throw new Error('CRAFTY SQL template marker missing or ambiguous');
    sql = sql.replace(marker, values[i]);
  }
  if (!/\bROLLBACK;\s*$/.test(sql) || /\bCOMMIT\s*;/i.test(sql)) {
    throw new Error('CRAFTY SQL Editor preview must not commit');
  }
  return sql;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 5) {
    throw new Error('Usage: node render-crafty-demo-preview.mjs ORGANIZATION_UUID ORGANIZATION_SLUG BRANCH_UUID');
  }
  process.stdout.write(renderCraftyDemoPreview(...process.argv.slice(2)));
}
