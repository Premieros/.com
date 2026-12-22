# PremierOS interface migration — phase 1 (review only)

Design reference: the approved `work/premier-interface-lab` preview. The existing Premier shell, color/accent modes, logo, Cairo/Urbanist fonts and RTL/LTR direction remain authoritative.

**Non-loss rule:** No existing card, KPI, feature, action, filter, report, column, export, permission, or data source may silently disappear. The source inventory and functional regression suite are complementary; source counts alone do not prove a working feature.

## 1. Existing inventory and gate

`premier-page-inventory.json` records 85 pre-existing page source files and their JSX tag/test-ID inventory. `pilot-baselines.json` records the protected UI fingerprints from main `dab5794` before these changes for:
- Sales invoices: all four original KPI cards (loaded invoices, total amount, collected, refunded), 49 distinct protected JSX fingerprints, 13 test IDs; loaded-vs-global invoice search, date/status/order type, refund/print/preview/edit/archive/selection, row details, keyset load-more, visible totals.
- Stock valuation: warehouse-scoped current display cost, valuation-by-branch summary, quantity, search, export, stale-data error.
- Operational reports and shared filter bar: chosen report, period/branch/conditional filters, source-authoritative totals/errors, saved reports, columns and output, export/print, chart, search, sort, page size, pagination and source invoice drill-through.

Run `node scripts/design/ui-preservation-audit.mjs` to catch removed page files, protected elements/action expressions and stable test IDs. Do not regenerate a baseline to make a failed gate pass. If a future component changes structurally, record a one-to-one mapping, review the behavior with the owner, and pass functional parity tests.

## 2. Implemented render-only pilots

The existing DataTable retains its branch scoping, filters, sorting, row selection, visibility, mobile cards, export/template/import, density and visible totals. Its optional desktop presentation uses Ant Design Table with the same data and original cell/action renderers; no second filter, paging, or calculation. Sales and stock valuation explicitly opt in. The operational ReportsPage gives the renderer its existing authorized *paged* rows, existing report sort and source-link renderers, and already-computed filtered totals. Existing report type, summary, chart, filter bar and output code are unchanged. FinancialReportsPage is not changed.

The optional renderer reads actual Premier CSS tokens, dark/light and direction; applies no global CSS reset. It is a lazy-loaded desktop enhancement. While loading, on a narrow phone, or if the optional UI chunk errors, the existing native table/cards render instead. Do not alter any business services, Supabase, account roles, POS checkout, KDS, F2 or print code as part of this migration.

## 3. Performance gate

Exact baseline vs pilot build shows the POS workspace JS chunk is unchanged in raw byte size; the new desktop table module is ~614 KB raw (~200 KB gzip), intentionally isolated in a lazy chunk, not statically bundled into the three page modules. Existing offline service worker still precaches route assets; total asset cache grows by the optional desktop library. This is an explicit trade-off, not proof of mobile/POS runtime speed. Before production acceptance, measure cold/warm start, memory and offline-cache installation on the real low-spec branch device and compare to baseline. If unacceptable, keep the existing renderer or use a lighter table primitive. No claims that the application is now error-free.

## 4. Verification and rollout

- Build, TypeScript, targeted component/unit contracts, and real application browser routes using fully mocked synthetic REST/auth data (no live operations).
- Compare desktop and mobile, Arabic/English, light/dark. Confirm 20-row sale server page, four cards, column controls, scope, totals, source links, report selection, existing export permission and stock valuation guards.
- The remaining inventory list pages, purchases, customers, suppliers, accounting, financial reports, administration/other pages are **not migrated**. Capture each page's exact feature baseline and test all applicable actions before opting in.
- This branch must not be merged or deployed until the owner has reviewed the real-page pilots, full CI passes, and performance/branch-device acceptance is satisfactory. The production app keeps its existing design and functionality in the meantime.
