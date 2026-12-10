# Premier OS — ERP remediation register / سجل خطة الإصلاحات

**Opened:** 2026-12-09  
**Repository:** Premieros/.com  
**Development branch:** develop/erp-remediation-2026-12-09  
**Audited production revision:** f20c9484273bb238a0ded93f1b85013687cc03f5  
**Canonical Supabase project:** hvqlkapynjfjikqithvd  
**Status:** IN PROGRESS — ERP-001 started on development branch; production unchanged.

## 1. Purpose and operating rules

تثبيت النظام الحالي تدريجيًا قبل إضافة مزيد من الخصائص أو AI Agents. لا إعادة بناء شاملة، ولا حذف للجداول أو البيانات لمجرد وجود بنية قديمة وجديدة. Preserve existing business behavior, fiscal history, tenant isolation, and offline POS compatibility.

- Use this branch for reviewed, incremental changes; never bypass the production parity gate.
- Start with read-only evidence, then reproduce on disposable PostgreSQL / a separately authorized staging environment. Do not use production as a test fixture.
- For each task: record evidence, proposed change, migration (if needed), affected RPCs/clients, tests, risk, rollback/forward-repair plan, PR/commit, and verification results.
- No production migrations, credential changes, deletions, deployments, or main merges without an explicit release decision. Never record keys, tokens, or personal/customer records here.
- Do not assume an advisor finding is an exploitable vulnerability or an unused index is safe to remove.
- States: OPEN / IN PROGRESS / BLOCKED / VERIFIED / DEFERRED. VERIFIED requires evidence and acceptance criteria, not just a code commit.

## 2. Baseline evidence (2026-12-09)

| Area | Observed baseline |
|---|---|
| Deployment | Cloudflare Pages premieros production deployment 8fc501cb-b070-4692-9b1a-f43ee11a4235 succeeded at 11:43 UTC; revision matched main when audited |
| CI | Verify main succeeded: lint, application/test typechecks, unit tests, build, disposable DB integration and RLS tests, Playwright smoke |
| Deployment gate | GitHub Pages production-parity job failed at 10:32 UTC; four RPCs subsequently found in PostgreSQL, authenticated EXECUTE granted; API parity not rerun |
| Database schema | 154 public + 27 private + 14 qr_private = 195 application tables in these schemas; public RLS 154/154, private 24/27, qr_private 14/14 |
| FK integrity | 524 foreign keys across public/private/qr_private, all validated |
| Live data (exact counts at audit) | 10 organizations, 14 branches, 15 warehouses, 2,178 items, 1,018 products, 1,121 raw materials, 517 recipes, 368 sales, 61 purchases, 480 inventory ledger rows, 741 journal entries, 1,495 journal lines |
| Data checks | 0 branch mismatches in checked sale/product, purchase/product, purchase/raw, recipe/raw, journal/account and sale/customer joins; 741 journal entries had status POSTED, all balanced at 0.005 tolerance and at least two lines |
| Schema evolution | Supabase migration history reported 825 entries |
| Security Advisor | 309 authenticated and 5 anonymous SECURITY DEFINER executable findings; 64 RLS-enabled/no-policy findings; leaked password protection disabled |
| Performance Advisor | 188 unindexed FK findings; 19 auth RLS initplan findings; 82 multiple permissive policy findings; 288 unused index findings |

