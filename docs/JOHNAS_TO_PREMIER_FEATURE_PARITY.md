# Johna’s → Premier OS feature parity checkpoint

Compared the Johna’s source snapshot `f33d8d1` and `Premieros/.com@e82f074` on 2026-12-03. The former is read-only reference. Target is Premier OS and its existing Supabase project `hvqlkapynjfjikqithvd`. No connection, secrets, records, migrations, or identifiers were copied from Johna’s.

| Surface | Evidence and disposition |
| --- | --- |
| Purchase entry | Shared prerequisites, purchase posting, and unit conversion already exist. Johna’s #673/#674 adds search, focus shortcuts and prefill; Premier had only a per-row dropdown and no source-price prefill. This branch adds the operator behavior to Premier. |
| Navigation | Premier already has Vessa workspace/header tabs, collapsible sections, account-scoped section ordering and mobile drawer. Johna’s standalone navigation and per-link reorder are different; changing Premier’s hierarchy is not needed for purchase parity. Verify a mobile spillover case separately before taking #675’s implementation. |
| Historical reports | Johna’s #671/#674 reads posted material/unit movements and linked product facts. Premier already has reporting areas, reconciliation, and current/posted movement sources, but lacks the Johna’s recorded-consumption RPC shape. Validate Premier’s ledger signs, branch grants, older product attribution, actual manufactured movements, and month/year Excel parity on fixtures before doing a separate report port. |
| Printing, ordering, and integrations | Do not replace Premier’s explicit browser/agent print behavior (#349), BUNKER/branch QR modules (#350), per-organization configuration, or tax integrations. These are target-specific workflows. No checkout, KDS, or print changes are in this branch. |

## Purchase behavior

Search already-loaded materials by name/code without network requests. Add selected materials, then move with Up/Down only among their quantity fields. Changing a selected raw material suggests Premier’s most recent effective approved event subject to existing branch and read permissions. The event read selects one column and at most one row from the existing `raw_material_id, branch_id, priced_at, id` index; there is no branch-wide read of price histories or retained cache. At most four selections resolve concurrently, and duplicate in-flight lookups for the same account/branch/material share one read.

An approved zero or an authorized lookup with no effective event leaves zero. If access is unavailable, the lookup fails, or the pending price becomes stale, the operator can explicitly enter an invoice price. A late suggestion does not overwrite a manual price or a removed row. Editing an existing invoice does not reprice stored items merely by opening it. The original posting payload and purchase-unit conversion are retained. No database changes.
