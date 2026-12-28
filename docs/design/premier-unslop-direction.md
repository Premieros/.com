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
