# Incoming cheque release candidate — isolated from #480

Source: #480 at fcd8cac970f30dd7d5e9dfd1efdb6c1048f5ac21. Base main: c199d096c052c80c509cf8948a8f9b3633fdee12. The only supported instrument kind in this candidate is incoming_cheque; other kinds are rejected by the draft RPC and table constraints. Shared internal logic is retained for review rather than rewriting accounting primitives during extraction. No outgoing UI, payable pilot, optional invoice overlays, or mixed-instrument fixture workflow is included.

## Accounting contract
Policy B from #480: receipt recognizes the holding asset and reduces receivables by journal, without updating native paid_amount or cash/bank. Clearing uses a mapped same-branch bank; pending return reverses the linked recognition; cleared return requires bank evidence. No manual event-linking RPC may be granted to clients. Existing posted history is immutable.

## Evidence and API increment
- Extraction commit 486ac320 passed Verify main (run 49313171942); baseline log shows the incoming cheque integration test actually ran and passed. Browser smoke covers existing routes only.
- Candidate atomic receipt wraps draft and recognition in one transaction with explicit branch and permission checks. Internal RPCs stay ungranted including service_role; the integration test temporarily grants only the wrapper on disposable PostgreSQL, verifies rollback, retry and denial, and revokes before rollback. The unrelated purchase guard trigger is removed.
- The new head still requires its own successful CI and review; API remains a proposal, not a public deployment.

## Release gates (not completed)
- Run the incoming integration test on the full disposable canonical baseline, including #486 targeted collection fix; require the test to actually execute, not skip. Re-run real concurrency proof for incoming receipt/collection and return/refund; verify tenant isolation, idempotency, period locks and atomicity.
- Review all affected payment/refund/correction/archival writers, including POS and FIFO; reconcile AR and dated aging readers with separate allocation, preserve actual drawer/bank/day-close semantics.
- Design migration and a least-privilege session-bound API: atomic register + receive, scoped read/list, clear and return; keep internal journal link/reversal permits inaccessible. Validate configured accounts, branch, tenant, currency and bank reconciliation.
- Add real Finance Center incoming register, invoice selection and lifecycle controls; enforce permissions server-side, Arabic/English UI, idempotent retries, error handling, visible journal and bank links. Add end-to-end tests and migration upgrade/rollback rehearsal.

This branch is a draft extraction only; proposal SQL must never be applied to production as-is. No runtime grants or migration promotion are introduced. Do not merge or deploy until the gates are independently verified.