Sources:
- [Audited revision](https://github.com/Premieros/.com/commit/f20c9484273bb238a0ded93f1b85013687cc03f5)
- [Verify main](https://github.com/Premieros/.com/actions/runs/48281608706)
- [Failed GitHub Pages parity gate](https://github.com/Premieros/.com/actions/runs/48281608456)
- [Database identity lock](https://github.com/Premieros/.com/blob/f20c9484273bb238a0ded93f1b85013687cc03f5/scripts/db/verify-database-identity.js)
- [Supabase security advisor](https://supabase.com/dashboard/project/hvqlkapynjfjikqithvd/advisors/security)
- [Supabase performance advisor](https://supabase.com/dashboard/project/hvqlkapynjfjikqithvd/advisors/performance)

Limitations: metadata, selected source files, existing CI results and read-only SQL were reviewed; no full source audit, live authenticated UI test, exhaustive RPC authorization test, workload benchmark or fresh production API parity run was performed. Counts are snapshots, not guarantees. Branch mismatches were checked only for specified joins; accounting balance alone does not establish correct recognition or valuation.

## 3. Prioritized backlog

| ID | Priority | Status | Workstream | Depends on |
|---|---|---|---|---|
| ERP-001 | P0 | IN PROGRESS | Production API parity and release gate | — |
| ERP-002 | P0 | IN PROGRESS | RPC authorization and organization/branch isolation | ERP-001 baseline |
| ERP-003 | P0 | IN PROGRESS | RLS/grants and authentication hardening | ERP-002 inventory |
| ERP-004 | P1 | IN PROGRESS | Inventory and FIFO/COGS reconciliation | ERP-001, ERP-002 |
| ERP-005 | P1 | IN PROGRESS | Financial posting and historical deletion safety | ERP-002, coordinate ERP-004 |
| ERP-006 | P1 | IN PROGRESS | Performance: indexes and RLS | ERP-002, ERP-003 |
| ERP-007 | P2 | IN PROGRESS | Canonical data ownership and legacy compatibility | ERP-004, ERP-005 |
| ERP-008 | P3 | DEFERRED | AI agents with constrained capabilities | ERP-001–007 acceptance |

### ERP-001 — Production contract and deployment (P0)

Observed: GitHub Pages parity check failed for:
- `create_barcode_product_batch(p_branch_id, p_category_id, p_rows)`
- `get_kitchen_display_queue(p_branch_id, p_station)`
- `get_pos_catalog_changes(p_after_revision, p_branch_id)`
- `get_sales_by_employee_report(p_branch_ids, p_cashier_id, p_customer_id, p_from, p_order_type, p_payment_method, p_status, p_table_id, p_to, p_warehouse_id)`

All four names and named arguments were later found in public PostgreSQL metadata with authenticated EXECUTE. Relevant migrations reported: 20261209104522 kitchen_display_queue_context; 20261209104653 pos_catalog_changes; 20261209104654 sales_employee_report_grouped; 20261209104701 create_barcode_product_batch. Their existence does not establish PostgREST visibility or runtime compatibility; migration/deployment timing is a hypothesis.

- [ ] Read the parity script and deployment workflows; compare required RPC contracts, grants, schema exposure, overloads and migration manifests.
- [ ] Re-run the existing non-mutating production parity checker with authorized configuration; confirm it cannot write business data before execution.
- [ ] Verify affected client call sites and role-specific access with isolated integration fixtures; check PostgREST schema cache if necessary.
- [ ] Enforce the same parity gate before publishing via every active release path (Cloudflare, GitHub Pages, Vercel if applicable); document deployment sequence and failure handling.

Acceptance: full parity check green with retained logs; four RPC contracts verified; build, integration, security and smoke green; no deployment permitted on failed gate. If failure persists, keep release blocked and diagnose before retry. Rollback: revert workflow changes independently; use previously compatible artifact only after verifying DB compatibility.

### ERP-002 — SECURITY DEFINER / permission-first access (P0)

Observed: 309 authenticated and 5 anon executable SECURITY DEFINER findings. Sampled activate_subscription checks super-admin; add_inventory_batch checks permission/warehouse/branch; branch_website_links_public returns selected public fields for active branch/org. These examples do not prove all paths safe.

- [ ] Inventory RPCs by signature, grants, owner, search_path, caller, side effects, and tenant/branch scope.
- [ ] Prioritize money, refunds, inventory, subscriptions, admin, deletion, public QR and website endpoints. Review nested helper functions and dynamic SQL.
- [ ] Verify explicit authenticated identity, capability and organization/branch checks; distinguish super-admin from branch roles and handle null/missing membership fail-closed.
- [ ] Restrict EXECUTE for internal routines or move to non-exposed schema where compatible; retain intentionally public read-only endpoints with minimized response. Prefer invoker where suitable; avoid blanket privilege revocation.
- [ ] Add negative cross-tenant/cross-branch and anonymous tests, plus allowed-role regression coverage.

Acceptance: each flagged callable function classified as justified or remediated; no unauthorized read/write in tested role matrix; public endpoints limited to intended data; all existing permitted flows still work. Rollback: restore narrowly scoped prior grants/function definitions through reviewed migration only after security impact assessment.

### ERP-003 — RLS / grants / password controls (P0)

- [ ] Classify 64 no-policy findings by schema, API exposure, grants and intended access; check 3 private tables without RLS. No-policy may be intentional deny-by-default.
- [ ] Check exposed views, table/column privileges, auth membership and storage policies; ensure tenant predicates on SELECT/INSERT/UPDATE/DELETE, including WITH CHECK.
- [ ] Verify password-protection availability/configuration; enable leaked-password screening with authorization if supported, test login/password change.
- [ ] Record justified exceptions and policy ownership.

Acceptance: exposed data protected by least privilege; internal objects inaccessible to unauthorized roles; cross-tenant isolation tests green; password protection enabled or documented approved constraint. Rollback: staged policy changes with regression tests, no broad access as workaround.

### ERP-004 — Inventory, BOM, FIFO and COGS (P1)

Observed multiple layers: products/raw_materials/items; inventory/inventory_batches/inventory_ledger; raw_material_inventory/raw_material_batches; inventory_units/inventory_unit_batches; private.raw_warehouse_balances_v2. At audit: inventory 1, inventory_batches 1, raw_material_inventory 15, raw_material_batches 61, inventory_units 39, inventory_unit_batches 37, private.raw_warehouse_balances_v2 14. Counts alone do not prove drift.

- [ ] Trace write/read paths and identify authoritative balance, batches, ledger, raw/unit/product valuation per branch/warehouse.
- [ ] Reconcile opening + receipts + production + transfers - sales - waste +/- returns/adjustments to closing, including unit conversions, backdated events, negative stock/debt settlements and FIFO allocation.
- [ ] Trace recipes/yield/wastage/modifiers, production and sale COGS snapshots, partial receipts, returns/reversals, transfer receipt and offline replay idempotency.
- [ ] Test concurrent sales/stock deductions, duplicate events, rollback of partial failures, cross-branch constraints and accounting integration.
- [ ] Record actual discrepancies with anonymized counts; propose a dry-run repair plan before any data rewrite.

Acceptance: defined authoritative sources; reconciled quantities and valuation within documented tolerances; no double stock deduction or COGS posting on replay; atomic transactions; fixture tests for partial returns, transfers, production and FIFO. Rollback: preserve original ledger, use compensating events and verified recovery plan; never silently overwrite history.

### ERP-005 — Accounting and historical record retention (P1)

Observed 741 balanced POSTED journal entries. FK cascades from branches to sales and journal_entries and from journal entries to lines require deletion-path review.

- [ ] Trace sale/purchase/payment/refund/transfer/production/waste to journal entries and treasury, ensure reference, posting date, period lock, branch and idempotency.
- [ ] Inspect actual deletion RPCs, triggers, grants, retention rules and organization deletion jobs. Distinguish archive/deactivate from approved irreversible removal.
- [ ] Ensure posted history protected against accidental deletion/mutation; use reversal/adjusting entries for corrections where required.
- [ ] Reconcile sales/purchases and receivables/payables, inventory valuation, cash and trial balance with test scenarios.

Acceptance: posting and reversal invariants; no unauthorized financial history deletion; closed-period controls; per-branch balanced journals and end-to-end reconciliation. Rollback: controlled corrective entries and recoverable schema changes; verified backup/PITR availability before any authorized production data change.

### ERP-006 — Database performance (P1)

- [ ] Refresh advisors; rank 188 unindexed FK findings by actual query plans, joins, delete/update paths, row counts and write costs.
- [ ] Review 19 auth initplan and 82 multiple permissive policy findings; preserve authorization semantics when optimizing.
- [ ] Review 288 unused indexes against stats reset time, representative workload, uniqueness/constraints and rare operational queries; do not bulk-drop.
- [ ] Baseline representative POS catalog, checkout, stock, kitchen and sales-report queries with safe EXPLAIN and staging workload; measure p50/p95 and write overhead before/after.
- [ ] Add or change indexes in reviewed migrations with lock/time/disk impact assessment.

Acceptance: evidence of improvement against agreed baseline without regression or authorization changes; no unnecessary overlapping indexes; load and RLS tests green. Rollback: targeted reverse migration for each index/policy change.

### ERP-007 — Canonical sources and legacy compatibility (P2)

- [ ] Map ownership of item master, UOM, stock position, cost, recipe, sale and journal data and legacy/v2 adapters.
- [ ] Inspect item_sites and private legacy link/outbox structures; define stable identifiers, branch scope and transition invariants.
- [ ] Eliminate duplicate writes only after verified reconciliation and compatibility; use staged migration with read/dual-write monitoring where necessary.
- [ ] Update documentation and generated frontend API contracts.

Acceptance: documented source of truth per domain, consistent reads, no duplicate posting/stock movement, existing reports/offline clients remain compatible. Rollback: preserve compatibility during transition; no irreversible drops without separately approved evidence.

### ERP-008 — AI agents readiness (P3, deferred)

- [ ] Define read-only reporting first, tenant-scoped service capabilities, audit events and user approval for consequential actions.
- [ ] No direct unrestricted SQL or service-role key in a client/agent; allowlisted tools with validated inputs, rate limits and idempotency.
- [ ] Test prompt injection, cross-tenant access, privilege escalation and action approvals.

Acceptance: all prerequisite workstreams accepted or explicitly risk-approved; scoped agent tools, traceability and negative tests. Start read-only before enabling writes.

## 4. Execution and release checklist

- [ ] Capture current branch/head, schema/migration and advisor baselines.
- [ ] Resolve ERP-001, then ERP-002/003 before expanding privileged features.
- [ ] Validate ERP-004/005 with isolated business fixtures.
- [ ] Optimize ERP-006 based on measured workload, then complete ERP-007.
- [ ] Run repository commands: npm run verify; npm run verify:full (requires isolated test DB configuration); existing CI browser smoke and production parity checks.
- [ ] Review migration dependencies, backwards compatibility, recovery/rollback and release checklist.
- [ ] Obtain explicit release authorization, then verify after any separately authorized deployment.

## 5. Progress log

| Date | Event | Result |
|---|---|---|
| 2026-12-09 | Read-only GitHub, Cloudflare and Supabase audit | Baseline captured; findings above |
| 2026-12-09 | Created development remediation register | Plan documented; implementation not started |

For every update append: date / task ID / owner or reviewer / state / commit or PR / migration version / evidence / remaining risk / next action. Keep historical entries rather than rewriting prior results.
| 2026-12-09 | ERP-001: read-only contract catalog verification and gate review | 237/237 exact named RPC signatures; 62/62 relations; 234/237 executable by authenticated or anon. Three denied: bootstrap_initial_super_admin, delete_demo_data, seed_demo_data. No grant changes. Existing checker POSTs nulls to business RPCs and accepts generic 400/401/403/5xx as present: unsafe and insufficient. Do not run it against production until replaced. Kitchen sentinel verified STABLE and catalog-only by definition. Full PostgREST visibility and release paths remain unverified. |
| 2026-12-09 | ERP-001: implement metadata-only preflight | Added scripts/db/check-production-catalog.mjs (7252ce7) and fixture tests (91449ec); five pure classification assertions passed in tool runtime. Extracted the actual new catalog SQL and ran it read-only through Supabase: 237 signatures, zero missing, zero ambiguous callable overloads, zero missing relations, three denied RPCs listed above. Added CI test and branch trigger (27850d5). Full Node test suite and fresh authenticated PostgREST parity are not yet verified; release remains blocked by plan. Existing deploy checker is not replaced or executed. No production mutations or deployments. |
| 2026-12-09 | ERP-001: CI and restricted RPC review | Run [48313550973](https://github.com/Premieros/.com/actions/runs/48313550973): verify job passed lint, typecheck, unit tests, catalog preflight tests, build. DB/browser jobs not complete at inspection. Live function definitions and ACLs confirmed three restricted operations are server-only (postgres/service_role); do not broaden grants. Found legacy direct browser wrappers in src/api/domains/admin.ts; reviewed auth/admin screens and demo seeder, current AdminDataManagementPanel uses admin_data_delete_section/admin_data_seed_all instead. Plan to preserve legacy wrapper types but deny locally, remove these direct RPC calls from frontend contract, and add safe metadata-based API gate. |

### ERP-001 implementation notes — 2026-12-09

Safe preflight command (authorized operator with a TLS-verified database connection supplied through environment, never commit credentials):

```sh
SUPABASE_PROJECT_REF=hvqlkapynjfjikqithvd node scripts/db/check-production-catalog.mjs --confirm-project=hvqlkapynjfjikqithvd
node --test scripts/db/check-production-catalog.test.mjs
```

Set SUPABASE_DB_URL securely before the first command. Preflight reads only pg_catalog metadata in a READ ONLY transaction, rolls back, checks exact named input sets and role EXECUTE grants, and distinguishes missing/denied/ambiguous signatures. Exit 2 means review required (not a release certification). No grant restoration for the three denied functions until legacy callers and intentional restrictions are reviewed. Next: verify the Node tests in CI, trace restricted functions' frontend reachability, design non-mutating PostgREST route/contract verification with role-aware evidence, then replace the old parity gate and wire all active release paths. Do not run old POST probe or publish on metadata evidence alone.


### ERP-001 follow-up — safe PostgREST gate and restricted browser APIs

- Commit [dd7a12a](https://github.com/Premieros/.com/commit/dd7a12af55940ed60f7e9264e55b7be2e22436e0): preserved three legacy method signatures but return PERMISSION_DENIED locally, no browser RPC invocation; removed corresponding three entries from generated contract. No database grant changes. Source inspection was targeted, not exhaustive; integration/type checks must verify callers.
- Replaced unsafe POST-based production checker with GET of OpenAPI metadata and the previously inspected STABLE catalog-only kitchen sentinel. Strict exact named request properties; HTTP failures, absent routes, unsupported metadata and a non-true sentinel fail closed. Optional authenticated metadata token for the main-only deployment job; no service-role key allowed. Metadata is not authorization proof. The current contract generator omits some inline/no-argument calls; full frontend coverage remains a separate open item.
- GitHub Pages build is main-only even on manual dispatch. Production credentials and release are unchanged. Cloudflare/Vercel/Netlify release parity still needs review.
- Rechecked the committed 234-RPC contract with read-only SQL: 234 present and executable by at least one app role, 0 missing/denied/ambiguous, 62 relations present, and 0 of the three server-only RPCs executable by anon/authenticated. This is catalog evidence only, not a fresh HTTP parity pass.
- Prior run 48313550973: verify and isolated DB jobs passed; browser-smoke cancelled (not a pass). New run [48315204732](https://github.com/Premieros/.com/actions/runs/48315204732) was pending at observation; do not claim new code verified until final results.
- Added branch-only read-only API metadata workflow using existing publishable browser key, no session or service-role credential, no deployment. It may fail if anonymous OpenAPI does not expose authenticated routes; that is a verification limitation, not evidence that PostgreSQL functions are absent. If so, require separately authorized least-privileged authenticated metadata evidence before closing ERP-001.

Status: IN PROGRESS. Next: review branch CI and live metadata workflow, resolve metadata visibility and full contract extraction, then review remaining release paths. No production DB mutation, migration or main merge performed.

- Live anonymous API metadata workflow [48315592267](https://github.com/Premieros/.com/actions/runs/48315592267) completed FAILURE with METADATA_HTTP_FAILURE; identity step succeeded, no business writes or deployment. Existing error did not distinguish root metadata from sentinel. Follow-up adds allowlisted stage + HTTP status diagnostics and regression assertion; rerun required. Do not treat failed metadata access as missing PostgreSQL objects or restore restricted privileges. ERP-001 remains IN PROGRESS.

### ERP-001 — follow-up on HTTP 401

- [Run 48315761140](https://github.com/Premieros/.com/actions/runs/48315761140) failed with METADATA_HTTP_FAILURE:ANON_OPENAPI:401 at 13:45:06 UTC. Supabase edge logs independently confirm GET /rest/v1/ returned 401 at that time. The configured publishable key exactly matched an active project key; the project also has an active legacy anon key. No keys or token values recorded. No pgrst settings were present in the queried role-level configuration for anon/authenticated/authenticator; this does not establish hosted gateway settings. Exact reason for 401 still unverified.
- Added independent GET-only OpenAPI and kitchen-sentinel diagnostics, reporting fixed stage, HTTP status and sentinel boolean (no credentials or response body). This distinguishes metadata access denial from general API denial. Added two mocked tests; diagnostic output is not release evidence and the existing strict gate remains mandatory. No key rotation, grant change, deployment or production write.
- Next: inspect diagnostic run. If root remains inaccessible, use separately authorized least-privilege metadata access or a reviewed alternative contract check; do not mark the gate passed or expose restricted RPCs to fix a red check.

- Diagnostic run [48316493636](https://github.com/Premieros/.com/actions/runs/48316493636), 13:49:04 UTC: ANON_OPENAPI returned HTTP 401; KITCHEN_SENTINEL returned HTTP 200 and contract_true=true using the same active publishable key. The failure is isolated to anonymous OpenAPI metadata access, not general REST reachability or the kitchen sentinel. The strict parity gate correctly remains failed. Hosted root authorization/configuration reason not established. Stop repeating anonymous root probes; next verify authorized metadata using a least-privileged authenticated session if available, or design an independently reviewed read-only schema-contract attestation. Do not use service-role credentials or relax production permissions. Prior verify run 48315761395 passed generated-contract check, lint, application and test typechecks; unit step cancelled by a newer run. New CI not certified yet. No production changes.

### ERP-001 — regression suite correction

- [Verify main run 48316597837](https://github.com/Premieros/.com/actions/runs/48316597837) completed with 826 passed / 2 failed (828 unit tests). Both failures were tests/unit/production-parity-probe.test.ts, static string assertions for the retired table-query probe. Lint, contract generation and both typechecks succeeded; DB/browser jobs skipped. Replaced these legacy assertions with mocked behavior checks for no business row/RPC calls, strict HTTP failure handling and missing relation metadata; no business integrity tests removed.
- Fixed an additional blocker in optional authenticated metadata mode: previous implementation aborted on anonymous root 401 before using a configured authenticated session. Now attempts authenticated metadata only if a session is explicitly supplied and the anonymous root returns 401/403; reports anonymous visibility unverified and still requires exact contract metadata and true sentinel. Transport errors, 400/5xx, authenticated denial and missing metadata remain failures. Added regression tests. No authenticated session configured or tested live here; actual anonymous parity remains blocked. No production changes, main merge, credential or permission changes. New CI required.

### ERP-001 verified CI / ERP-002 initial inventory authorization candidate

- [Verify main 48317588025](https://github.com/Premieros/.com/actions/runs/48317588025): all three jobs succeeded (unit, lint, typecheck, build, isolated migration and integration/security/RLS, browser smoke). [Live metadata 48317588094](https://github.com/Premieros/.com/actions/runs/48317588094) still failed. ERP-001 stays IN PROGRESS; do not keep repeating the anonymous OpenAPI request. Obtain a least-privileged authenticated session or separately review an alternative contract attestation; no credential or production config changes authorized.
- ERP-002 initial catalog inventory: 310 distinct public SECURITY DEFINER functions callable by anon or authenticated (309 authenticated, five anon, four overlap); all have an explicit search_path. Anonymous five: branch_website_links_public, branch_website_photos_public, branch_website_theme_public, bunker_demo_menu_preview (STABLE), register_trial_tenant (VOLATILE). Public endpoints require separate data minimization and registration abuse review; no confirmed vulnerability inferred from grants alone.
- Read live definitions of add_inventory_batch, adjust_raw_stock, adjust_stock, can_permission, is_pos_admin, get_branch_id, user_may_access_branch, selected POS read/admin routines. Three inventory mutators skip their home-branch comparison when user.branch_id is NULL. users.branch_id is nullable, can_permission can grant a role capability independently of branch, and current production snapshot has zero active non-super-admin users with null branch. This is a latent fail-open condition, not evidence of a current unauthorized mutation. Current semantics explicitly home-branch-only for non-super-admin; no widening to delegated branches without business decision. get_kitchen_display_queue/get_pos_catalog_changes already use a scoped helper; admin_data_delete_section and admin_data_seed_all require super-admin and will be reviewed for financial history / seed integrity separately.
- Added guarded SQL candidate scripts/db/candidates/erp002_inventory_branch_guard_NOT_FOR_PRODUCTION.sql and rollback-only integration test. Candidate changes only the three branch predicates, aborts on unexpected definition drift, preserves ACLs, and is outside canonical migrations. Test runs only on disposable local CI, validates branchless and foreign-branch denial, missing capability, same-branch no-op and unchanged ledger/journal/stock after rejected calls. CI pending; no production schema change or release. If candidate validated, review full allowed flows and create a canonical migration through normal CLI process with rollback evidence and explicit production authorization.

### ERP-002 — verified inventory candidate and return authorization candidate

- [Run 48321301134](https://github.com/Premieros/.com/actions/runs/48321301134) completed successfully on 88b21ad: verify, db and browser-smoke jobs passed. Actual DB job log includes erp002-inventory-branch-guard-candidate.test.ts (1 passed), all 71 integration files / 182 tests passed. The inventory candidate is verified on disposable PostgreSQL only; full positive stock-writing scenarios and production deployment are not authorized. ERP-002 stays IN PROGRESS.
- Reviewed live definitions/entry checks of process_sale, process_purchase, process_refund plus its private-by-ACL core, process_purchase_return, receive_payment, pay_supplier, create/approve/reject warehouse transfer, post_manual_journal and activate_subscription. Most use explicit role capability and branch checks (review of entry checks, not certification of all nested calls). Refund core and purchase return contain the same NULL home-branch fail-open predicate; branch checks also follow status checks, and refund approval checks precede branch isolation. Core is not directly executable by anon/authenticated. Existing live snapshot has no active non-super-admin branchless accounts; no evidence of actual unauthorized changes.
- Added scripts/db/candidates/erp002_return_branch_guard_NOT_FOR_PRODUCTION.sql and isolated integration test. Candidate preserves home-branch-only semantics, requires known identity and document branch, moves branch guard before returned/status and approval checks, keeps existing permissions, and aborts on unexpected exact source drift. Test exercises public refund and purchase-return paths as authenticated with synthetic branchless, foreign, no-capability and approval-requester accounts, authorized same-branch validation, ACL preservation, unchanged counters/ledger/journals. Does not yet establish full valid refund/return posting under the candidate or split-tender concurrency; these remain follow-ups. Not canonical migration; no production writes. Next: verify candidate CI and consider a combined reviewed migration using the normal migration generation process. ERP-001 still blocked on authenticated OpenAPI evidence or separately reviewed alternative; no repeated anonymous root probe.

### ERP-002 verified returns / ERP-003 initial RLS and least-privilege audit

- [Run 48325245775](https://github.com/Premieros/.com/actions/runs/48325245775) completed successfully on 9954ec5; verify, db and browser-smoke passed. Actual DB job log shows erp002-return-branch-guard-candidate.test.ts passed (1 test), with 72 integration files and 183 tests passing. Both ERP-002 candidates now verified for their isolated negative scenarios. Positive business writes under both candidates and a reviewed canonical migration/release are still open. ERP-002 remains IN PROGRESS; ERP-001 remains blocked on authenticated OpenAPI or reviewed alternative.
- Read-only ERP-003 catalog audit: public 154/154 tables RLS enabled (26 no policies); private 24/27 RLS enabled (27 no policies); qr_private 14/14 RLS enabled (14 no policies). Across these schemas 64 RLS-enabled no-policy tables have no anon/authenticated table grants. Three private tables with RLS disabled: financial_visibility_settings, pos_partial_transfer_context, pos_partial_transfer_control; owner postgres, no client table/column grants. private schema USAGE granted to authenticated; qr_private USAGE granted to both client roles; this is not table access or proof of Data API exposure. All eight public views use security_invoker=true; five read-only views retain unnecessary write grants, and units is updatable; do not revoke normal DML from units or assume view writes are reachable. No anon table grants found in these schemas. Column-level privileges beyond the three private tables, storage and Auth password policy review remain open.
- Effective SQL privileges on public base tables: authenticated has TRUNCATE on 98, TRIGGER and REFERENCES on 103 each; none of these privileges granted to anon on these tables. Direct ACL audit including views: authenticated TRUNCATE 104, TRIGGER/REFERENCES 109 each. No such direct PUBLIC grants in scope. RLS does not govern TRUNCATE/REFERENCES; PostgREST exposure of destructive SQL is not established. These are unnecessary SQL capabilities, not evidence of a successful exploit.
- Added ERP-003 least-privilege candidate in scripts/db/candidates/erp003_client_least_privilege_NOT_FOR_PRODUCTION.sql and rollback-only CI integration test. Candidate revokes only TRUNCATE/TRIGGER/REFERENCES on public relations from client roles; enables RLS (not FORCE) on the three private tables; does not change normal CRUD, existing policy definitions, default privileges or server grants. Test compares effective row/column CRUD and server ACLs, checks no remaining client table-level capabilities, confirms private RLS and actual denied TRUNCATE on a synthetic table only. CI pending. No production SQL mutation, main merge or deployment. Next: verify candidate, then stage full business integration under candidate and review column-level REFERENCES, schema/default privileges, no-policy intentional boundaries and storage/auth.

- ERP-003 status set IN PROGRESS. Candidate commit 23f8e74; original CI [48340292950](https://github.com/Premieros/.com/actions/runs/48340292950) queued at inspection; this documentation-only commit may supersede that run. Verify the latest branch run before declaring success.

### ERP-003 verified individual candidate / combined security rehearsal

- [Run 48340379526](https://github.com/Premieros/.com/actions/runs/48340379526) passed verify, DB and browser jobs on 82b4a4b. Actual integration log shows erp003-client-least-privilege-candidate.test.ts passed (1 test); 73 integration files / 184 tests passed. This verifies the individual rollback-only candidate, not normal business workflows with all candidates permanently staged together. ERP-002/003 remain IN PROGRESS.
- Added stage-erp-security-candidates.mjs with fixed three-file allowlist, exact disposable CI PostgreSQL URL, explicit GitHub Actions/CI opt-in and single atomic transaction; no caller-provided SQL path. Added mocked guard/atomicity tests. Development-branch DB matrix now provisions independent fresh PostgreSQL services for baseline and combined ERP-security candidates. Baseline runs the entire integration suite including all three self-installing candidate tests; combined job stages all three candidates and reruns the existing business regression suite excluding only those three self-installing tests (to avoid duplicate patching). Distinct log artifacts; browser job depends on both DB variants. Main/PR baseline remains unchanged by matrix selection. No canonical migrations, production SQL or deployment. New CI pending; positive business workflows under combined candidates are not yet verified. ERP-001 live metadata remains blocked; no repeated anonymous root probes.

### 2026-12-10 — combined ERP security rehearsal verified; ERP-004 inventory preflight

- [Run 48343171787](https://github.com/Premieros/.com/actions/runs/48343171787) passed all four jobs on f159580. DB baseline: 73 files/184 tests passed; combined ERP-002/003 schema: stage step confirmed all three candidates installed, 70 files/181 business regression tests passed (three self-installing tests intentionally excluded in this variant only). Browser smoke and verify passed. Candidates are tested together on disposable CI, not approved or applied to production. ERP-002/003 remain IN PROGRESS for remaining review, canonical migration and release.
- ERP-004 read-only production preflight: finished product warehouse totals vs batches 1 key/0 quantity mismatches; raw branch cache vs signed batches 15 keys/0 mismatches; raw warehouse v2 cache vs signed batches 15 keys/2 mismatches (one missing cache key). One key has batch sum 0 vs cached -6; associated signed batches and ledger show two kitchen sends totaling -7 and two voids totaling +7; cache timestamp Dec 1 precedes later batch Dec 7. Other key has purchase batch +5 and matching purchase ledger +5 but no v2 cache row. This supports stale/missing staged projection, not automatic evidence of stock loss. No real business IDs or row-level customer data recorded.
- Batch counts: finished 1 (0 negative), raw 61 (57 negative), inventory units 37 (37 negative); no missing warehouse IDs or negative unit costs in these batches. Signed non-FIFO movement rows are intentional in current kitchen/raw paths; do not delete or zero negative rows. Physical stock reconciliation remains a business-data task.
- Reviewed live raw movement code: apply_unified_raw_movement_v1 takes per-material/branch lock, reads signed batches, writes batch/ledger/warehouse cache/branch cache/audit; consume_kitchen_raw_without_fifo_v1 also uses signed batches and synchronizes both projections; apply_raw_warehouse_delta_v2 is staged and checks drift and explicit cutover flag before writes. Further inspect receipt/void writer chains and concurrency before choosing one authoritative writer. No repair or cutover performed.
- Updated scripts/readiness/audit-production.mjs to use full joins (including batch-only keys), warehouse-level raw and finished comparisons, staged cache mismatch/missing-key review flags, manufactured signed-batch review flag, case-insensitive posted status and repeatable-read read-only snapshot. Null/missing counts fail closed. Exact new inventory SELECT executed on live Supabase read-only and returned {"negatives":13,"raw_batch_balance_mismatches":0,"negative_balance_batch_disagreements":0,"raw_warehouse_balance_mismatches":2,"raw_warehouse_missing_cache_keys":1,"finished_warehouse_balance_mismatches":0,"negative_raw_batches":57,"negative_unit_batches":37,"unsettled_fifo_debts":0}. Added five classifier/query regression tests. Raw warehouse drift is REVIEW_REQUIRED, finished/raw branch stock mismatch is BLOCKER; neither is authorization to deploy or mutate stock. CI pending; full audit CLI not executed against production here. ERP-001 OpenAPI remains blocked; no changes to production/main. Next: trace all receipt/void paths, design transaction-safe reconciliation and test on isolated CI before any authorized repair.

### ERP-004 — legacy raw writer projection candidate

- [Run 48486603337](https://github.com/Premieros/.com/actions/runs/48486603337) succeeded on a9eafc7: all four jobs passed; actual verify log confirms all five new readiness tests passed (13 readiness tests total). The read-only detection is verified, not a production repair.
- Read live definitions: receive_purchase_order normalizes receipt UOM then calls explicit warehouse-aware public._raw_add; _restore_kitchen_snapshot_raws uses the same overload to restore raw quantities and snapshot costs. Both _raw_add and explicit _raw_remove_fifo update batches, inventory_ledger and branch cache under the existing per-material/branch advisory lock, but omit private.raw_warehouse_balances_v2. This explains the two observed stale/missing staged projection keys; the specific historical calls are inferred from ledger and code, not a captured execution trace. _raw_fifo_settle_receipt processes receipt warehouse debts; transfer correction helper, invoice edits, admin seed/delete, direct grants and other writers remain to review.
- Added ERP-004 candidate (outside canonical migrations): guard exact function marker, existing lock, restricted client ACLs and unexpected projection drift; synchronize touched warehouse from signed batch sum after existing branch cache update, without changing batch/ledger/cost logic or grants. Includes isolated test for two warehouses, receipt, kitchen consume/restore helper path, FIFO removal, branch aggregate, ledger and ACL preservation. Test invokes the internal helpers as migration owner with synthetic user context, not full public purchase/void RPCs; full workflow and concurrency tests are still needed. No production writes or existing-balance repair; no cutover to v2. Candidate CI pending.

### ERP-004 — failed integration run and kitchen replay drift correction

- [Run 48489566921](https://github.com/Premieros/.com/actions/runs/48489566921): verify passed, both DB jobs failed on the new ERP-004 integration assertion at line 49; baseline 184 pass/1 fail, security schema 181 pass/1 fail; browser skipped. After purchase +5 and kitchen send -2, batch and ledger quantity were 3 but staged projection stayed 5. Receipt assertions had passed; later reversal/FIFO assertions were not reached. No release approval.
- Inspected committed migration supabase/migrations/20261023214500_kitchen_stock_precision_guard.sql. Its kitchen helper has signed batch/ledger/branch cache writes but no warehouse v2 projection sync, unlike the previously inspected hosted function definition, which initializes and updates the projection. This is concrete source/live-definition divergence (exact history of production changes not established). Do not rewrite old migration or weaken expected quantities.
- Extended ERP-004 candidate with a guarded correction for the older kitchen helper shape: preserve existing material/branch advisory lock and duplicate-event protection, verify private function client EXECUTE remains denied, synchronize only the touched warehouse after ledger insertion from signed batch sum. Preserve the previously reviewed already-synchronized shape; reject unfamiliar definitions. Added kitchen ACL comparison and duplicate-event denial/unchanged stock assertions. New CI required; no production SQL, data repair, or main merge. Next: if green, check receipt/reversal/FIFO and remaining writers together; track live-vs-replayed definition drift in ERP-001.

### ERP-004 — kitchen projection regression verified; combined ERP rehearsal and stale/missing recovery fixtures

- [Run 48490779516](https://github.com/Premieros/.com/actions/runs/48490779516) passed all four jobs on 8abe29f. Actual DB logs confirm ERP-004 test passed in both variants: baseline 74 files/185 tests, security-staged 71 files/182 tests. All receipt/consume/duplicate/reversal/FIFO assertions now run and pass on disposable PostgreSQL. This confirms the guarded replay correction; no production cutover or repair.
- Live read-only writer review: update_purchase_invoice calls process_purchase_return then process_purchase, and later adjusts replacement raw batch created_at only. _fifo_adjust_warehouse_transfer_delta changes destination raw batch unit_cost, ledger cost, transfer item unit cost and branch avg_cost; it does not change quantities, so a new quantity projection update is not required in those metadata-only statements. These are partial code-path reviews, not a guarantee of all business invariants. Admin seed/delete functions do directly insert/delete raw batches/branch cache without explicit warehouse projection maintenance; seed also omits explicit warehouse ID. Handle those destructive/demo paths under ERP-005/007 after reviewing business requirements. Authenticated has table-level INSERT/UPDATE/DELETE on raw batches/branch cache; effective RLS/policy/column authorization and legitimate direct clients still need inspection before narrowing grants. Private projection has no authenticated table write grants.
- Extended combined CI staging allowlist to four candidates (ERP-002/003/004), retaining exact disposable GitHub CI guard and atomic apply. Added last-candidate rollback test. Combined job now runs all normal business regression tests against the staged inventory correction as well as security corrections; ERP-004 fixture runs in both variants without applying DDL twice. Fixture now simulates stale projection (-6 vs actual 3) before kitchen reversal, and a missing projection for another warehouse with existing stock before receipt. It requires reconstruction from full signed batch sum rather than stale cache + delta, preserves ledger/branch aggregate/warehouse isolation. Synthetic mutations rollback. Does not repair existing production drift without a new movement; explicit reviewed reconciliation still needed. No production writes, no migration history edits, no deploy. CI pending.

### ERP-004 combined rehearsal verified / ERP-005 legacy bulk deletion guard

- [Run 48502398997](https://github.com/Premieros/.com/actions/runs/48502398997) passed all four jobs on eb671e4. Actual logs confirm baseline 74 files/185 tests; combined staging step applied ERP-002/003/004, 71 files/182 tests passed, including stale and missing projection reconstruction. No production repair or deployment.
- ERP-005 live catalog review (read-only): admin_data_delete_section is authenticated-executable SECURITY DEFINER with active super-admin and branch checks. Catalog/warehouses delete inventory ledger and stock; customers/suppliers delete journal lines directly; accounting deletes entries/lines; manufacturing deletes raw stock; all recursively calls sections excluding accounting. Existing sales trigger protects sales with linked journals unless authorized full tenant purge, but is not a general financial-history guard. 741 POSTED journals in 3 of 14 branches; 2 posted supplier-linked lines, 0 posted customer-linked lines; 5 branches with stock ledger. No destructive RPC invoked; counts are not evidence of an actual past destructive incident.
- Candidate adds conservative preflight after existing auth/branch checks and before CASE: reject all legacy bulk sections for branches containing any journal, stock history/batch/cache, or customer/supplier journal reference. Preserves invalid-section response, ACL, and empty-branch legacy behavior; does not modify normal reversal or full-tenant purge paths. Added bilingual UI error mapping, rollback-only integration fixture for authenticated super-admin, denied identity, invalid branch/section, posted journal, stock-only branch, and permitted empty-branch dining area cleanup. No canonical migration yet. This is deliberately broad and requires business approval; it is not a complete concurrency-safe deletion protocol (concurrent first posting and other write/delete APIs still need review). Do not imply that a branch passing preflight is safe to purge. No live data deleted.
- Further issue discovered: admin seed invokes legacy direct inserts and UI currently ignores the second RPC error after client-side seed. Review separately before changing seed workflow; do not claim success of that path. ERP-005 IN PROGRESS; ERP-001 OpenAPI blocker persists. CI pending.

### ERP-005 — first CI failure / preserve canonical floor-plan identity

- [Run 48509538168](https://github.com/Premieros/.com/actions/runs/48509538168) failed on b1174f0 in both integration variants: baseline 185 pass/1 fail, combined 182 pass/1 fail; verify passed, browser skipped. All preceding denied-identity/history/invalid branch assertions passed. Positive assertion expecting legacy bulk 'tables' cleanup on a newly provisioned branch returned DELETE_FAILED. The original assertion omitted SQLERRM detail, so the exact database error is not captured. Source inspection of 20260920170000_fixed_main_dining_area_and_english_tables.sql and 20261207160000_floor_plan_photos_and_safe_removal.sql establishes a pre-existing conflict: legacy bulk deletes target Main Area and fixed system tables, while default-area/table triggers prohibit deletion and canonical floor-plan RPCs archive custom tables and remove only custom areas. No trigger bypass or historical migration rewrite.
- Candidate policy is explicitly conservative: after existing financial/stock checks, reject 'tables' and recursive 'all' bulk cleanup with USE_SAFE_FLOOR_PLAN_WORKFLOW before any child write, even in history-free branches. This is an intentional proposed behavior change requiring business approval; not a replacement for reviewed full-tenant purge. Bilingual UI maps the error. Test verifies both denied bulk calls, permitted empty expenses cleanup, real authorized custom-area removal via floor_plan_remove_custom_area, and exact default layout preservation. Positive control now uses a supported operation; prior accounting/stock assertions retained, including preserved journal and stock after all requests. CI pending, not yet confirmed; no production change. The demo seeding issue remains open. ERP-001 metadata blocker and concurrency review remain open.

### ERP-005 — verified cleanup protection / suspend unsafe browser demo seeding

- [Run 48511028174](https://github.com/Premieros/.com/actions/runs/48511028174) passed all four jobs on ca694cc. Baseline 75 files/186 tests; combined 72 files/183 tests. ERP-005 fixture executed and passed both variants, including canonical floor-plan preservation. These were rollback-only candidate tests, not production changes.
- Reviewed comprehensiveDemoSeeder.ts, AdminDataManagementPanel.tsx, src/api/domains/admin.ts: client-side seeder reuses existing raw codes/product SKUs, overwrites raw/finished cache quantities via upserts, inserts opening batches without explicit warehouse ID, ignores multiple database errors and returns planned rather than measured counts. Panel ignores both first result and second RPC failure before logging/displaying success. No actual prior corruption attributed without a trace; no seeding executed.
- Conservative proposed stopgap: disable comprehensive seed button with bilingual explanation; hard-code legacy helper's fail-closed policy (old implementation retained dormant for redesign, no caller opt-in); browser admin wrapper returns typed local refusal and remove its RPC from frontend contract. Add mocked client test ensuring no Supabase or RPC invocation and no progress success. CI pending. This deliberately suspends a feature and requires business approval before rollout; not a replacement seeder. Server-side admin_data_seed_all remains callable and needs its own guarded candidate; other seeding paths are not certified. No live seed/delete, migration, deployment or main merge. Next: server-side guard and combined ERP-005 rehearsal; design isolated transactional demo workflow through canonical business operations.

### ERP-005 — guarded server-side comprehensive demo suspension / combined rehearsal

- Following frontend suspension commit 44684d6, extend the ERP-005 candidate to replace the legacy comprehensive server RPC body with super-admin/branch validation and DEMO_SEED_REQUIRES_ISOLATION; preserve signature, ACL, security mode and search path. This is a proposed temporary policy, not a production change, and does not certify other demo paths.
- Extend ERP-005 rollback-only fixture with seed ACL check, unauthenticated identity and invalid branch denial, authorized empty/stock branch refusal and unchanged synthetic branch data. Include the fifth fixed candidate in the disposable combined CI staging transaction; add final-candidate rollback test and run the ERP-005 fixture against the pre-staged schema without duplicate DDL. CI pending. No production SQL, seed, delete, main merge or release. Next: verify the combined rehearsal; design isolated demo generation using canonical operations.

### ERP-005 combined verification / ERP-006 measured index triage

- [Run 48515917627](https://github.com/Premieros/.com/actions/runs/48515917627) passed all four jobs on fa77070. Verify: 191 files/830 unit tests, including both browser demo refusal tests and final-candidate rollback test. DB baseline 75 files/186 tests, combined 72 files/183 tests; actual logs confirm all five candidates staged together, ERP-005 fixture passed, browser smoke passed. Still candidate-only; business policy, concurrency, production parity and release decisions remain unresolved.
- Production read-only performance advisor 2026-12-10: 188 unindexed FK findings, 19 auth RLS initplan, 279 unused indexes, 82 multiple permissive policies. Initial parsing of grouped advisor response required correction; counts are finding counts, not category count. No index drops or broad policy rewrite based on these signals. pg_stat_user_tables highest seq_tup_read: users 2,002,832 (48,849 seq scans, 42 current rows), business_day_state 213,351 (24,186 seq scans, 14 current rows), daily_closes 48,606 (539 current rows). Statistics reset timestamp NULL, n_live_tup often stale zero; tiny hot tables can reasonably use sequential scans. Not measured latency; no assertion of bottleneck.
- Selected first narrow candidate public.inventory_unit_recipes(raw_material_id): live validated FK to raw_materials ON DELETE CASCADE, 143 rows/97 distinct raw IDs, only unit_id index, PK and unique(unit_id,raw_material_id) in current catalog. Read-only EXPLAIN reverse lookup with scalar subquery selected Seq Scan, planner cost 3.72, estimated 2 matches. Existing branch-first raw batch index is used and additional warehouse-first index may duplicate workload benefit; raw_materials.unit_id has only 7 distinct IDs across 1121 rows. Defer those until measured. The selected index targets FK maintenance and selective reverse lookup as data grows, not an asserted live latency issue.
- Added guarded additive candidate outside canonical migrations: verify validated UUID FK, check existing valid full btree leading-key coverage, avoid redundant creation or conflicting name; no drops or permissions/constraint changes. Rollback-only CI integration checks coverage/idempotence/metadata and row count, plus scaled synthetic 50,000-row reverse lookup with original index shape: compare EXPLAIN ANALYZE/BUFFERS plan, cost and exact result set before/after. No timing threshold, synthetic not production performance. New CI pending. Do not apply ordinary CREATE INDEX on live workload without lock/write-amplification review; production strategy and representative workload measurements remain open. ERP-006 IN PROGRESS. No production writes or deploy.

### ERP-006 — verified index rehearsal / narrow identity-initplan policy candidate

- [Run 48518072721](https://github.com/Premieros/.com/actions/runs/48518072721) passed all jobs on 5675aae. Baseline 76 files/187 tests, combined 73 files/184 tests; both actual index fixture logs: synthetic 50,000-row reverse lookup planner cost 1093 -> 40.11 (~96.33% estimated cost reduction), identical rows, valid index and preserved metadata. This is not measured production latency or a full workload benchmark. Index candidate not yet applied permanently to combined schema or production.
- Read-only live advisor identified 19 auth RLS initplan findings, including roles, organization_members, organizations, orders, subscriptions and work authorization. Live auth.uid() is STABLE, zero args, UUID, reads request JWT GUCs; CI stub is also STABLE. Selected exactly three simple read policies: auth_select_roles, organization_members_select, organizations_select. The current role catalog permits any authenticated UID to read roles; member SELECT includes own rows or POS admin; organization SELECT includes POS admin or active own membership. Do not broaden or fix existing policy semantics in an optimization; other policies, particularly membership INSERT/UPDATE and row-dependent order checks, remain separately reviewable.
- Added guarded candidate outside canonical migrations: exact existing predicates (whitespace-normalized), role authenticated, SELECT/permissive, no WITH CHECK, stable auth.uid; wrap only auth.uid() in scalar SELECT, preserving all existing row-dependent predicates and policy metadata. Any drift aborts candidate. Added rollback-only real-schema integration fixture with two tenants, owner identities, platform admin and null identity, exact before/after read visibility, unchanged ACL/RLS/other policies including write predicates, and EXPLAIN JSON InitPlan check for roles. No production write or claim of speedup; CI pending. Next: verify and measure representative queries, then stage all verified performance candidates in independent combined CI. ERP-001 metadata/release gate remains open.

### ERP-006 — RLS regression verified / all seven candidates staged in combined CI

- [Run 48521014871](https://github.com/Premieros/.com/actions/runs/48521014871) passed all four jobs on 5eabb2c. Actual baseline log: 77 files/188 tests; combined: 74 files/185 tests. Both RLS tests executed (76ms and 74ms respectively; fixture duration is not a production benchmark); same exact tenant/role/identity visibility before and after, no unrelated policy or ACL changes, InitPlan detected. Both index tests retained synthetic cost 1093 -> 40.11. No production performance claim.
- Expanded fixed combined staging list to seven candidates, adding the reverse-lookup index and three SELECT policy optimizations after ERP-005. Exact disposable GitHub CI guard and single transaction retained. Added failure injection at final RLS candidate to prove the whole sequence rolls back; test asserts earlier financial and index candidates were reached and no COMMIT occurs. Baseline still tests original-to-altered RLS equivalence; combined verifies all three optimized policies are already present before its fixture, checks expected tenant visibility and InitPlan without reapplying non-idempotent ALTER POLICY candidate. Combined index fixture asserts index coverage exists before idempotence exercise. All normal integration tests now run with all seven candidates pre-staged. CI pending; no production change.
- ERP-006 remains IN PROGRESS: representative hosted workload metrics, index write cost/locking, remaining advisor items and rollout decision are not complete. No index removal or broad policy consolidation. ERP-001 OpenAPI metadata remains blocked; security/business policy approvals, inventory reconciliation and final release are not implied by CI.

### ERP-006 combined verification / ERP-007 canonical identity reconciliation

- [Run 48522892393](https://github.com/Premieros/.com/actions/runs/48522892393) passed all four jobs on 84ae062; baseline 77 files/188 tests, combined 74 files/185 tests. Logs confirm all seven candidates pre-staged, RLS fixture and synthetic index measurement passed. No production application.
- Read-only live review: legacy writers remain products, raw_materials, inventory_units; enabled AFTER INSERT/UPDATE/DELETE triggers maintain public.items, public.item_sites and private.item_legacy_links; canonical read view is security_invoker. Counts: products 1018, raw materials 1121, inventory units 39; all 18 branch/source groups matched, 2178 links/items/sites. Per-source identity and fields match the existing trigger normalization. Authenticated has SELECT but no table-level INSERT/UPDATE/DELETE on items/item_sites; no access to link table. This is a synchronized compatibility model, not authority to replace current writers or merge items across branches. Pricing, costing, stock, nonprojected attributes and column grants are outside this comparison.
- Exact new aggregate SQL executed live read-only: {"legacy_rows":2178,"canonical_items":2178,"canonical_sites":2178,"missing_links":0,"missing_items":0,"missing_sites":0,"scope_mismatches":0,"type_mismatches":0,"item_field_mismatches":0,"site_field_mismatches":0,"orphan_links":0,"unlinked_items":0,"extra_sites":0,"multi_source_items":0,"duplicate_source_links":0,"duplicate_site_keys":0}. No row identifiers returned. Added shared scripts/readiness/catalog-reconciliation.sql and production readiness checks; check both directions, normalized mapped fields, scope, type, missing/extra sites, duplicate source/site keys and orphan links, not just count equality. Treat organization ownership mismatch as BLOCKER; other projection mismatches as REVIEW pending explicit cutover. Missing counts fail closed. Added node classifier tests and rollback-only actual-schema fixture using shared SQL to detect same-count field drift, missing link/site and verify normal legacy update/delete. CI pending. No write model change, no production mutation or deployment. ERP-007 IN PROGRESS. Next: review dependent canonical readers and accounting/stock source ownership; resolve ERP-001 metadata and release decisions.
