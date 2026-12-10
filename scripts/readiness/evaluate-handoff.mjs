#!/usr/bin/env node
// Offline release handoff gate: no DB connection, writes, or external calls.
// Usage: node scripts/readiness/evaluate-handoff.mjs readiness-audit.json evidence.json identity-access-audit.json
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { classifyReadiness } from './audit-production.mjs';
import { classifyAccess } from './audit-identity-access.mjs';

export const REQUIRED_EVIDENCE = [
  'restore_rehearsal',
  'cashier_sale_refund_shift',
  'concurrent_retry_idempotency',
  'tenant_role_isolation',
  'security_rpc_review',
  'inventory_negative_balance_signoff',
  'device_offline_online',
  'operations_rollback_monitoring'
];

export const REQUIRED_ACCESS_CHECKS = [
  'active_missing_auth',
  'email_match_different_identity',
  'missing_privileged_profiles',
  'active_members_missing_auth',
  'branches_without_active_org_member',
  'links_without_auth',
  'links_without_profile',
  'links_without_branch',
  'non_global_super_admin_profiles',
  'super_admin_direct_branch_links',
  'public_without_rls',
  'anon_readable_tables',
  'anonymous_security_definer_functions'
];

// Conservative default for live database snapshots. Operational test reports
// still require an identified reviewer; this gate does not authenticate signatures.
export const MAX_AUDIT_AGE_MS = 24 * 60 * 60 * 1000;

function validTimestamp(value,now,maxAge=Infinity) {
  if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return false;
  const time=Date.parse(value);
  if(!Number.isFinite(time))return false;
  // Reject dates normalized by Date.parse, e.g. February 30.
  const normalized=value.replace(/(?:\.(\d{1,3}))?Z$/,(_,ms)=>'.'+(ms??'').padEnd(3,'0')+'Z');
  return new Date(time).toISOString()===normalized && time<=now && now-time<=maxAge;
}

function verifyChecks(report, expected, prefix) {
  const checks=report.checks;
  if(!Array.isArray(checks) || checks.length!==expected.checks.length ||
     new Set(checks.map(c=>c?.id)).size!==checks.length ||
     expected.checks.some(c=>!checks.some(x=>x?.id===c.id))) throw Error(prefix+'_CHECKS_INCOMPLETE');
  for(const c of expected.checks){
    const actual=checks.find(x=>x.id===c.id);
    if(actual.count!==c.count || actual.status!==c.status)throw Error(prefix+'_CHECK_MISMATCH');
  }
  if(report.decision!==expected.decision)throw Error(prefix+'_DECISION_MISMATCH');
  return expected.checks;
}

export function evaluateHandoff(audit, evidence, access, now=Date.now()) {
  if(!Number.isFinite(now))throw Error('INVALID_CLOCK');
  if (!audit || typeof audit !== 'object' || !Array.isArray(audit.checks))
    throw Error('INVALID_AUDIT');
  if (audit.project_ref !== 'hvqlkapynjfjikqithvd') throw Error('WRONG_PROJECT');
  if(!validTimestamp(audit.checked_at,now,MAX_AUDIT_AGE_MS))throw Error('INVALID_AUDIT_TIMESTAMP');
  if (!access || typeof access !== 'object' || !Array.isArray(access.checks))
    throw Error('ACCESS_AUDIT_REQUIRED');
  if (access.project_ref !== audit.project_ref) throw Error('WRONG_ACCESS_PROJECT');
  if(!validTimestamp(access.checked_at,now,MAX_AUDIT_AGE_MS))throw Error('INVALID_ACCESS_TIMESTAMP');
  // Recompute using the same classifiers as the producers. Missing or old-schema
  // aggregate counts cannot masquerade as a clean list of PASS checks.
  const verifiedAudit=classifyReadiness(audit.counts);
  const verifiedAccess=classifyAccess(access.counts);
  const checks=verifyChecks(audit,verifiedAudit,'AUDIT');
  const accessChecks=verifyChecks(access,verifiedAccess,'ACCESS');
  const accessBlocking=accessChecks.filter(c=>c.status!=='PASS').map(c=>c.id);
  const customerDataIds=new Set(verifiedAudit.customer_data_checks);
  const dataReview = checks.filter(c => c.status !== 'PASS' && customerDataIds.has(c.id)).map(c => c.id);
  const technicalIssues = checks.filter(c => c.status !== 'PASS' && !customerDataIds.has(c.id)).map(c => c.id);
  // The all-in customer-onboarding gate stays conservative. A customer-data issue
  // must never be mislabeled as a technical code/structure failure.
  const blocking = [...technicalIssues,...dataReview];
  const incomplete = REQUIRED_EVIDENCE.filter(name => {
    const record = evidence?.[name];
    return !record || record.result !== 'PASS' ||
      typeof record.owner !== 'string' || !record.owner.trim() ||
      typeof record.reference !== 'string' || !record.reference.trim() ||
      !validTimestamp(record.checked_at,now);
  });
  return {
    decision: blocking.length === 0 && accessBlocking.length === 0 &&
      incomplete.length === 0 && audit.decision === 'TECHNICAL_CHECKS_PASS' &&
      access.decision === 'TECHNICAL_ACCESS_CHECKS_PASS' ? 'DELIVERY_GATE_PASS' : 'NOT_READY',
    project_ref:audit.project_ref,
    software_integrity_status:technicalIssues.length === 0 &&
      audit.decision === 'TECHNICAL_CHECKS_PASS' ? 'TECHNICAL_INTEGRITY_PASS' : 'TECHNICAL_INTEGRITY_REVIEW',
    // A passing DB integrity gate is not proof of a complete software acceptance test.
    customer_data_status:dataReview.length === 0 ? 'CUSTOMER_DATA_CLEAN' : 'CUSTOMER_DATA_REVIEW',
    technical_issues:technicalIssues,
    customer_data_issues:dataReview,
    blocking_checks:blocking,
    blocking_access_checks:accessBlocking,
    missing_evidence:incomplete,
    // Passing this gate documents evidence; it never authorizes database writes.
    production_mutations_authorized:false
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const [auditPath, evidencePath, accessPath] = process.argv.slice(2);
    if (!auditPath || !evidencePath || !accessPath) throw Error('INPUT_FILES_REQUIRED');
    const [audit, evidence, access] = await Promise.all(
      [auditPath,evidencePath,accessPath].map(async p=>JSON.parse(await readFile(p,'utf8')))
    );
    const result = evaluateHandoff(audit,evidence,access);
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
    process.exitCode = result.decision === 'DELIVERY_GATE_PASS' ? 0 : 2;
  } catch {
    process.stderr.write('HANDOFF_EVALUATION_FAILED\n');
    process.exitCode = 1;
  }
}
