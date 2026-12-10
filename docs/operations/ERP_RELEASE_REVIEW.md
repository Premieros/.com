# Premier ERP remediation — release review checklist

**State: NO GO for merge-to-deploy / production migration.** This is a review package, not approval. Do not copy or rename the seven experimental scripts into the canonical migration directory. No production DDL or DML has been authorized by this review.

## Scope and candidate acceptance

All paths below are under `scripts/db/candidates/` and end in `_NOT_FOR_PRODUCTION.sql`. The combined rehearsal order is pinned by `scripts/db/stage-erp-security-candidates.mjs`. Before promotion, obtain exact current function definitions, owners, ACLs, settings, policies, index and table metadata through the authorized read-only connection, compare with replay and staging, and independently review the full proposed forward and reversal SQL. Stop on any unrecognized drift.

| Candidate | Expected change | Remaining review before canonical migration | Reversal boundary |
| --- | --- | --- | --- |
| erp002_inventory_branch_guard | Deny missing/mismatched home branch on three inventory mutations | Validate current exact function signatures/body, delegated access policy, positive posting and replay | Restore reviewed prior full definitions/ACL; do not undo valid inventory movements |
| erp002_return_branch_guard | Move return branch validation before state/approval; fail closed | Validate refund wrapper and purchase return positive/partial/split flows; information leak and concurrency review | Restore reviewed prior full definitions only; use normal accounting reversals for committed business events |
| erp003_client_least_privilege | Remove client TRUNCATE/TRIGGER/REFERENCES; enable private RLS | Review actual grants including columns, inherited roles and owner/definer flows; no blanket GRANT | Restore only exact captured per-object grants and RLS flags if approved; never widen beyond prior state |
| erp004_raw_warehouse_projection | Synchronize touched raw warehouse projection under writer lock | Reconcile hosted kitchen body vs replay, validate full receipt/void/transfer/FIFO and direct writer paths; two known drift keys require separate reconciliation | Restore exact definitions; reconcile projections by signed movements under reviewed locks, never zero/delete stock |
| erp005_admin_bulk_delete_guard | Block legacy destructive paths on history and suspend demo seed | Product approval of broad restriction; race between first posting and bulk delete; safe floor-plan/isolated demo flow | Prefer keep destructive path disabled; reversal of guards requires explicit security/business decision; never restore deleted history by guessing |
| erp006_inventory_unit_recipe_raw_index | Add leading raw material FK btree index | Measure hosted lock/writes and existing coverage; choose safe index build strategy | Remove only newly created index if proven unnecessary; preserve constraints/existing indexes |
| erp006_rls_identity_initplan | Optimize stable identity calls in three SELECT policies | Compare exact deployed policies and auth.uid stability; tenant permission parity and EXPLAIN | Restore exact reviewed predicates; preserve all other policy attributes |

## Independent evidence and OpenAPI

- Existing hosted OpenAPI root denied both publishable and legacy anon keys; sentinel succeeds. Do not rotate more keys, grant service-role access, invoke business RPCs as probes or suppress 401.
- The review-only alternative collector `scripts/db/check-production-attestation.mjs` combines exact catalog signature/name and client grant checks with a fixed read-only API sentinel and hashes the contract. Execute only on a trusted machine with an existing authorized database connection; no DB URL or passwords in GitHub. Record exact reviewed source revision, command, timestamp and sanitized report. Do not treat a contract hash as authentication or release approval.
- Remaining coverage: hosted routes/schema cache, exact argument types/defaults, per-operation/column access, role and RLS behavior, frontend extraction completeness. Confirm these through an approved hosted metadata method or independently reviewed equivalent evidence plus representative staging API requests. Retain the existing strict parity gate until approved release policy changes.
- Require reviewers independent of implementation: database/security, inventory/finance, operations/release owner. Record decision and evidence references. No approval may be inferred from a green CI.

## Migration and release sequence

1. Freeze candidate scope; verify latest exact head CI (baseline, combined, browser) and no base drift. Re-run checks after revisions. Compare current hosted metadata and migrations with a disposable hosted-version staging clone; don't blindly promote text-patching rehearsals.
2. Generate new canonical forward migrations through the normal migration generation/review process only after definitions and policy decisions are approved. Generate exact reverse-definition/ACL/index plan from pre-change metadata, test on staging. Preserve history and signed negative stock. Do not include destructive data cleanup or automatic account approval.
3. Establish backup evidence: confirm provider backup/PITR coverage, retention and chosen recovery point; restore into a separate authorized isolated environment, verify schema and reconciled journals, stock, tenant scope and key workflows. Record actual RPO/RTO and restore outcome. CI transaction abort is NOT this restore test. Never restore over production as a rehearsal. Any new paid resource requires approval.
4. On isolated staging, replay migrations, test actual POS receipt/sale/refund/shift, concurrency, offline retries, warehouse receipt/void/FIFO, two-person accounting approval, role isolation, API contract and safe rollback. Record pre/post aggregates and any drift. Resolve known projection and accounting identity gaps or obtain explicit signed scope exception without changing historical evidence.
5. Review exact production deployment topology (including Pages and any separate Cloudflare release path). Confirm auto-deployment and migration order, backward compatibility with old/new UI, named pilot branch, monitoring baselines, maintenance window, owners and abort thresholds. Do not use a Pages or frontend rollback as database rollback.
6. Open review PR only when scope and evidence are assembled; require approvals and latest required checks. Merge/deploy only under explicit release decision. No automatic execution of candidates, AI agents or financial reconciliation.

