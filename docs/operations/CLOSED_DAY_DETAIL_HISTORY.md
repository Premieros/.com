# Sealed-day detail history

Existing daily totals already read the saved `daily_closes.report_snapshot`.
The additive migration stores new closes' invoice items, inventory-ledger
movements, and journal lines in separate, paginated evidence. The existing
manual close, rollover and scheduled worker all use one read snapshot for
totals and detail. They store the archive in the same transaction as the seal;
there is no new job.
Evidence links to the retained day, not the live product, warehouse or account.
Scoped UUIDs inside payloads are values, not dependent foreign keys. Historic
name fields use a posting-time snapshot when available; the product name
source distinguishes posting from the label copied when evidence is captured.
The display shows the actual capture time and labels each name by its source,
including warehouses and accounts. If the scheduled worker catches up after
cutoff, capture-time labels are not asserted as names at cutoff or at posting.

Invoice items use the saved report's exact invoice set. Stock uses its
half-open operational window; accounting uses the journal's entry date.
A transaction committed while a close is being prepared cannot appear in
only one section. A late or retroactive posting does not rewrite a seal;
do not use this snapshot to replace open-workday accounting or the legal
general ledger. Closed totals and archive evidence cannot be replaced by
regular clients. Approved tenant-wide erasure remains separate. No physical
product, warehouse, or account deletion is enabled by this migration.

There is no automatic historical backfill. The original snapshots remain
untouched and new reads distinguish a missing historical detail snapshot
from a recorded day with no rows. A historical import must be separately
reviewed against original retained evidence; never merge today's master
data into old snapshots.

Before production: exercise both close paths on staging with busy synthetic
branches and measure seal latency and added archive storage. Verify branch
report roles, empty/old snapshots, retries of a close, attempted edits, and
renaming of each master. Do not apply the migration or deploy this branch
without release approval. Roll back the app independently; do not delete
sealed evidence or recreate previously closed days.

Rollback is forward-only for stored evidence: the previous live definitions of
`_build_day_closing_report`, `_finalize_day_close`, `rollover_business_day` and
`run_due_business_day_closes` can be restored in a reviewed transaction if the
new write path must stop. Leave the historical tables and read API in place.
Restore the production active-state guard, not the older CI window behavior.
