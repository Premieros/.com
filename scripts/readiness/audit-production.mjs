#!/usr/bin/env node
// Run manually only. Aggregate-only, read-only production health snapshot.
// SUPABASE_PROJECT_REF=... SUPABASE_DB_URL=... node scripts/readiness/audit-production.mjs --confirm-project=...
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

export const READINESS_QUERIES = {
  schema: [
    "select",
    "(select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and not c.relrowsecurity) as unprotected_tables,",
    "(select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and has_table_privilege('anon',c.oid,'SELECT')) as anon_readable_tables"
  ].join(' '),
  integrity: [
    "select",
    "(select count(*) from public.sale_items i left join public.sales s on s.id=i.sale_id where s.id is null) as orphan_items,",
    "(select count(*) from public.sale_payments p left join public.sales s on s.id=p.sale_id where s.id is null) as orphan_payments,",
    "(select count(*) from public.journal_entry_lines l left join public.journal_entries j on j.id=l.journal_entry_id where j.id is null) as orphan_lines,",
    "(select count(*) from (select branch_id,invoice_number from public.sales where invoice_number is not null group by 1,2 having count(*)>1) d) as duplicate_invoices"
  ].join(' '),
  accounting: [
    "with sums as (select e.id,e.posting_status,coalesce(sum(l.debit),0) dr,coalesce(sum(l.credit),0) cr,count(l.id) lines",
    "from public.journal_entries e left join public.journal_entry_lines l on l.journal_entry_id=e.id",
    "group by e.id,e.posting_status) select",
    "count(*) filter(where abs(dr-cr)>0.005) as unbalanced,",
    "count(*) filter(where upper(posting_status)='POSTED' and abs(dr-cr)>0.005) as unbalanced_posted,",
    "count(*) filter(where lines=0) as empty_entries from sums"
  ].join(' '),
  inventory: `with raw_batches as (
 select branch_id,warehouse_id,raw_material_id,sum(quantity) qty
 from public.raw_material_batches group by 1,2,3
), raw_branch_batches as (
 select branch_id,raw_material_id,sum(qty) qty from raw_batches group by 1,2
), raw_branch_cache as (
 select branch_id,raw_material_id,sum(quantity) qty from public.raw_material_inventory group by 1,2
), raw_branch_compare as (
 select coalesce(r.qty,0) quantity,coalesce(b.qty,0) batch_quantity
 from raw_branch_cache r full join raw_branch_batches b using(branch_id,raw_material_id)
), raw_warehouse_cache as (
 select branch_id,warehouse_id,raw_material_id,sum(quantity) qty from private.raw_warehouse_balances_v2 group by 1,2,3
), raw_warehouse_compare as (
 select r.qty cache_qty,b.qty batch_qty
 from raw_warehouse_cache r full join raw_batches b using(branch_id,warehouse_id,raw_material_id)
), finished_cache as (
 select branch_id,warehouse_id,product_id,sum(quantity) qty from public.inventory group by 1,2,3
), finished_batches as (
 select branch_id,warehouse_id,product_id,sum(quantity) qty from public.inventory_batches group by 1,2,3
), finished_compare as (
 select r.qty cache_qty,b.qty batch_qty
 from finished_cache r full join finished_batches b using(branch_id,warehouse_id,product_id)
)
select
 (select count(*) from raw_branch_compare where quantity<0) as negatives,
 (select count(*) from raw_branch_compare where abs(quantity-batch_quantity)>0.0001) as raw_batch_balance_mismatches,
 (select count(*) from raw_branch_compare where quantity<0 and batch_quantity>=0) as negative_balance_batch_disagreements,
 (select count(*) from raw_warehouse_compare where abs(coalesce(cache_qty,0)-coalesce(batch_qty,0))>0.0001) as raw_warehouse_balance_mismatches,
 (select count(*) from raw_warehouse_compare where cache_qty is null and batch_qty is not null) as raw_warehouse_missing_cache_keys,
 (select count(*) from finished_compare where abs(coalesce(cache_qty,0)-coalesce(batch_qty,0))>0.0001) as finished_warehouse_balance_mismatches,
 (select count(*) from public.raw_material_batches where quantity<0) as negative_raw_batches,
 (select count(*) from public.inventory_unit_batches where quantity<0) as negative_unit_batches,
 (select count(*) from public.raw_fifo_debts where debt_quantity>coalesce(settled_quantity,0)) as unsettled_fifo_debts`,
  inventory_scope: readFileSync(new URL('./inventory-ownership.sql', import.meta.url), 'utf8'),
  accounting_identity: readFileSync(new URL('./accounting-identity-reconciliation.sql', import.meta.url), 'utf8'),
  catalog: readFileSync(new URL('./catalog-reconciliation.sql', import.meta.url), 'utf8'),
  accounts: [
    "select",
    "(select count(*) from public.users u left join auth.users a on a.id=u.id where u.is_active and a.id is null) as active_without_auth,",
    "(select count(*) from public.branches b where not exists(select 1 from public.organization_members m where m.organization_id=b.organization_id and m.is_active)) as branches_without_members"
  ].join(' '),
};