## Stop and recovery rules

Abort before COMMIT on source drift, privilege changes beyond plan, failed checks, lock/statement timeout or unexpected financial/stock/scope difference. If already committed, stop further rollout and investigate; use reviewed forward correction or exact reverse schema changes only if safe for subsequent transactions. If recovery requires data restore, incident owner must assess post-restore-point business activity and decide how to reconcile without double posting. Do not delete negative stock, reassign historical journals, approve accounts or enable agents automatically.

## Evidence register (must be completed before release)

| Gate | Current state |
| --- | --- |
| Latest CI for exact revision | Passed on 24f8596 (run 48553882590); reverify any later revision |
| Combined transactional rollback | Passed on disposable CI; not post-COMMIT reversal |
| Hosted live-vs-replay schema diff | Hosted candidate anchor/ACL checks passed 2026-12-10; exact replay definition diff and independent review pending |
| Canonical migrations and post-commit reversal | Not generated/verified |
| Alternate API evidence | Fresh catalog evidence matches 233 RPCs / 62 relations; full live collector and independent policy approval pending |
| Backup restoration, RPO/RTO | Not demonstrated |
| Operational acceptance / reviewer signoff | Pending |
| Production merge/deploy/AI actions | Not authorized |

## 2026-12-10 — fresh read-only candidate preflight

- Reviewed revision `24f859664baf9b66e8bd7d9c65dd2b47ca0d6b7b`; [run 48553882590](https://github.com/Premieros/.com/actions/runs/48553882590) completed success: verify, baseline DB, combined seven-candidate DB, browser-smoke, and transactional metadata rollback rehearsal. Main baseline f20c9484273bb238a0ded93f1b85013687cc03f5; branch 43 ahead, 0 behind before this documentation update. This update requires checking the subsequent head CI.
- Canonical hosted project hvqlkapynjfjikqithvd, PostgreSQL 17.6; fresh management-connector SELECT metadata only at 13:30–13:31 UTC. 154 public tables, 825 registered migrations. No candidate SQL, DDL/DML, business RPC or customer data read.
- ERP-001: exact pinned API contract blob 14803b6edfaa11e0ae307aebad9b07c3890e7ab1. 233 named-input signatures / 62 relations; zero missing, denied or ambiguous callable signatures, zero missing or denied SELECT relations. Authenticated EXECUTE on all 233 signatures; anon on 21; authenticated SELECT on all 62 relations, anon table SELECT on none. This is PostgreSQL catalog evidence only; current sentinel not rerun, full alternative collector not executed, exact argument types/defaults, route/schema cache and authorization semantics still unverified. OpenAPI remains unverified and the strict gate remains mandatory.
- ERP-002: all three inventory old guard strings occur exactly once and BRANCH_MISMATCH anchors exist. Both return old guards and returned-state markers occur exactly once. Refund core is not client-executable. ERP-003: across public relations authenticated has effective TRUNCATE on 104, TRIGGER and REFERENCES on 109 each; anon zero for those privileges. Three target private tables have RLS off and zero client table/column grants in scope. These are metadata findings, not demonstrated exploitation.
- ERP-004: both explicit warehouse raw helpers have exact insertion anchors and reviewed lock expressions, no warehouse v2 projection reference, no anon/authenticated EXECUTE. Hosted kitchen helper has existing insert/update projection, matching lock and branch/warehouse/material scope anchors; preserve this hosted shape rather than blindly reapplying the replay repair. ERP-005: legacy delete and seed marker predicates match; broad business restriction and concurrent first posting race remain open. ERP-006: validated raw FK; three existing indexes, no leading raw_material_id btree; three policy predicates/roles/commands match candidate expectations after whitespace normalization; auth.uid() stable, zero-arg, UUID.
- Captured hosted definition fingerprints (MD5 of pg_get_functiondef, drift aid only; not cryptographic approval): add_inventory_batch 8aa1d60d4275aecc5c4a93936d4a2fa8; adjust_raw_stock 2074e025400bb77c5c6bdd2c48b76102; adjust_stock c1fb14090a9f562605803fe1795d3cb8; _process_refund_single_core 946cebe32dc007556999a720bd1c1c7f; process_purchase_return e29297ffe325b2141b3df00c3ba6dcb8; _raw_add a604719308b7ad66592aa9c4f37663b8; _raw_remove_fifo 876ac3c5709b589437a23bfeb4a0a7e1; consume_kitchen_raw_without_fifo_v1 f91e8b254d8da6b1a935be2a8546c0e9; admin_data_delete_section 69c148774f62eb6c29acf102c80a1d1c; admin_data_seed_all 7214e90230deea42a24719d658fbae50; auth.uid ea3b41bf29e2ad573067939329aa088e.
- Limitations: anchor checks and fingerprints do not prove complete hosted-vs-replay equivalence, effective inherited/column privileges across all objects, positive business flow or safe post-commit rollback. No full definitions retained in this document, no production credentials, no independent signoff, no new migration. Next: extract full reviewed definitions and normalized replay metadata securely, compare by stable identity (not OID), resolve differences and test forward/reversal on isolated hosted-version staging. Obtain backup restore and operational evidence. NO GO unchanged.
