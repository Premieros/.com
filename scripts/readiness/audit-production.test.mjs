import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertTarget, classifyReadiness, READINESS_QUERIES } from './audit-production.mjs';

const clean = () => ({
  schema: { unprotected_tables:0, anon_readable_tables:0 },
  integrity: { orphan_items:0, orphan_payments:0, orphan_lines:0, duplicate_invoices:0 },
  accounting: { unbalanced:0, unbalanced_posted:0, empty_entries:0 },
  inventory: { negatives:0, negative_raw_batches:0, raw_batch_balance_mismatches:0,
    negative_balance_batch_disagreements:0, raw_warehouse_balance_mismatches:0,
    raw_warehouse_missing_cache_keys:0, finished_warehouse_balance_mismatches:0, negative_unit_batches:0, unsettled_fifo_debts:0 },
  inventory_scope: { stock_rows:0,missing_branch_or_org:0,missing_items:0,item_scope_mismatches:0,
    warehouse_scope_mismatches:0,missing_warehouse:0,ambiguous_ledger_items:0 },
  accounting_identity: { journal_lines:0,evidence_rows:0,missing_evidence:0,orphan_evidence:0,
    mismatched_evidence:0,journal_account_scope_mismatches:0,branch_accounts:0,organization_accounts:0,
    account_links:0,unlinked_accounts:0,link_scope_mismatches:0,link_definition_mismatches:0,
    posted_lines:0,posted_unmapped_at_capture:0,posted_without_valid_current_mapping:0,used_posted_accounts:0,
    used_posted_accounts_without_valid_mapping:0,posted_unmapped_capture_now_validly_linked:0 },
  catalog: { legacy_rows:0, canonical_items:0, canonical_sites:0, missing_links:0, missing_items:0,
    missing_sites:0, scope_mismatches:0, type_mismatches:0, item_field_mismatches:0, site_field_mismatches:0,
    orphan_links:0, unlinked_items:0, extra_sites:0, multi_source_items:0, duplicate_source_links:0, duplicate_site_keys:0 },
  accounts: { active_without_auth:0, branches_without_members:0 }
});

test('clean aggregate passes technical checks but does not claim full production readiness', () => {
  const result = classifyReadiness(clean());
  assert.equal(result.decision, 'TECHNICAL_CHECKS_PASS');
  assert.ok(result.unverified.includes('backup_restore_and_RPO_RTO'));
  assert.ok(result.unverified.includes('cashier_sale_refund_and_shift_on_isolated_environment'));
});

test('deleted historical debts do not turn consistent negative stock into a blocker', () => {
  const data=clean();
  data.inventory.negatives=146;
  data.inventory.negative_raw_batches=6424;
  const result=classifyReadiness(data);
  assert.equal(result.decision,'TECHNICAL_CHECKS_PASS');
  assert.equal(result.customer_data_decision,'CUSTOMER_DATA_REVIEW');
  assert.equal(result.checks.find(x=>x.id==='raw_batch_balance_mismatches').status,'PASS');
  assert.equal(result.checks.find(x=>x.id==='negative_raw_balances').status,'REVIEW');
  assert.ok(result.unverified.includes('legacy_negative_stock_physical_reconciliation'));
});

test('stock/batch discrepancy or unbalanced accounting blocks technical approval', () => {
  const data=clean();
  data.inventory.raw_batch_balance_mismatches=1;
  data.accounting.unbalanced_posted=1;
  const result=classifyReadiness(data);
  assert.equal(result.decision,'NO_GO');
});

test('new outstanding FIFO debts stay visible after historical deletion', () => {
  const data=clean();
  data.inventory.unsettled_fifo_debts=1;
  const result=classifyReadiness(data);
  assert.equal(result.decision,'REVIEW_REQUIRED');
});

test('rejects arbitrary project and database connections before connecting', () => {
  const ref='hvqlkapynjfjikqithvd';
  const env={SUPABASE_PROJECT_REF:ref,SUPABASE_DB_URL:'postgresql://postgres:secret@db.hvqlkapynjfjikqithvd.supabase.co/postgres'};
  assert.throws(() => assertTarget([],env), /PROJECT_CONFIRMATION_REQUIRED/);
  assert.throws(() => assertTarget(['--confirm-project=another'],env), /PROJECT_CONFIRMATION_REQUIRED/);
  assert.throws(() => assertTarget(['--confirm-project='+ref],{
    ...env,SUPABASE_DB_URL:'postgresql://postgres:secret@db.unrelated.supabase.co/postgres'
  }), /WRONG_PROJECT_CONNECTION/);
  assert.equal(assertTarget(['--confirm-project='+ref],env).ref,ref);
});

