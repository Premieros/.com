# Sealed-day detail history

Existing daily totals already read the saved `daily_closes.report_snapshot`.
The additive migration stores new closes' invoice items, inventory-ledger
movements, and journal lines in separate, paginated evidence. The existing
manual and automatic seal insertion paths use one trigger; there is no new job.
Evidence links to the retained day, not the live product, warehouse or account.
Scoped UUIDs inside payloads are values, not dependent foreign keys. Historic
name fields use a posting-time snapshot when available; the product name
source distinguishes posting from the label copied at close. Warehouse and
account labels in this version are copied at close, not retroactively asserted
as the labels at the time of entry.

Invoice items use the saved report's exact invoice set. Stock uses its
half-open operational window; accounting uses the journal's entry date.
Late or retroactive postings are not appended to an already sealed snapshot;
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
