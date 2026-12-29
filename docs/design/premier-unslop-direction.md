# Premier OS — quiet operations design direction

Unslop design method by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), CC BY 4.0. Adapted to Premier's authorized back-office redesign on 28 December 2026.

- Product: records, stock, payments and accounting for branch operators and managers.
- Character: calm, exact, practical.
- World: a paper ledger and a well-organized counter, with cool neutral ink/paper surfaces and Premier cobalt.
- Moments: the actual readable register and the financial values that explain what was recorded; no decorative chart on report pages.
- Signature: the current status underlined in cobalt and a full-width record with visible totals and stable 40/44px controls.

## Audit of actual rendered workspaces (synthetic test session, never client data)
- The earlier raw-stock screenshot had three boundaries: center navigation frame, titled card and table border, plus a separate filter box; rebuild the register flat.
- Products opened as grids; use table by default with grid/card modes explicit and retained.
- Four product / treasury metric cards consumed an extra visual layer; keep all values in a single light strip instead.
- Pill-on-pill controls in the header and tool row compete with the primary action; use ordinary 8–10px radii for reviewed local controls, preserve action/focus states.
- The old stagger animation physically moved a metric by 1–2px during loading; remove animation from quiet summaries and fixed control geometry.
- Use the original Arabic Cairo choice, logical layout, Latin digits, zero Arabic letter spacing and readable line height. Preserve all formatters and numerical authority.
- Existing light greenish surface mix and section accents are noisy; pilot one cool neutral ramp on the finance route opt-in, keep brand cobalt and meaningful semantic states. Do not recolor live POS/KDS, public landing or printed output.
- Existing icon system is Lucide; reduce visual emphasis for summary-only icons, preserve action icons and their accessible control names.

This is a screen-by-screen migration, not a claim of full visual parity. Evidence: actual authenticated synthetic Chromium/WebKit checks, screenshots, no page overflow, unchanged branch/role scope, unchanged rows/totals/actions, all previous protected JSX fingerprints. Preserve existing operational flows.


## Single-row page-tool pilot
- Actual catalog, treasury and journal controls belong to a single horizontal row with natural widths, rather than wrapping into a second tier or compressing text. Native scrolling preserves the order and each existing control.
- The branch and advanced-filter panels are anchored to the visible trigger in the viewport, clamped to the visible screen, and dismiss on Escape or when the trigger leaves the scroll row. No branch selection, permission or write logic is altered.
- Use the calm ledger visual language already established: ordinary 8px controls, 8px gaps and the shared sizing scale; retain the current action color and focus states. Avoid page-level horizontal overflow.
- Test actual synthetic entries: complete SKU/barcode, long names, both modes, menu hit targets, branch permissions, and treasury action dialogs without saving.
- Only these three routes opt in. Expanding to other routes requires review of their individual tool groups and popup behavior; this does not claim that every control in Premier has migrated.

## Table-tool companion row
Inspection of the actual 320px catalog screen exposed two extra layers: the table's own wrapped action bar and a full-width mobile column selector. On the same three audited routes, consolidate those into one horizontally scrollable table-tool row, with the existing column selector, hidden-column choices, density, export and display-mode controls. The column chooser is anchored and reachable even after horizontal scrolling, and Escape restores focus. Users can still hide and restore columns, select a column and filter its records; nothing is silently hidden, removed or recomputed. Expanded journal focus mode and other tables keep their previous presentation.

## Users register toolbar follow-up
The existing user search had its own register filter strip. On the Users route only, move the unchanged search to the page toolbar next to the authorized branch selector and existing create action; retain the dedicated table companion row for column tools. Four actual isolated populated WebKit cases (Arabic light 320, English light 390/1024, Arabic dark 390) verified search 30 → 1 → 30, full-width email, column hide/restore, Escape, touch/card mode, preserved branch read scope and no user writes or edit/add exposure. Build and typecheck pass. Actual 320 screenshot inspected. The same Users register now explicitly displays Gregorian dates with Latin digits in the active UI language; the prior default was Arabic regardless of UI language. Legacy date, print and export formatters remain untouched. The floating support trigger remains a separate follow-up audit.

