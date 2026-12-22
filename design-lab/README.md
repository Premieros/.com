# PremierOS interface lab — نموذج الواجهة البديلة

This is an isolated, **read-only visual prototype**, not a replacement for Premier's production application. It uses synthetic invoices, inventory and branches. It does not import Premier API clients, write financial records, connect to Supabase, change permissions, modify POS/printing, or add a production route.

## Design direction

- Keep Premier's existing Clivo workspace palette, floating header, circular geometric mark, copper accent (`#a8481c`), Cairo Arabic and Urbanist Latin typography. The new components must inherit the actual production design tokens rather than invent a new identity. Support Arabic-first RTL and English/LTR.
- Use Ant Design 6 and MIT-licensed ProComponents 3 (ProTable) as reusable components rather than installing the Umi-based Ant Design Pro application into Premier.
- The report pattern is inspired by Odoo (filter scope, explicit run, grouping, data table/chart, drill-through), not a copy of its code.
- One page title, compact filters, visible totals and status, meaningful action and responsive mobile cards instead of clipped tables.

## Run locally

```sh
cd design-lab
npm ci
npm run dev
# or create a fully self-contained offline HTML preview:
npm run build
# open dist/index.html in a browser
npx playwright install chromium
npm run smoke
```

If Chromium is already installed, set `CHROMIUM_PATH` to its executable. The preview embeds its assets and fonts, needs no network, and excludes all live data.

## Working interactions in the lab

- Sales: 20 records/page, global-scope search and filters, invoice details, optional columns, CSV export of **all filtered records**.
- Inventory: branch and stock-state filters, quantity/value totals, item details, 20 records/page.
- Reports: explicit run preserves report selection, branch/date scope, group by branch or payment, table/chart view, group drill-through to matching invoices, CSV.
- Mobile (320/390/430): cards, filter drawer, navigation, no page-wide overflow; user can close drawers. Arabic/English direction switch.

## Migration gate after visual approval

1. Adapt **one** production list page using current data services and permissions, with server-side 20-row pagination, search/filter/sort over the full scope, and database-authoritative summaries. Never derive a complete financial total from the loaded page.
2. Keep exact existing business RPCs and error/uncertain-outcome behavior; restore focus and inputs on errors. Do not bypass role or branch rules.
3. Compare same synthetic test database row counts, finance/stock totals, permissions, CSV export, filter persistence and mobile behavior before and after. Keep report filters, query and displayed totals from a single applied scope.
4. Move inventory/reports/other pages gradually behind reviewable changes. POS checkout/KDS/printing remain outside this design experiment. No merge or deploy until the owner reviews the prototype and accepts the functional migration.

This prototype uses the actual Premier Clivo shell palette and mark with the existing Cairo and Urbanist fonts; example business names and amounts are fictional. Layout review follows the unslop craft guidance by Damir Sokolovsky (CC BY 4.0).