function integer(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) throw new Error('INVALID_AGGREGATE');
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('INVALID_AGGREGATE');
  return n;
}

export function classifyReadiness(snapshot) {
  const checks = [];
  const check = (id, value, severity) => checks.push({
    id, count: integer(value), status: integer(value) > 0 ? severity : 'PASS'
  });
  check('missing_public_rls', snapshot.schema.unprotected_tables, 'BLOCKER');
  check('anon_public_read_grants', snapshot.schema.anon_readable_tables, 'BLOCKER');
  check('orphan_sale_items', snapshot.integrity.orphan_items, 'BLOCKER');
  check('orphan_payments', snapshot.integrity.orphan_payments, 'BLOCKER');
  check('orphan_journal_lines', snapshot.integrity.orphan_lines, 'BLOCKER');
  check('duplicate_invoice_groups', snapshot.integrity.duplicate_invoices, 'BLOCKER');
  check('unbalanced_journal_entries', snapshot.accounting.unbalanced, 'BLOCKER');
  check('unbalanced_posted_journals', snapshot.accounting.unbalanced_posted, 'BLOCKER');
  check('journal_entries_without_lines', snapshot.accounting.empty_entries, 'BLOCKER');
  // Legacy FIFO debt records were intentionally deleted. Their absence is not an
  // inconsistency; compare live stock against its batches, not historical debts.
  check('raw_batch_balance_mismatches', snapshot.inventory.raw_batch_balance_mismatches, 'BLOCKER');
  check('negative_balance_batch_disagreements', snapshot.inventory.negative_balance_batch_disagreements, 'BLOCKER');
  check('finished_warehouse_balance_mismatches', snapshot.inventory.finished_warehouse_balance_mismatches, 'BLOCKER');
  // v2 is a staged projection, not yet the sole operational source. Review drift without auto-repair.
  check('raw_warehouse_balance_mismatches', snapshot.inventory.raw_warehouse_balance_mismatches, 'REVIEW');
  check('raw_warehouse_missing_cache_keys', snapshot.inventory.raw_warehouse_missing_cache_keys, 'REVIEW');
  check('negative_unit_batches', snapshot.inventory.negative_unit_batches, 'REVIEW');
  check('negative_raw_balances', snapshot.inventory.negatives, 'REVIEW');
  check('negative_raw_batches', snapshot.inventory.negative_raw_batches, 'REVIEW');
  check('unsettled_fifo_debts', snapshot.inventory.unsettled_fifo_debts, 'REVIEW');
  // The compatibility projection is not yet the operational write model.
  // Tenant ownership drift is a blocker; other divergence requires review
  // before any canonical catalog read/write cutover.
  for (const key of ['legacy_rows','canonical_items','canonical_sites']) integer(snapshot.catalog[key]);
  check('catalog_scope_mismatches', snapshot.catalog.scope_mismatches, 'BLOCKER');
  for (const key of ['missing_links','missing_items','missing_sites','type_mismatches',
    'item_field_mismatches','site_field_mismatches','orphan_links','unlinked_items',
    'extra_sites','multi_source_items','duplicate_source_links','duplicate_site_keys']) {
    check('catalog_' + key, snapshot.catalog[key], 'REVIEW');
  }
  // Immutable capture mismatches are integrity failures. Missing organization
  // mappings are shadow-model readiness issues, not proof of invalid journals.
  for (const key of ['journal_lines','evidence_rows','branch_accounts','organization_accounts',
    'account_links','posted_lines','used_posted_accounts','posted_unmapped_capture_now_validly_linked']) {
    integer(snapshot.accounting_identity[key]);
  }
  for (const key of ['missing_evidence','orphan_evidence','mismatched_evidence',
    'journal_account_scope_mismatches','link_scope_mismatches']) {
    check('accounting_identity_' + key, snapshot.accounting_identity[key], 'BLOCKER');
  }
  for (const key of ['unlinked_accounts','link_definition_mismatches',
    'posted_unmapped_at_capture','posted_without_valid_current_mapping','used_posted_accounts_without_valid_mapping']) {
    check('accounting_identity_' + key, snapshot.accounting_identity[key], 'REVIEW');
  }
  integer(snapshot.inventory_scope.stock_rows);
  for (const key of ['missing_branch_or_org','missing_items','item_scope_mismatches',
    'warehouse_scope_mismatches','ambiguous_ledger_items']) {
    check('inventory_scope_' + key, snapshot.inventory_scope[key], 'BLOCKER');
  }
  check('inventory_scope_missing_warehouse', snapshot.inventory_scope.missing_warehouse, 'REVIEW');
  check('active_profiles_without_auth', snapshot.accounts.active_without_auth, 'REVIEW');
  check('branches_without_active_members', snapshot.accounts.branches_without_members, 'REVIEW');
  // Do not interpret pre-existing employee records or inventory-opening inputs
  // as software defects. Keep their remediation visible for customer onboarding.
  const customerDataIds = new Set([
    'negative_raw_balances', 'negative_raw_batches', 'negative_unit_batches',
    'active_profiles_without_auth', 'branches_without_active_members'
  ]);
  const technical = checks.filter(c => !customerDataIds.has(c.id));
  const customerData = checks.filter(c => customerDataIds.has(c.id));
  const technicalDecision = technical.some(c => c.status === 'BLOCKER') ? 'NO_GO' :
    technical.some(c => c.status === 'REVIEW') ? 'REVIEW_REQUIRED' : 'TECHNICAL_CHECKS_PASS';
  return {
    decision: technicalDecision,
    // "Technical checks" means DB integrity and structure, not a full release certification.
    technical_integrity_decision: technicalDecision,
    customer_data_decision: customerData.some(c => c.status !== 'PASS') ?
      'CUSTOMER_DATA_REVIEW' : 'CUSTOMER_DATA_CLEAN',
    customer_data_checks: customerData.map(c => c.id),
    checks,
    // The presence of WAL archiving does NOT prove a usable backup or successful restore.
    unverified: [
      'backup_restore_and_RPO_RTO',
      'cashier_sale_refund_and_shift_on_isolated_environment',
      'offline_retries_and_concurrent_idempotency',
      'printer_KDS_tax_provider_hardware',
      'security_definer_RPC_review',
      'performance_load_and_alerts',
      'legacy_negative_stock_physical_reconciliation'
    ]
  };
}

