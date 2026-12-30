# Premier MCP capability coverage

Goal: a user can perform every supported daily business operation through the same permissions, branch, module, approval, accounting, inventory, and audit rules as Premier UI. **This is a route-level inventory, not a claim of complete action parity.** The first extension contains four new business tools and branch-level discovery; the second contains category/warehouse descriptive operations, inventory adjustment, category list and exact invoice read; the third adds actual expense posting, branch business-day context and accounting selectors; the fourth adds guarded ready-product edits and safe archival/removal; current supported routes below are only partial. All unimplemented operations must remain unavailable.

Source: `src/core/navigation/routes.ts`, 81 static route definitions; menu hints from `src/core/navigation/menu.config.ts`. A route may contain many actions, so confirm each write through its canonical function, permission gate, and negative-path integration tests before exposing it.

## Release gate

- Never expose arbitrary SQL, table mutations, generic RPC proxying, service-role credentials, impersonated JWTs, approval bypass, or permission changes by the AI itself.
- For every business operation: explicit branch, module enabled, actual user permission, canonical domain transaction, stable operation ID, readback, recorded actor, no hidden partial success. Return rejected or unknown outcomes distinctly.
- Keep posted historical rows immutable; corrections use existing approved reversal/adjustment paths. Do not invent monetary amounts or stock. Preserve employee-only credit restriction and do not treat an invoice as cash paid without real receipt.
- Test local PostgreSQL, authenticated MCP HTTP, permission denied and cross-branch cases, replay, failure/rollback, financial/stock effects; publish only after review and approved exact migration.

## Route inventory

