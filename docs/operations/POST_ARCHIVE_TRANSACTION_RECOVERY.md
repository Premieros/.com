# Financial recovery after the closed-day archive

This change extracts the unreleased financial protections from draft #509 onto
the production baseline `6cd82f4`. #511's already released print behavior and
#512's archived report are not modified. Keep the older draft for history; do
not merge it as well as this change.

- Counter checkout keeps the original operation identity across a reload or
  an ambiguous response. An unresolved online checkout cannot become a new
  offline sale. A split tender retains its original amounts and methods.
- Purchase entry recovers the existing invoice before accepting another write
  for the same attempt, and only the selected invoice's latest view can set
  its displayed details.
- Customer collection and supplier payment retain their original operation
  and check its recorded outcome rather than retrying an uncertain write.
- A closed-day report is evidence as of its seal, not a read of current
  catalog definitions. Existing snapshots are not rewritten. Delayed offline
  posting across a day cutoff and the design of linked later adjustments
  are separate acceptance work, not changes in this pull request.

## Isolated verification and release gate

Rehearse both reviewed candidates in native PostgreSQL after the already
deployed archive migration, as well as the full ordered CI replay:

1. `20261219192524_protected_payment_attempts.sql`
2. `20261219193428_protected_purchase_attempts.sql`

Use synthetic records only. Cover response lost after commit, page refresh,
and recovery of the same identifier, one stock effect, one treasury effect
and balanced journal. Retain active-branch and role restrictions. Retest
the sealed report and payment, purchase and checkout browser or component
entry points. Hosted device testing needs an approved nonproduction tenant;
no test writes, broad schema sync, or load test on production.

Both candidates introduce additional guarded RPCs. Do not mark the release
complete based on the web application build alone. Before production,
verify each candidate's exact SQL, absence/presence in canonical migration
history, and protected API contract. Apply only these two explicitly
authorized versions, in the order above, without replay of any other
migration. Verify once each before merging or deploying. Do not let
approval for #512 or #511 authorize these separate financial changes.

For a rollback, first stop the rollout of the UI that depends on the new
RPCs. Keep posted transactions, recovery identities, and archived days. Do
not drop the recovery tables while unresolved operations are retained.