test('audit queries do not contain data mutation and cover critical integrity invariants', () => {
  assert.deepEqual(Object.keys(READINESS_QUERIES), ['schema','integrity','accounting','inventory','inventory_scope','accounting_identity','catalog','accounts']);
  for (const sql of Object.values(READINESS_QUERIES)) {
    assert.match(sql, /select/i);
    assert.doesNotMatch(sql, /\b(insert|update|delete|alter|drop|truncate|create)\s+(into|table|from|public|private|auth)\b/i);
  }
  assert.match(READINESS_QUERIES.inventory, /raw_fifo_debts/);
  assert.match(READINESS_QUERIES.inventory, /raw_material_batches/);
  assert.match(READINESS_QUERIES.accounting, /journal_entry_lines/);
});

test('legacy account setup problems are reported without failing software integrity',()=>{
 const data=clean();
 data.accounts.active_without_auth=29;
 data.accounts.branches_without_members=3;
 const result=classifyReadiness(data);
 assert.equal(result.decision,'TECHNICAL_CHECKS_PASS');
 assert.equal(result.customer_data_decision,'CUSTOMER_DATA_REVIEW');
 assert.equal(result.checks.find(c=>c.id==='active_profiles_without_auth').status,'REVIEW');
});
test('actual database integrity failure still blocks technical readiness despite clean user records',()=>{
 const data=clean();data.integrity.orphan_payments=1;
 const result=classifyReadiness(data);
 assert.equal(result.decision,'NO_GO');
 assert.equal(result.customer_data_decision,'CUSTOMER_DATA_CLEAN');
});

test('staged warehouse cache drift is visible without claiming canonical stock corruption',()=>{
 const data=clean();
 data.inventory.raw_warehouse_balance_mismatches=2;
 data.inventory.raw_warehouse_missing_cache_keys=1;
 const result=classifyReadiness(data);
 assert.equal(result.decision,'REVIEW_REQUIRED');
 assert.equal(result.checks.find(x=>x.id==='raw_warehouse_balance_mismatches').status,'REVIEW');
 assert.equal(result.checks.find(x=>x.id==='raw_warehouse_missing_cache_keys').count,1);
});
test('finished warehouse balance mismatch blocks integrity approval',()=>{
 const data=clean();
 data.inventory.finished_warehouse_balance_mismatches=1;
 assert.equal(classifyReadiness(data).decision,'NO_GO');
});
test('signed manufactured movements are review data, not automatically corrupted stock',()=>{
 const data=clean();
 data.inventory.negative_unit_batches=37;
 const result=classifyReadiness(data);
 assert.equal(result.decision,'TECHNICAL_CHECKS_PASS');
 assert.equal(result.customer_data_decision,'CUSTOMER_DATA_REVIEW');
});
test('missing or null counts fail closed rather than looking like zero',()=>{
 const data=clean();
 data.inventory.raw_warehouse_balance_mismatches=null;
 assert.throws(()=>classifyReadiness(data),/INVALID_AGGREGATE/);
 delete data.inventory.raw_warehouse_balance_mismatches;
 assert.throws(()=>classifyReadiness(data),/INVALID_AGGREGATE/);
});
test('warehouse-aware full joins include batch-only and cache-only stock, posted status is case-insensitive',()=>{
 assert.match(READINESS_QUERIES.inventory,/full join raw_branch_batches/);
 assert.match(READINESS_QUERIES.inventory,/full join raw_batches b using\(branch_id,warehouse_id,raw_material_id\)/);
 assert.match(READINESS_QUERIES.inventory,/full join finished_batches b using\(branch_id,warehouse_id,product_id\)/);
 assert.match(READINESS_QUERIES.accounting,/upper\(posting_status\)='POSTED'/);
});

