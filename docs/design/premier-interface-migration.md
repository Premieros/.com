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

## 5. Odoo-inspired reporting workspace (phase 2)
Reference: official Odoo 19 [search, filters and grouping](https://www.odoo.com/documentation/19.0/applications/essentials/search.html), [pivot and graph reporting](https://www.odoo.com/documentation/19.0/applications/essentials/reporting.html) and [financial report presentation](https://www.odoo.com/documentation/19.0/applications/finance/accounting/reporting.html). These are design/workflow references; no Odoo code, assets, services or financial calculations are imported.

- Reports Center: grouped permanent report directory on large desktops and accessible existing modal on small screens; search, category filter, favorites-only and report count, including financial favorites. All operational/financial permissions and activity-profile filters still operate at the original registry. Existing executive KPIs, overview, quick entries, period selection and routes are retained.
- Detail: the same report now has list/pivot/graph controls, visible source summary (not computed from table search), active applied filter chips and existing columns, period, comparison, filter/run, saved reports, export/print and source links. All original actions remain guarded by the same authorization.
- Analysis operates strictly on already loaded and authorized searched rows. No independent database query, no aggregation of running balances/non-additive columns or mixed branch-currency values, no analysis on incomplete results. Count means loaded rows, not invoices. Monetary measures are limited to the existing report's verified additive display totals; total must match the supplied aggregate or the analysis refuses. It never truncates excess groups; narrow scope instead. Existing report export and print remain exact original rows, not the analytical pivot, and this is stated explicitly.
- Financial statements use a scoped CSS presentation with quiet sticky headers, tabular numbers, compact rows and internal overflow. No financial statement is recalculated or forced into a generic pivot.
- Preservation audit now includes all seven original page/filter sources (including Reports Center, Detailed Report wrapper and FinancialReportsPage), using the SAME original main baseline `dab5794`, not a new post-change baseline. No routes were deleted.

Remaining work: test all financial report variants, all real branch/activity profiles, all device widths, keyboard and screen-reader flows, export/printing parity, real-device performance, and complete the unrelated modules as separate batches. Do not treat this review draft as authorization to publish.

## 6. Shared Premier header and sidebar
- Preserve the existing floating frame and original mark, shared title, branch selector, Search, approvals, active-orders, quick-create and account actions. At narrow widths the three header areas remain bounded; no additional global header buttons. Branch selector placement stays on the existing page/header surface, not both.
- Keep the exact menu registry, role/module checks, page routes, daily/secondary links, one-open-section behavior, per-user reorder/collapse and compact rail. Improve desktop list density, active-page marker, complete tooltips and keep “More” visible when expanded, with a count and a single icon.
- Mobile drawer remains touch-scrollable and Escape-returnable; keyboard Tab stays in the drawer. Same original permission-checked quick-create menu, connection/sync status, full account and help are accessible within the existing account/branch disclosure. No new business action or capability.
- **Dashboard is excluded by owner direction.** Dashboard content, data loaders, widgets, indicators, dashboard-specific styles and its existing controls are not redesigned. Only shared shell applies. POS/KDS workflow and printing remain out of scope.

## 7. Catalog, inventory and procurement registers
- Sixteen routed existing pages opt into the same lazy render-only desktop table: Products, Categories, Inventory Units, Raw Materials (all three views), Inventory Batches, Inventory Ledger, Low Stock Alerts, Stock Counts (register only; embedded item dialog unchanged), Stock Health, Transfers, Warehouses, Waste Center, Purchases, Purchase Requests, RFQs, Receiving (all three views).
- Stock Balances, Pricing, and Production Orders have scoped CSS presentation for their existing specialized native tables. No request, stock, costing, purchasing, formula, filter, mutation, wizard or approval logic is rewritten. The Products grid/mobile cards and all original forms remain available. The shared opt-in renderer is lazy and the existing native/mobile fallback remains available. Dashboard/POS/KDS/printing and every database migration remain out of scope.
- Source guard expands to 27 original sources, always captured from original `dab5794` before these presentation migrations. Test actual product identifiers/barcode, server search, desktop/mobile table, purchase quick-entry and lost-reply recovery using synthetic data. Verify each register route, raw materials/receiving tabs, and native register scopes. The existing /recipes alias redirects to Products; the unreachable RecipesPage source is unchanged and remains in the inventory. Empty fixtures prove presentation mounting rather than real business balances; do not claim that all production transactions or workflows were tested.

## 8. Owner visual review — fluid, readable workspace
The owner reviewed screenshots and requested more natural search placement, readable data and use of available space. The [Echora inbox and team demo](https://demo.codeandchill.store/echora/inbox) was visually reviewed as a reference for quiet surfaces and an integrated search/filter strip; no template code, illustrations or branding are copied.

- The new fluid workspace flag is an exact allow-list of reviewed back-office routes. Dashboard, POS/KDS, printing, and untouched routes are excluded. Premier mark, typefaces, accent, permissions, labelled/collapsible sidebar, actions and all page links remain.
- Search fields have a consistent rectangular 10px radius (44px minimum), stronger placeholder contrast and no nested raised-pill effect; product search stretches into the available space. Compact card grids use two columns on phones while preserving all indicators and allowing labels to wrap. Tiny lists no longer force an enormous empty row viewport; large lists still scroll with the existing max-height and pagination.
- Desktop action columns stay at the logical trailing edge, including Arabic RTL, without hiding any actions or data columns. Table text and headers remain readable; intrinsic widths can wrap instead of forcing unnecessary horizontal scrolling, while internal horizontal scroll remains available for wide records.
- Known product KPI counts display 0 instead of the generic financial/missing-value dash. The guard explicitly maps just the four unchanged product count expressions to their count-only formatter (original baseline remains pinned). Report status/payment/order labels are localized for list and pivot/graph display; canonical keys, numeric values, grouping, original search/export/print data and all calculations remain unchanged.
- Test actual 390px product layout, same KPI count, visible desktop purchase actions and natural short-list height, localized report dimensions, the existing feature and permissions checks, and unchanged dashboard behavior. Preview uses synthetic data only.

### 9. Section navigation and motion (Echora reference)
The existing authorized sidebar remains the primary directory. Each back-office section shows its actual permitted pages as compact inline navigation links (active underline, RTL/LTR, wrapping on phone). Links use the same filtered menu items and canonical routes; no duplicated data panels, hidden screens, or permission expansion. Dashboard, cashier, kitchen display, live orders, and device/settings screens do not receive the new navigation. Route entrance is a subtle 160ms non-blocking opacity change only on reviewed fluid routes; the selected underline animates for 180ms. Reduced-motion disables both; neither can delay navigation or requests.

### 10. Content-first workspace density
Reviewed registers default to a 64px icon rail on desktop when no explicit user preference exists; the user can expand it to 200px, and dashboard default remains unchanged. A 56px header, inline section heading/tabs above the data, reduced gutters and removal of redundant list-card chrome increase record width. No filtering, data, navigation, pagination or action is removed. The desktop product test requires over 90% viewport width for content and verifies the same sidebar can expand/collapse.