| Screen key | Route | Menu permission hint (not an action grant) | Current/candidate coverage |
|---|---|---|---|
| login | `/login` | inspect canonical action permission | human authentication boundary, not a business MCP action |
| register | `/register` | inspect canonical action permission | human onboarding boundary, not a tool |
| dashboard | `/dashboard` | dashboard.view | Not exposed: inspect and map actual UI actions |
| superAdmin | `/super-admin` | settings.manage | Not exposed: inspect and map actual UI actions |
| frontendV2 | `/v2` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| pos | `/pos` | pos.view | create_sale (ready products, open shift, paid cash/card or existing employee credit only); orders, split tender, kitchen and refunds pending |
| delivery | `/delivery` | pos.view | Not exposed: inspect and map actual UI actions |
| driveThru | `/drive-thru` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| operationsCenter | `/operations` | dashboard.view | Not exposed: inspect and map actual UI actions |
| inventoryCenter | `/inventory-center` | inventory.view | Not exposed: inspect and map actual UI actions |
| procurementCenter | `/procurement-center` | purchases.view | Not exposed: inspect and map actual UI actions |
| peopleCenter | `/people` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| financeCenter | `/finance` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| administrationCenter | `/administration` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| manufacturingCenter | `/manufacturing-center` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| floorPlan | `/floor-plan` | floor_plan.view | Not exposed: inspect and map actual UI actions |
| orderBoard | `/order-board` | floor_plan.view | Not exposed: inspect and map actual UI actions |
| products | `/products` | products.view | list_products, create_product (ready, optional category); candidate get_product, update_ready_product, remove_product (archive referenced); candidate create_menu_product/get_menu_recipe/replace_menu_recipe for direct raw ingredients; modifiers and manufactured group editing pending |
| pricing | `/pricing` | products.view | Not exposed: inspect and map actual UI actions |
| productModifiers | `/product-modifiers` | products.modifiers.manage | Not exposed: inspect and map actual UI actions |
| productModifierOptions | `/product-modifier-options` | products.modifiers.manage | Not exposed: inspect and map actual UI actions |
| categories | `/categories` | categories.view | Candidate: list_categories, create_category, update_category; kitchen routing and delete pending |
| components | `/components` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| inventory | `/inventory` | inventory.view | list_stock; candidate adjust_stock (ready-product exact current count and reason); candidate list_raw_stock (branch aggregate); lots and raw inventory adjustments pending |
| stockBalances | `/stock-balances` | inventory.view | list_stock (ready inventory only); other balances pending |
| stockHealth | `/stock-health` | inventory.view | Not exposed: inspect and map actual UI actions |
| warehouses | `/warehouses` | warehouses.view | list_warehouses; candidate create_warehouse and update_warehouse descriptive fields; deactivate/default/archive pending |
| rawMaterials | `/raw-materials` | raw_materials.view | candidate list_raw_materials, list_measurement_units, create_raw_material |
| recipes | `/recipes` | recipes.view / recipes.manage | candidate get_menu_recipe, replace_menu_recipe and create_menu_product |
| production | `/production` | production.view | Not exposed: inspect and map actual UI actions |
| productionUnits | `/production/units` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| transfers | `/transfers` | inventory.view | Not exposed: inspect and map actual UI actions |
| inventoryLedger | `/inventory-ledger` | inventory.ledger.view | Not exposed: inspect and map actual UI actions |
| stockCounts | `/stock-counts` | inventory.view | Not exposed: inspect and map actual UI actions |
| inventoryBatches | `/inventory-batches` | inventory.view | Not exposed: inspect and map actual UI actions |
| stockValuation | `/stock-valuation` | inventory.ledger.view | Not exposed: inspect and map actual UI actions |
| lowStockAlerts | `/low-stock-alerts` | inventory.view | Not exposed: inspect and map actual UI actions |
| inventoryUnits | `/inventory-units` | raw_materials.view | Not exposed: inspect and map actual UI actions |
| kitchenStations | `/kitchen-stations` | settings.manage | Not exposed: inspect and map actual UI actions |
| wasteCenter | `/waste-center` | waste.view | Not exposed: inspect and map actual UI actions |
| kitchenDisplay | `/kitchen-display` | pos.kds_view | Not exposed: inspect and map actual UI actions |
| costingCenter | `/costing` | reports.costing | Not exposed: inspect and map actual UI actions |
| branches | `/branches` | branches.manage | list_branches; candidate branch_capabilities; manage lifecycle pending |
| purchases | `/purchases` | purchases.view | list_purchases, create_purchase (ready product, cash/credit); candidate create_purchase_with_raw_materials, get_purchase; returns, revisions and receiving pending |
| purchaseRequests | `/purchases/requests` | purchases.requests | Not exposed: inspect and map actual UI actions |
| rfqs | `/purchases/rfqs` | purchases.rfq | Not exposed: inspect and map actual UI actions |
| receiving | `/purchases/receiving` | purchases.receiving | Not exposed: inspect and map actual UI actions |
| customers | `/customers` | customers.view | list_customers; candidate: create_customer, update_customer; general customer balance and employee classification changes not exposed |
| businessRecords | `/business-records` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| suppliers | `/suppliers` | suppliers.view | list_suppliers; candidate: create_supplier, update_supplier; opening balances and deletion not exposed |
| expenses | `/expenses` | expenses.view | list_expenses; candidate expense_context, list_expense_accounts, list_expense_treasuries, list_expense_routes, post_expense; edit and reversal pending |
| sales | `/sales` | sales.view | list_sales; candidate: customer attribution on create_sale and get_sale with line pagination; refunds and corrections pending |
| shifts | `/shifts` | shifts.view | list_shifts, open_shift (zero opening); close and day-close pending |
| reports | `/reports` | inspect canonical action permission | financial_report (reconciliation only); individual reports/filtering/export pending |
| reportView | `/reports/view` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| orderHours | `/reports/peak-hours` | reports.view | Not exposed: inspect and map actual UI actions |
| consumptionReport | `/reports/consumption` | reports.view | Not exposed: inspect and map actual UI actions |
| monthReview | `/reports/month-review` | reports.view | Not exposed: inspect and map actual UI actions |
| periodDocuments | `/reports/period-documents` | reports.view | Not exposed: inspect and map actual UI actions |
| financialReports | `/financial-reports` | reports.financial | financial_report (reconciliation only); all other statements pending |
| accounting | `/accounting` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| accounts | `/accounts` | accounts.view | Not exposed: inspect and map actual UI actions |
| openingBalances | `/opening-balances` | accounts.view | Not exposed: inspect and map actual UI actions |
| employeeReceivables | `/employee-receivables` | accounts.view | Not exposed: inspect and map actual UI actions |
| payments | `/payments` | accounts.view | receive_customer_payment, pay_supplier; report/approval/correction pending |
| journal | `/journal` | accounts.view | Not exposed: inspect and map actual UI actions |
| treasury | `/treasury` | accounts.view | Not exposed: inspect and map actual UI actions |
| reconciliation | `/reconciliation` | accounts.view | Not exposed: inspect and map actual UI actions |
| users | `/users` | users.view | Not exposed: inspect and map actual UI actions |
| permissions | `/permissions` | roles.permissions.manage | Not exposed: inspect and map actual UI actions |
| employees | `/employees` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| approvals | `/approvals` | approvals.review | Not exposed: inspect and map actual UI actions |
| auditLog | `/audit-log` | audit.view | Not exposed: inspect and map actual UI actions |
| settings | `/settings` | settings.manage | Not exposed: inspect and map actual UI actions |
| integrations | `/settings/integrations` | settings.manage | Not exposed: inspect and map actual UI actions |
| aiConnections | `/ai-connections` | inspect canonical action permission | existing link management through Premier UI; not exposed for self-escalation |
| basicSettings | `/settings/basic` | inspect canonical action permission | Not exposed: inspect and map actual UI actions |
| systemHealth | `/system-health` | settings.manage | diagnose_branch (super admin only); full diagnostics pending |
| importExport | `/import-export` | settings.manage | Not exposed: inspect and map actual UI actions |
| customerOrder | `/order` | inspect canonical action permission | public QR customer session; not a staff MCP action |
| customerTrack | `/track` | inspect canonical action permission | public QR visitor/session; not a staff MCP action |

## Next delivery waves

1. Named sales and partner records: this candidate; verify actual invoice amount, stock, credit eligibility and journal (not merely a successful HTTP status).
2. Catalog and purchasing: product edit/archive, categories, stock units, raw materials, recipes, purchasing lifecycle/returns; canonical per-operation validation.
3. Inventory and production: count/adjust, transfers, receiving, manufacturing/waste; no direct balance mutation.
4. POS operations: open/close shifts, orders, kitchen, payment allocations, reversals and day close; preserve existing approvals and print ambiguity safeguards.
5. Finance: treasury, expense, settlement, journals, reconciliation, opening balances and reports; preserve financial approvals and closed-period restrictions.
6. User-visible administrative operations: only explicitly permitted management actions with existing security boundaries, audit evidence and approval; no self-granting permissions, Auth tokens, credential disclosure or bypasses.

Remaining gaps are intentionally recorded rather than silently represented as executable tools.