test('matching catalog totals cannot hide field or link drift',()=>{
 const data=clean();
 Object.assign(data.catalog,{legacy_rows:2178,canonical_items:2178,canonical_sites:2178,item_field_mismatches:1,missing_links:1});
 const result=classifyReadiness(data);
 assert.equal(result.decision,'REVIEW_REQUIRED');
 assert.equal(result.checks.find(x=>x.id==='catalog_item_field_mismatches').count,1);
 assert.equal(result.checks.find(x=>x.id==='catalog_missing_links').status,'REVIEW');
});
test('catalog organization mismatch blocks technical approval',()=>{
 const data=clean();data.catalog.scope_mismatches=1;
 assert.equal(classifyReadiness(data).decision,'NO_GO');
});
test('catalog audit fails closed for missing or malformed counts',()=>{
 const data=clean();delete data.catalog.extra_sites;
 assert.throws(()=>classifyReadiness(data),/INVALID_AGGREGATE/);
 const malformed=clean();malformed.catalog.legacy_rows=null;
 assert.throws(()=>classifyReadiness(malformed),/INVALID_AGGREGATE/);
});

test('immutable journal evidence mismatch blocks integrity even if totals match',()=>{
 const data=clean();Object.assign(data.accounting_identity,{journal_lines:1495,evidence_rows:1495,mismatched_evidence:1});
 assert.equal(classifyReadiness(data).decision,'NO_GO');
});
test('unmapped historical evidence is a review issue, not a broken journal',()=>{
 const data=clean();Object.assign(data.accounting_identity,{posted_lines:1495,posted_unmapped_at_capture:1495,posted_without_valid_current_mapping:1495,used_posted_accounts_without_valid_mapping:22});
 const result=classifyReadiness(data);
 assert.equal(result.decision,'REVIEW_REQUIRED');
 assert.equal(result.checks.find(c=>c.id==='accounting_identity_mismatched_evidence').status,'PASS');
 assert.equal(result.checks.find(c=>c.id==='accounting_identity_posted_unmapped_at_capture').status,'REVIEW');
});
test('valid current mapping does not erase unmapped capture history',()=>{
 const data=clean();Object.assign(data.accounting_identity,{posted_lines:2,posted_unmapped_at_capture:2,posted_unmapped_capture_now_validly_linked:2});
 const result=classifyReadiness(data);
 assert.equal(result.decision,'REVIEW_REQUIRED');
 assert.equal(result.checks.find(c=>c.id==='accounting_identity_posted_without_valid_current_mapping').status,'PASS');
});
test('missing accounting identity evidence counts fail closed',()=>{
 const data=clean();delete data.accounting_identity.missing_evidence;
 assert.throws(()=>classifyReadiness(data),/INVALID_AGGREGATE/);
});

test('stock identity or warehouse ownership mismatch blocks integrity even with matching totals',()=>{
 for(const key of ['missing_branch_or_org','missing_items','item_scope_mismatches','warehouse_scope_mismatches','ambiguous_ledger_items']){
  const data=clean();data.inventory_scope[key]=1;
  assert.equal(classifyReadiness(data).decision,'NO_GO');
 }
});
test('missing warehouse on a warehouse-specific stock row needs review',()=>{
 const data=clean();data.inventory_scope.missing_warehouse=1;
 assert.equal(classifyReadiness(data).decision,'REVIEW_REQUIRED');
});
test('inventory scope audit fails closed on missing counts',()=>{
 const data=clean();delete data.inventory_scope.ambiguous_ledger_items;
 assert.throws(()=>classifyReadiness(data),/INVALID_AGGREGATE/);
});

test('readiness tools use exact canonical target and reject TLS or routing overrides',()=>{
 const ref='hvqlkapynjfjikqithvd',args=['--confirm-project='+ref];
 const url='postgresql://postgres:fixture@db.'+ref+'.supabase.co/postgres';
 const env={SUPABASE_PROJECT_REF:ref,SUPABASE_DB_URL:url};
 assert.equal(assertTarget(args,{...env,SUPABASE_DB_URL:url+'?sslmode=verify-full'}).url,url);
 for(const bad of [url+'?sslmode=disable',url+'?user=other',
   'postgresql://postgres.'+ref+'@example.invalid/postgres',
   url.replace('.supabase.co/','.supabase.co.example.invalid/')])
  assert.throws(()=>assertTarget(args,{...env,SUPABASE_DB_URL:bad}));
 // Construct a format-valid foreign ref at runtime; it is not a configured project.
 const foreignRef='a'.repeat(20);
 assert.throws(()=>assertTarget(['--confirm-project='+foreignRef],{...env,SUPABASE_PROJECT_REF:foreignRef}),/PROJECT_CONFIRMATION_REQUIRED/);
});
