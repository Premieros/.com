import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateHandoff,REQUIRED_EVIDENCE,REQUIRED_ACCESS_CHECKS} from './evaluate-handoff.mjs';
import {classifyReadiness} from './audit-production.mjs';
import {classifyAccess} from './audit-identity-access.mjs';
const readinessCounts = () => ({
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
const accessCounts=()=>({
 identities:{active_missing_auth:0,email_match_different_identity:0,missing_privileged_profiles:0},
 memberships:{active_members_missing_auth:0,branches_without_active_org_member:0},
 branch_access:{links_without_auth:0,links_without_profile:0,links_without_branch:0},
 super_admin_scope:{non_global_super_admin_profiles:0,super_admin_direct_branch_links:0},
 policies:{public_without_rls:0,anon_readable_tables:0,anonymous_security_definer_functions:0}
});
const now=Date.parse('2026-12-10T12:00:00Z');
const timestamp='2026-12-10T11:00:00Z';
const audit=(counts=readinessCounts())=>({project_ref:'hvqlkapynjfjikqithvd',checked_at:timestamp,counts,...classifyReadiness(counts)});
const access=(counts=accessCounts())=>({project_ref:'hvqlkapynjfjikqithvd',checked_at:timestamp,counts,...classifyAccess(counts)});
const evidence=()=>Object.fromEntries(REQUIRED_EVIDENCE.map(k=>[k,{result:'PASS',owner:'QA',reference:'signed-test-report',checked_at:'2026-12-09T08:00:00Z'}]));
const evaluate=(a=audit(),e=evidence(),b=access())=>evaluateHandoff(a,e,b,now);
test('complete clean reports pass only with operational evidence and never authorize writes',()=>{
 assert.equal(evaluate(audit(),{},access()).decision,'NOT_READY');
 const result=evaluate();
 assert.equal(result.decision,'DELIVERY_GATE_PASS');
 assert.equal(result.production_mutations_authorized,false);
});
test('rejects incomplete, duplicate, unknown and contradictory integrity checks',()=>{
 for(const mutate of [
  a=>{a.checks=[]},a=>{a.checks.pop()},a=>{a.checks[0]=a.checks[1]},
  a=>{a.checks[0].id='unknown'}
 ]){
  const a=audit();mutate(a);assert.throws(()=>evaluate(a),/AUDIT_CHECKS_INCOMPLETE/);
 }
 for(const value of [null,false,'0',1]){
  const a=audit();a.checks[0].count=value;
  assert.throws(()=>evaluate(a),/AUDIT_CHECK_MISMATCH/);
 }
 const a=audit();a.decision='NO_GO';assert.throws(()=>evaluate(a),/AUDIT_DECISION_MISMATCH/);
});
test('new audit sections are mandatory and cannot be omitted from a legacy report',()=>{
 for(const key of ['catalog','accounting_identity','inventory_scope']){
  const a=audit();delete a.counts[key];assert.throws(()=>evaluate(a));
 }
});
test('detects a real blocker hidden behind a forged pass status',()=>{
 const a=audit();a.counts.inventory_scope.item_scope_mismatches=1;
 assert.throws(()=>evaluate(a),/AUDIT_CHECK_MISMATCH/);
 const b=access();b.counts.identities.active_missing_auth=1;
 assert.throws(()=>evaluate(audit(),evidence(),b),/ACCESS_CHECK_MISMATCH/);
});
test('access checks must be complete and agree with aggregates',()=>{
 const a=access();a.checks=[];assert.throws(()=>evaluate(audit(),evidence(),a),/ACCESS_CHECKS_INCOMPLETE/);
 const b=access();b.checks[0].count=null;assert.throws(()=>evaluate(audit(),evidence(),b),/ACCESS_CHECK_MISMATCH/);
 const c=access();c.decision='BLOCKED';assert.throws(()=>evaluate(audit(),evidence(),c),/ACCESS_DECISION_MISMATCH/);
 assert.deepEqual(access().checks.map(x=>x.id),REQUIRED_ACCESS_CHECKS);
});
test('independent audit and correct project are required',()=>{
 assert.throws(()=>evaluateHandoff(audit(),evidence(),undefined,now),/ACCESS_AUDIT_REQUIRED/);
 assert.throws(()=>evaluate({...audit(),project_ref:'other'}),/WRONG_PROJECT/);
 assert.throws(()=>evaluate(audit(),evidence(),{...access(),project_ref:'other'}),/WRONG_ACCESS_PROJECT/);
});
test('rejects stale, future, impossible or missing timestamps',()=>{
 for(const checked_at of ['2026-12-08T12:00:00Z','2026-12-10T12:01:00Z','2026-02-30T11:00:00Z','bad',undefined]){
  assert.throws(()=>evaluate({...audit(),checked_at}),/INVALID_AUDIT_TIMESTAMP/);
  assert.throws(()=>evaluate(audit(),evidence(),{...access(),checked_at}),/INVALID_ACCESS_TIMESTAMP/);
 }
 for(const checked_at of ['2026-12-10T12:01:00Z','2026-02-30T11:00:00Z','2026-12-10Tbad']){
  const e=evidence();e.restore_rehearsal.checked_at=checked_at;
  assert.ok(evaluate(audit(),e).missing_evidence.includes('restore_rehearsal'));
 }
 const e=evidence();e.restore_rehearsal.reference='';
 assert.ok(evaluate(audit(),e).missing_evidence.includes('restore_rehearsal'));
});
test('technical integrity and customer data remain distinct, including signed unit stock',()=>{
 const counts=readinessCounts();counts.accounts.active_without_auth=29;counts.inventory.negatives=5;counts.inventory.negative_unit_batches=37;
 const result=evaluate(audit(counts));
 assert.equal(result.software_integrity_status,'TECHNICAL_INTEGRITY_PASS');
 assert.equal(result.customer_data_status,'CUSTOMER_DATA_REVIEW');
 assert.deepEqual(result.technical_issues,[]);
 assert.ok(result.customer_data_issues.includes('negative_unit_batches'));
 assert.equal(result.decision,'NOT_READY');
});
test('actual integrity failures and access findings remain blocking',()=>{
 const counts=readinessCounts();counts.integrity.orphan_payments=1;
 const accessData=accessCounts();accessData.identities.active_missing_auth=29;accessData.memberships.branches_without_active_org_member=3;accessData.policies.anonymous_security_definer_functions=1;
 const result=evaluate(audit(counts),evidence(),access(accessData));
 assert.equal(result.decision,'NOT_READY');
 assert.deepEqual(result.technical_issues,['orphan_payments']);
 assert.equal(result.customer_data_status,'CUSTOMER_DATA_CLEAN');
 assert.deepEqual(result.blocking_access_checks,['active_missing_auth','branches_without_active_org_member','anonymous_security_definer_functions']);
});
