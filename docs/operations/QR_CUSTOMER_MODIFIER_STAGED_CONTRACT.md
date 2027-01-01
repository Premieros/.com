# Customer ordering modifier contract — staged, not activated

## Observed cause

The shared public customer QR route currently returns product ID/name/description/base price/image/category only. `menu_core_scoped` deliberately excludes products with mandatory modifiers. `QrItem` has no option selection, and the QR submit/review paths validate base price and empty modifier arrays, while the POS uses actual modifier IDs and snapshots. Showing option buttons alone, exposing internal staff catalog or removing the mandatory guard would create unsafe orders.

This draft stages a **private contract candidate** in disposable native PostgreSQL and dormant UI support for actual modifier-bearing catalog responses. It adds no migration, public endpoint, production grant, branch configuration, order, or data change. The current deployed API still does not emit modifier groups and remains fail-closed. Route replacements exist only in a synthetic test fixture, never in the production migration directory.

## Stage A (this draft)

- Private read projection limits candidate products to active/published/valid-priced products within an active, QR-enabled branch. It returns only customer-visible names, active option IDs, min/max, default display hint and price deltas; no raw material, stock, cost, employee or admin data.
- Private quote validates canonical UUID list (bounded, unique, normalized), product/group/link/branch membership, active options and required/maximum counts; derives total unit price and immutable display snapshot from server data. Required groups with insufficient active choices fail closed. No role gets execute permission; no token/visit endpoint uses these test helpers. Future integration MUST derive branch from existing validated token and visit, never accept an arbitrary public branch coordinate.
- Actual authenticated staff resolver stays unchanged. Native CI checks candidate price and snapshot against real deployed staff resolver, preserves real public mandatory guard, and exercises two differently configured lines through actual POS creation, KDS, and settlement. This is parity proof only, not customer approval proof.
- All fixtures are synthetic, restricted to disposable loopback test DB and rolled back.

## Stage B (draft, tests pending)

The test-only fixture installs candidate bodies of the six existing QR core functions inside a rolled-back disposable transaction, preserving ACL/ownership/security settings. It exercises public catalog/guest request and real staff inbox and approval, legacy table and secure dine-in/pickup/delivery, exact replay, invalid selection, quote drift, native configured lines and kitchen/payment. Dormant UI code consumes only actual groups from a catalog response, uses stable cart identities by product plus sorted option IDs, and preserves exact retry without sending client display snapshots as price evidence. Synthetic browser tests cover Arabic/BUNKER and no external requests. If tests fail or source has drifted, correct the candidate before any release. Current production route, API and configuration stay unchanged.

## Required before activation

1. Factor the validated common modifier logic into a private, unexposed core; preserve the exact authenticated staff wrapper and ACL (no guest grants to it). The customer path must derive scope from QR token/visit and existing enabled/published flags, with an explicit locked recheck and no extra privilege surface. Prove inactive options and insufficient required groups cannot be published for ordering.
2. Extend **all** guest intake paths: legacy table/no check-in and secure dine-in, pickup, delivery (including delivery address handoff). Canonicalize modifier IDs in request payload, server quote and snapshot; exact replay on the existing request key returns same result, changed selection/refreshed quote conflicts. Preserve historical payloads lacking modifier properties and legacy unmodified behavior. Retain existing rate limits, branch/visit/table/approval scopes and size/quantity bounds. Cross-scope/invalid/repeated/incorrect-price payloads leave no request/order/stock/payment effects.
3. Extend both staff acceptance paths (`decide`, `decide_delivery`) with same exact scope and price/snapshot revalidation; pass authoritative `modifier_option_ids` to native order creation and existing-order item insert. Revalidate against native order-item pricing; compare per configured line, not merely product ID. Do not merge distinct options, notes, discounts or already-sent quantities; respect QR revision and all POS permissions. Keep staff review/inbox, guest bill/history, KDS and printed receipt wording consistent. Recheck option changes after request; do not silently reprice after consent.
4. Shared UI: typed actual modifier groups/options in catalog. Always display mandatory/optional bounds and current derived quote; unavailable choices never appear as selectable. Cart identity stable for product + sorted option IDs (+ supported notes semantics), separate distinct variants, restore/retry exact selections, no arbitrary prices; checkout/confirmation/staff history show actual selections. No synthetic choices, fake availability or order acceptance feedback. Preserve BUNKER English/domain, all branch flags and Arabic RTL. No price, stock, recipe or tax policy changes.
5. Native end-to-end guest → staff approval (all order types) → real accepted items/snapshot → KDS per station → settlement/return, quantities and effects exactly once incl repeat submit/send/payment, roll back invalid selection/no effects, immutable old sent snapshots and unchanged permissions; test option/deactivation/price drift, concurrent replay, duplicate group and line combinations. Run actual synthetic Arabic/English browser route (mandatory, optional, invalid, cart/retry, staff display). Preserve baseline and historical no-option orders.
6. Only after complete integrated proof, prepare a separately reviewed production migration and deploy package. Never merge this fixture as an enabled feature or migrate it by itself. BUNKER/KDS/stock readiness is independently owned; no live orders or changes as part of this draft.


## Stage C — independent-transaction consistency (candidate only)

This test-only stage installs branch-scoped transaction serialization on the exact staged guest catalog/order and authorized admin writer functions in a synthetic local PostgreSQL database. The race suite exercises the real application functions and restores their exact source/ACL/ownership after testing. It is not activated, is not a migration and must not be merged or deployed independently. No guest/staff permissions were widened. Actual release requires consolidated source-reviewed checks and migration approval by the release owner.


## Stage D — original request labels in existing authorized customer history

The existing customer-history reader preserves the original bounded request item labels from stored server-created modifier snapshots. It returns the customer-facing group/option names only, with no additional identifier, internal cost, inventory or recipe information. Previously saved no-modifier items retain their original response shape. Native synthetic guest visits verify the same selected labels in each original request, staff inbox, accepted bill and history, using existing access checks and unchanged ACL. Still fixture-only; no activation.


## Release source — consolidated dormant draft

`docs/operations/qr-customer-modifiers-activation.sql` contains the reviewed consolidation of stages A–D, under permanent private v1 helper names. It is deliberately outside `supabase/migrations` and loaded directly by both synthetic PostgreSQL integration suites; exact authorization metadata comparison before/after and no guest, staff or service helper grants are mandatory. A baseline source digest is emitted from synthetic CI for release-owner review against the authorized project's installed functions. Generate the numbered migration using the Supabase CLI only after matching current main, checking exact installed baseline, current migration ledger and all CI. The latest visible repository migration is `20261230122800`. No SQL or settings have been applied to production. The release owner must separately review the generated migration, its atomic application and verification, and follow mandatory deployment approvals.


### Exact production-format reconciliation

Bounded read-only Premier metadata checked all 13 source bodies: 6 exact LF matches and 7 line-ending differences. All 7 deployed bodies equal their latest repository migration bodies byte-for-byte after converting each LF to CRLF; the known pickup and delivery-address changes are present in both. The activation gate accepts only the entire known native LF digest manifest or the entire observed production CRLF/LF digest manifest. No runtime normalization or arbitrary digest acceptance. Synthetic tests recreate the exact observed CRLF bodies without exporting live database source, verify byte digests and unchanged original ACL/owner/security configuration, and run the complete financial/route and committed race suites under both preimage profiles. An unknown digest is deliberately refused before any route replacement. New or partial drift is a release blocker.