export function assertTarget(args, env) {
  const confirmed = args.find(arg => arg.startsWith('--confirm-project='))?.split('=')[1];
  const ref = env.SUPABASE_PROJECT_REF;
  if (!ref || !/^[a-z0-9]{20}$/.test(ref) || ref !== confirmed)
    throw new Error('PROJECT_CONFIRMATION_REQUIRED');
  if (!env.SUPABASE_DB_URL) throw new Error('SUPABASE_DB_URL_REQUIRED');
  const uri = new URL(env.SUPABASE_DB_URL);
  if (!['postgresql:','postgres:'].includes(uri.protocol)) throw new Error('INVALID_PROTOCOL');
  if (!uri.hostname.includes(ref) && !decodeURIComponent(uri.username).includes(ref))
    throw new Error('WRONG_PROJECT_CONNECTION');
  return { ref, url: env.SUPABASE_DB_URL };
}

export async function audit(args = process.argv.slice(2), env = process.env) {
  const { ref, url } = assertTarget(args, env);
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString:url, connectionTimeoutMillis:8000 });
  await client.connect();
  let started = false;
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    started = true;
    await client.query("SET LOCAL statement_timeout = '12000ms'");
    const snapshot = {};
    for (const [name, sql] of Object.entries(READINESS_QUERIES)) {
      const { rows } = await client.query(sql);
      if (rows.length !== 1) throw new Error('INVALID_AGGREGATE');
      snapshot[name] = rows[0];
    }
    await client.query('ROLLBACK');
    started = false;
    return { project_ref:ref, checked_at:new Date().toISOString(), ...classifyReadiness(snapshot), counts:snapshot };
  } finally {
    if (started) await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  audit().then(result => {
    process.stdout.write(JSON.stringify(result,null,2) + '\n');
    process.exitCode = result.decision === 'NO_GO' ? 2 : 0;
  }).catch(error => {
    // Do not expose DB error text or credentials in automated log output.
    const allowed = new Set(['PROJECT_CONFIRMATION_REQUIRED','SUPABASE_DB_URL_REQUIRED',
      'INVALID_PROTOCOL','WRONG_PROJECT_CONNECTION','INVALID_AGGREGATE']);
    process.stderr.write((allowed.has(error.message) ? error.message : 'READINESS_AUDIT_FAILED') + '\n');
    process.exitCode = 1;
  });
}
