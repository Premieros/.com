# Incoming cheque release candidate — isolated from #480

Source: #480 at fcd8cac970f30dd7d5e9dfd1efdb6c1048f5ac21. Base main: c199d096c052c80c509cf8948a8f9b3633fdee12. The only supported instrument kind in this candidate is incoming_cheque; other kinds are rejected by the draft RPC and table constraints. Shared internal logic is retained for review rather than rewriting accounting primitives during extraction. No outgoing UI, payable pilot, optional invoice overlays, or mixed-instrument fixture workflow is included.

## Accounting contract
Policy B from #480: receipt recognizes the holding asset and reduces receivables by journal, without updating native paid_amount or cash/bank. Clearing uses a mapped same-branch bank; pending return reverses the linked recognition; cleared return requires bank evidence. No manual event-linking RPC may be granted to clients. Existing posted history is immutable.

## Evidence and API increment
- Extraction commit 486ac320 passed Verify main (run 49313171942); baseline log shows the incoming cheque integration test actually ran and passed. Browser smoke covers existing routes only.
- Candidate atomic receipt wraps draft and recognition in one transaction with explicit branch and permission checks. Internal RPCs stay ungranted including service_role; the integration test temporarily grants only the wrapper on disposable PostgreSQL, verifies rollback, retry and denial, and revokes before rollback. The unrelated purchase guard trigger is removed.
- The new head still requires its own successful CI and review; API remains a proposal, not a public deployment.

## Read-only pilot increment
- Commit 9fa1cc41 passed Verify main (49318188415); the incoming cheque test executed on the full disposable baseline (198 integration tests passed, one skipped).
- Candidate list returns only posted incoming instruments in one authorized branch, with native financial history checks, explicit sales/customer/accounts/reconciliation permissions, exact decimal text, and a bounded first page. It does not expose actor or journal identifiers. No permanent grants; disposable integration exercises a temporary grant.
- The Finance Center can mount a bilingual read-only register with an explicitly injected loader. No default route supplies one, no production RPC is added to the frontend schema contract, and no runtime feature is advertised until the migration and API are approved. UI rejects wrong-branch, malformed and stale responses. The first page is limited to 100 and is not a full register total. Pagination, journal links and operational controls remain release gates.

## Release gates (not completed)
- Run the incoming integration test on the full disposable canonical baseline, including #486 targeted collection fix; require the test to actually execute, not skip. Re-run real concurrency proof for incoming receipt/collection and return/refund; verify tenant isolation, idempotency, period locks and atomicity.
- Review all affected payment/refund/correction/archival writers, including POS and FIFO; reconcile AR and dated aging readers with separate allocation, preserve actual drawer/bank/day-close semantics.
- Design migration and a least-privilege session-bound API: atomic register + receive, scoped read/list, clear and return; keep internal journal link/reversal permits inaccessible. Validate configured accounts, branch, tenant, currency and bank reconciliation.
- Add real Finance Center incoming register, invoice selection and lifecycle controls; enforce permissions server-side, Arabic/English UI, idempotent retries, error handling, visible journal and bank links. Add end-to-end tests and migration upgrade/rollback rehearsal.

This branch is a draft extraction only; proposal SQL must never be applied to production as-is. No runtime grants or migration promotion are introduced. Do not merge or deploy until the gates are independently verified.

## December 23 integrated baseline and dated allocation projection
- Rebased the isolated proposal onto main after #519, no runtime grant or migration. The audited current `get_ar_aging(uuid,date)` still computes sales outstanding from total minus native paid/refunded amount, excluding cheque allocations. Publishing the cheque writer alone would therefore overstate receivables even when the journal is correct.
- Added an ungranted private dated allocation read proposal: recognize by original posted recognition journal date, ignore bank clearance for invoice allocation, and release once at posted return date. The disposable native test checks before receipt, receipt/replay, cash collection, pending return, clearance and bank return, previous day and branch scope. This is not a replacement for integration into all of the invoice/aging/statement readers; current native paid fields and cash accounting remain untouched.
- Still required: reconcile all canonical readers and protected payment attempts, test concurrent receipt vs collection/refund using actual native writers, verify branch/period/timezone (including Cairo midnight) and production permission/API/route wiring. No production approval requested.

### Isolated canonical AR aging increment
The existing invoker aging query is exercised with the dated cheque allocation as an additional deduction only. The private visible-allocation adapter enforces current branch, sales permission and the exact sale visibility predicate, with no persistent grant; disposable CI alone temporarily authorizes it. Cairo source dates align with the existing Cairo cutoff. Assertions cover 200 → 80 → 60 → 180 and 180 → 110 → 180 across receive, cash, clearance and returns, and verify cross-branch permission. This is a candidate read integration, not a migration or complete historical native-payment projection. Statement, invoice/collections UI, other writers, protected attempts, and true concurrency remain release gates.

### Isolated open-invoice and statement increment
The dated visible allocation adapter now feeds the candidate canonical open-AR-invoices read (AP untouched). The result exposes effective paid/open and separate native_paid / instrument_paid values; no tender or sale table mutation. The existing party-statement journal reader is verified in the same disposable lifecycle (without replacing it), including no second customer credit for clearance and exact debit restoration on return. These are native contract tests; PaymentsPage still reads raw sales fields for invoice selection and invoice/receipt rendering still uses native paid_amount. Those must consume the approved read projection before runtime release. General FIFO collection currently preflights and allocates using native paid alone; the existing trigger fails safely, but a valid second-invoice allocation can be rejected. Fix and prove native collection and employee handling, plus protected attempt and concurrency, on disposable baseline before opening writer grants.