## Expenses register toolbar follow-up
Only the reviewed Expenses screen opts in. Move its unchanged search into the existing horizontal page-tool row, preserving the Excel export and permission-gated routing and add actions. Keep the table companion row and localized date/time display using the explicit Gregorian/Latin register formatters; existing legacy/print/export formatting and financial formulas are untouched. Four isolated populated WebKit cases (ar light 320, en light 390/1024, ar dark 390) proved filtered totals 735 → 10 → 735, full descriptions, column hide/restore, actual menu hit targets, Escape focus, branch-scoped reads, no expense writes or unauthorized edit actions, and Latin date/time digits. Build, typecheck and four focused unit checks passed. Actual 320 screenshot inspected; support overlay is still a separate concern.

## Reviewed-register motion pass
Product: operators move between real record workspaces. Character: calm, quick, exact. The paper-ledger world keeps headers, rows and actions steady; the transition is a brief reveal of the record, not a decorative performance. Signature: a cobalt direction-aware active-section accent. Apply the user's Motion Design principle of one purposeful movement, adapted to operational UI, with Unslop credit above. Graphify's local structural index informed shared-component impact; a sanitized, source-free Archify 3.4 workflow diagram passed its 9/9 delivery checks locally. No external animation runtime or user data.

Only Products, Treasury, Journal, Users, and Expenses opt in: 180ms opacity-only content entry, no translation, no remount or wait; fixed header and top actions stay unanimated, table geometry and scroll ownership unchanged. Native section indicator direction follows RTL/LTR, sidebar feedback colors are short, reduced-motion disables new motion. Other routes retain their earlier behavior. Tested actual Treasury → Journal → Treasury navigation and branch/full-treasury action (Arabic default motion and English reduced motion), stable header DOM/geometry, no scroll overflow, no replay on action/filter, and no writes. Combined re-test 8/8 populated Users+Expenses incl both dark modes and actual totals unchanged; two motion checks, seven focused unit checks, build and TypeScript passed.

## Categories and warehouses continuation
Expand the existing single-row tools and accessible opacity entrance by two reviewed routes only: Categories and Warehouses. Warehouses keeps its existing cards/list choice, status tabs, counts and search; the three controls now retain natural width on one horizontally scrollable row. Categories keeps its existing register and permission-gated add/edit/delete actions; the table companion row uses the same native scroll behavior. No write, branch scope, status count or source query changes. Four populated isolated WebKit cases (Arabic 320, English 390/1024, Arabic dark 390) verified both routes, 4→1→4 warehouse status/search behavior, complete descriptions, stable header width, cards restoration, no view-only add actions and no writes; no system-wide motion claim.

## Customer and supplier registers
On these two direct routes, share a single natural-width page tool row for the existing status tabs, search, sort and view mode controls; the original cards/compact/table choices and initial card view remain. Keep the existing companion table toolbar, fixed header geometry and 180ms opacity-only entry with reduced motion support. Embedded and standalone register panels retain their inline controls; the support/evaluation conditions, AR/AP/QR data, branch scope, action/export permissions and accounting logic are untouched. Synthetic populated branch tests exercise QR/registered/outstanding tabs, unchanged balances, sort/search, all view choices, column hide/restore, Escape and no writes. On 320px review the existing summary cards and floating support trigger still occupy space; intentionally do not remove either in this scoped pass.

## Inventory batches, movement and stock-count registers
The FIFO batches, stock movements and stock counts now share one natural-width visible search control and a separate advanced disclosure. Stock movements and stock counts previously required opening that disclosure for ordinary search; expose those same inputs without duplicating them, while preserving all original status/branch/warehouse selectors, search callbacks, scopes, pagination and embedded-center/standalone placement. The existing table companion row and opacity-only reduced-motion-aware navigation apply only on these three exact direct routes. Stock count creation, approval, image/Excel import and adjustment remain unchanged; no inventory/ledger mutation or accounting behavior changes.

## Procurement registers continuation
Promote unchanged purchases, purchase requests, RFQs and receiving register controls to the shared natural-width page toolbar; direct routes only, embedded/standalone inline fallback retained. Existing branch-scoped search, audit revision switch, receiving tab order, create and workflow permissions, totals and pagination are unchanged. No purchase/receiving/OCR/payment/printing logic changes. Test actual populated synthetic routes in Arabic/English light/dark at mobile and desktop widths with reduced motion.

## Coverage boundary
There are 50 named stable workspace routes at the inventory-wave baseline. Twelve direct register routes already opted in; the four procurement routes raise this to sixteen after verification. The other 38 stable routes at the baseline are not all automatic migration requirements: five procurement (including a mixed center), fourteen stock/catalog, six finance, eleven admin/other, two protected sales/shifts. Mixed centers, reports and protected operations remain deferred. Expand only when actual usability evidence warrants a coherent safe change.
