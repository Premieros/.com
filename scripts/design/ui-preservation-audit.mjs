import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

const inventoryFile='docs/design/premier-page-inventory.json';
const pilotFile='docs/design/pilot-baselines.json';
const pilots=['src/features/trade/pages/SalesPage.tsx','src/features/inventory/pages/StockValuationPage.tsx','src/features/reporting/pages/ReportsPage.tsx','src/features/reporting/ReportFilterBar.tsx','src/features/reporting/pages/ReportsCenterPage.tsx','src/features/reporting/pages/ReportFullPage.tsx','src/features/accounting/pages/FinancialReportsPage.tsx','src/features/catalog/pages/CategoriesPage.tsx','src/features/catalog/pages/InventoryUnitsPage.tsx','src/features/catalog/pages/ProductsPage.tsx','src/features/manufacturing/pages/RawMaterialsPage.tsx','src/features/manufacturing/pages/RecipesPage.tsx','src/features/inventory/pages/InventoryBatchesPage.tsx','src/features/inventory/pages/InventoryLedgerPage.tsx','src/features/inventory/pages/LowStockAlertsPage.tsx','src/features/inventory/pages/StockCountsPage.tsx','src/features/inventory/pages/StockHealthPage.tsx','src/features/inventory/pages/TransfersPage.tsx','src/features/inventory/pages/WarehousesPage.tsx','src/features/inventory/pages/WasteCenterPage.tsx','src/features/trade/pages/PurchaseRequestsPage.tsx','src/features/trade/pages/PurchasesPage.tsx','src/features/trade/pages/ReceivingPage.tsx','src/features/trade/pages/RfqsPage.tsx','src/features/inventory/pages/StockBalancesPage.tsx','src/features/manufacturing/pages/ProductionOrdersPage.tsx','src/features/catalog/pages/PricingPage.tsx','src/features/parties/pages/CustomersPage.tsx','src/features/parties/pages/SuppliersPage.tsx','src/features/accounting/pages/AccountsPage.tsx','src/features/accounting/pages/PaymentsPage.tsx','src/features/accounting/pages/TreasuryPage.tsx','src/features/accounting/pages/ReconciliationPage.tsx','src/features/accounting/pages/EmployeeReceivablesPage.tsx','src/features/trade/pages/ExpensesPage.tsx','src/features/trade/pages/ShiftsPage.tsx','src/features/admin/pages/BranchesPage.tsx','src/features/admin/pages/UsersPage.tsx','src/features/reporting/pages/AuditLogPage.tsx','src/features/operations/pages/BusinessRecordsPage.tsx','src/features/accounting/pages/JournalPage.tsx','src/features/accounting/pages/OpeningBalancesPage.tsx','src/features/accounting/pages/FinanceCenterPage.tsx','src/features/inventory/pages/InventoryCenterPage.tsx','src/features/trade/pages/ProcurementCenterPage.tsx','src/features/parties/pages/PeopleCenterPage.tsx','src/features/admin/pages/AdministrationCenterPage.tsx','src/features/costing/pages/CostingCenterPage.tsx','src/features/inventory/pages/InventoryPage.tsx','src/features/catalog/pages/ProductModifiersPage.tsx','src/features/catalog/pages/ProductModifierOptionsPage.tsx','src/features/admin/pages/ApprovalCenterPage.tsx','src/features/admin/pages/PermissionsPage.tsx','src/features/admin/pages/RolesTab.tsx','src/features/admin/pages/SystemHealthPage.tsx','src/features/import-export/pages/ImportExportCenterPage.tsx','src/features/integrations/pages/IntegrationsHubPage.tsx','src/features/reporting/pages/OrderHoursPage.tsx','src/features/reporting/pages/ConsumptionReportPage.tsx','src/features/reporting/pages/MonthCloseReviewPage.tsx','src/features/reporting/pages/PeriodCloseDocumentsPage.tsx','src/features/ai/AiConnectionsPage.tsx','src/features/catalog/pages/ProductDetailPage.tsx','src/features/catalog/pages/ProductSetupWizardPage.tsx','src/features/accounting/pages/EmployeeReceivableDetailPage.tsx','src/features/reporting/pages/RecordedRawConsumptionPage.tsx'];
const protectedAttr=/^(data-testid|testId|aria-label|title|value|color|icon|permission|permissionsAny|on[A-Z].*)$/;
const protectedTag=/^(?:button|input|select|textarea|a|form|table|Button|Input|Select|Textarea|Modal|ConfirmDialog|DataTable|DesignPagination|DesignPageHeader|DesignSearch|StatCard|ReportCard|DesignPanel|Card|Tabs|ReportFilterBar|ReportAnchoredPopover|.*Kpi.*|.*Chart.*|.*Indicator.*|.*Badge.*)$/i;
const clean=(s)=>s.replace(/\s+/g,' ').trim();
function walk(dir) {
 return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]);
}
function scan(file, source) {
 const tree=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const records={},tags={},ids=new Set();
 const add=(obj,key)=>{obj[key]=(obj[key]??0)+1};
 const visit=(node)=>{
  if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node)){
   const tag=node.tagName.getText(tree);
   add(tags,tag);
   if(protectedTag.test(tag)){
    const attrs=node.attributes.properties.filter(a=>ts.isJsxAttribute(a)&&a.name&&protectedAttr.test(a.name.getText(tree))).map(a=>clean(a.getText(tree))).sort();
    add(records,tag+' '+attrs.join(' | '));
   }
   for(const attr of node.attributes.properties){
    if(ts.isJsxAttribute(attr)&&['data-testid','testId'].includes(attr.name.getText(tree))&&attr.initializer)ids.add(clean(attr.initializer.getText(tree)));
   }
  }
  ts.forEachChild(node,visit);
 };
 visit(tree);
 return {records,tags,testIds:[...ids].sort()};
}
const files=walk('src').filter(f=>f.endsWith('Page.tsx')).sort();
const base=process.argv.includes('--capture')?process.argv[process.argv.indexOf('--capture')+1]:null;
if(base){
 const fromGit=file=>execFileSync('git',['show',`${base}:${file}`],{encoding:'utf8',maxBuffer:8*1024*1024});
 const all=files.map(file=>{const s=scan(file,fromGit(file));return {file,tagCounts:s.tags,testIds:s.testIds}});
 fs.writeFileSync(inventoryFile,JSON.stringify({base,pages:all},null,2)+'\n');
 fs.writeFileSync(pilotFile,JSON.stringify({base,pilots:pilots.map(file=>({file,...scan(file,fromGit(file))}))},null,2)+'\n');
 console.log('Captured',all.length,'page sources and complete protected JSX pilot inventory from',base);
}else{
 const baselines=JSON.parse(fs.readFileSync(pilotFile,'utf8')).pilots;
 const missing=[];
 for(const baseline of baselines){
   const current=scan(baseline.file,fs.readFileSync(baseline.file,'utf8'));
   for(const [fingerprint,count] of Object.entries(baseline.records)){
     // Any removed card, action, permission-bearing control or altered callback
     // requires an explicit reviewed migration mapping and functional parity test.
     // 2026-12-28 user-requested reports-only presentation: retire the one
     // decorative bar chart and executive KPI summary on report pages. These
     // exact fingerprints are not authorization-bearing controls. The original
     // baseline remains intact; selected report source rows, permissions,
     // filters, table/pivot, print and Excel are still guarded and browser-tested.
     if ((baseline.file === 'src/features/reporting/pages/ReportsPage.tsx' && fingerprint === 'RechartsBarChart ' && count === 1) ||
         (baseline.file === 'src/features/reporting/pages/ReportsCenterPage.tsx' && fingerprint === 'ReportsExecutiveKpis onVerifiedTotal={setVerifiedIncome}' && count === 1)) {
       if (current.records[fingerprint]) missing.push(baseline.file+' retired report decoration '+fingerprint);
       continue;
     }
     // Explicitly reviewed presentation mapping: a known zero count must display
     // as 0, not the shared financial/missing-value dash. Preserve title, icon,
     // source value and all four cards; do not reset the original baseline.
     const countMapping = baseline.file.endsWith('/ProductsPage.tsx') && fingerprint.startsWith('StatCard ')
       ? fingerprint.replace(/value=\{formatNumber\((filtered\.length|activeCount|manufacturedCount|categories\.length), 0\)\}/, 'value={formatCatalogCount($1)}') : fingerprint;
     // Explicit audited display-only changes. Amount expressions and
     // action callbacks remain byte-for-byte the same.
     const amountMapping = baseline.file.endsWith('/PaymentsPage.tsx') && fingerprint.startsWith('StatCard ')
       ? fingerprint.replace(/value=\{formatCurrency\(((?:rows|apRows)\.reduce\(\(s, r\) => s \+ Number\(r\.(?:open_amount|bucket_0_30|bucket_61_90|bucket_90_plus)\), 0\)), currency, lang\)\}/, 'value={formatAgingTotal($1)}') : fingerprint;
     // Reviewed balance accuracy mapping, covered by partyBalances.test.ts:
     // preserve the same customer StatCard title/icon/color and total source,
     // but distinguish a failed/loading balance fetch from a verified zero.
     const customerBalanceMapping = baseline.file.endsWith('/CustomersPage.tsx') && fingerprint.startsWith('StatCard ')
       ? fingerprint.replace('value={formatCurrency(totalOpenBalance, currency, lang)}', 'value={formatOpenBalance(balancesReady ? totalOpenBalance : null, currency, lang)}') : fingerprint;
     // Reviewed treasury overview safety: the same four total sources, titles,
     // icons and colors are preserved; loading/fetch failure cannot claim zero.
     // Behavioral coverage: treasury-overview-scope.test.tsx.
     const treasuryBalanceMapping = baseline.file.endsWith('/TreasuryPage.tsx') && fingerprint.startsWith('StatCard ')
       ? fingerprint.replace(/value=\{formatCurrency\((totalCash \+ totalBank|totalCash|totalBank|mainTreasuryBalance), currency, lang\)\}/, "value={loading ? '-' : overviewFailed.accounts ? unavailable : formatCurrency($1, currency, lang)}") : fingerprint;
     const namedAction = /\/(AccountsPage|BranchesPage)\.tsx$/.test(baseline.file) && /^button onClick=\{\(\) => (openEdit\([ab]\)|setDeleteId\([ab]\.id\))\}$/.test(fingerprint)
       ? `button aria-label={t('${fingerprint.includes('openEdit')?'edit':'delete'}')} | ${fingerprint.slice(7)} | title={t('${fingerprint.includes('openEdit')?'edit':'delete'}')}` : fingerprint;
     // Reviewed finance selector mapping: same visible control/test IDs, now
     // available to every accounts.view actor and wired to the shared action/read
     // branch scope. Verified in finance-branch-selector.spec.ts.
     const financeScopeMapping = /\/(TreasuryPage|ReconciliationPage)\.tsx$/.test(baseline.file) &&
       fingerprint === 'select onChange={(e) => setAdminBranchFilter(e.target.value)} | value={adminBranchFilter}'
       ? "select aria-label={t('filterByBranch')} | onChange={(e) => branchScope.selectOnlyBranch(e.target.value)} | value={effectiveBranchFilter || ''}" : fingerprint;
     // Exact reviewed callback migrations: bank reconciliation adds a stricter
     // operation-specific permission; invoice scope toggle retains its input.
     // Both controls and every other fingerprint remain required.
     let reviewedActionMapping = fingerprint;
     if (baseline.file.endsWith('/ReconciliationPage.tsx') &&
         fingerprint === "Button onClick={() => { if (!can('accounting.reconciliation.manage')) return; setLineForm({ statement_date: todayISO(), description: '', amount: '', reference: '' }); setAddLineOpen(true); }}") {
       reviewedActionMapping = fingerprint.replace('accounting.reconciliation.manage', 'accounting.reconciliation.edit');
     }
     // Reconciliation's existing header/footer close controls now invalidate
     // outstanding detail reads as well as closing the same modal.
     if (baseline.file.endsWith('/ReconciliationPage.tsx')) {
       if (fingerprint === "Modal onClose={() => setDetail(null)} | title={detail?.header ? `${detail.header.account_name} - ${t('reconciliation')}` : ''}") {
         reviewedActionMapping = fingerprint.replace('onClose={() => setDetail(null)}', 'onClose={closeDetail}');
       }
       if (fingerprint === 'Button onClick={() => setDetail(null)}') {
         reviewedActionMapping = 'Button onClick={closeDetail}';
       }
     }
     if (baseline.file.endsWith('/SalesPage.tsx') &&
         fingerprint === "input data-testid=\"sales-global-invoice-search\" | onChange={(event) => { setSearchAllInvoices(event.target.checked); setSearch(''); }}") {
       reviewedActionMapping = 'input data-testid="sales-global-invoice-search" | onChange={(event) => setSearchAllInvoices(event.target.checked)}';
     }
     // Both master-record dialogs retain their original title and close action;
     // closing is now refused only while their exact mutation is in flight.
     if ((baseline.file.endsWith('/WarehousesPage.tsx') &&
          fingerprint === "Modal onClose={() => setModalOpen(false)} | title={editing ? t('edit') : t('add')}") ||
         (baseline.file.endsWith('/CustomersPage.tsx') &&
          fingerprint === "Modal onClose={() => setModalOpen(false)} | title={editing ? `${t('edit')} — ${customerLabel}` : `${t('add')} — ${customerLabel}`}")) {
       reviewedActionMapping = fingerprint.replace('onClose={() => setModalOpen(false)}', 'onClose={() => { if (!mutationLock.current) setModalOpen(false); }}');
     }
     // Reviewed employee receivable action scope: retain the two existing
     // dialogs and their exact actions, while tying each draft to its authorized
     // actor and branch. Behavioral parity and revocation: employee-branch-balances.test.tsx.
     if (baseline.file.endsWith('/EmployeeReceivablesPage.tsx')) {
       if (fingerprint === "Button onClick={() => { setSettling(row); setSettleForm({ amount: String(row.open_amount), payment_method: 'cash', notes: '' }); }}") {
         reviewedActionMapping = fingerprint.replace('setSettling(row); ', 'setSettling(row); setSettlementScope(scope); ');
       }
       if (fingerprint === "Modal onClose={() => setEmployeeModalOpen(false)} | title={ar ? 'إضافة موظف' : 'Add Employee'}" ||
           fingerprint === 'Button onClick={() => setEmployeeModalOpen(false)}') {
         reviewedActionMapping = fingerprint.replace('setEmployeeModalOpen(false)', 'setEmployeeModalScope(null)');
       }
     }
     // Both original product editor cancel controls now share the close guard.
     // Preserve both dialogs, their titles and both separate visible cancel buttons;
     // linked-detail return and failed-save retention are behavior-tested.
     if (baseline.file.endsWith('/ProductsPage.tsx')) {
       if (fingerprint === "Modal onClose={() => setQuickModalOpen(false)} | title={editing ? (lang === 'ar' ? 'تعديل المنتج' : 'Edit product') : (lang === 'ar' ? 'منتج جديد' : 'New product')}" ||
           fingerprint === "Modal onClose={() => setModalOpen(false)} | title={editing ? (lang === 'ar' ? `تعديل: ${editing.name}` : `Edit: ${editing.name}`) : t('add')}") {
         reviewedActionMapping = fingerprint.replace(/onClose=\{\(\) => set(?:Quick)?ModalOpen\(false\)\}/, 'onClose={closeProductEditor}');
       }
       if (fingerprint === 'Button onClick={()=>setQuickModalOpen(false)}' || fingerprint === 'Button onClick={() => setModalOpen(false)}') {
         if ((current.records['Button onClick={closeProductEditor}'] ?? 0) >= 2) reviewedActionMapping = 'Button onClick={closeProductEditor}';
       }
     }
     // Preserve the purchase-request view and close controls while invalidating stale detail reads.
     // Both controls remain behavior-tested by purchase-request-detail-recovery.test.tsx.
     if (baseline.file === 'src/features/trade/pages/PurchaseRequestsPage.tsx') {
       if (fingerprint === 'button onClick={() => viewRequest(r)}') {
         reviewedActionMapping = "button aria-label={lang === 'ar' ? 'عرض طلب الشراء' : 'View purchase request'} | onClick={(event) => { event.stopPropagation(); void viewRequest(r); }}";
       }
       if (fingerprint === "Modal onClose={() => setViewModal(null)} | title={t('requestNumber')}") {
         reviewedActionMapping = "Modal onClose={closeView} | title={t('requestNumber')}";
       }
     }
     // Preserve both stock-count selectors and their controlled draft reset.
     // Only authorized real branches and active warehouses may replace the old selection.
     if (baseline.file === 'src/features/inventory/pages/StockCountsPage.tsx') {
       if (fingerprint === "Select onChange={(e) => { const nextBranchId = e.target.value; const branchWarehouses = warehouses.filter((w) => w.branch_id === nextBranchId); setForm({ ...form, branch_id: nextBranchId, warehouse_id: branchWarehouses.length === 1 ? branchWarehouses[0].id : '' }); resetCreateLines(); }} | value={form.branch_id}") {
         reviewedActionMapping = "Select onChange={(e) => { const nextBranchId = e.target.value; if (!visibleBranches.some(b => b.id === nextBranchId)) return; setForm({ ...form, branch_id: nextBranchId, warehouse_id: resolveStockCountWarehouse(warehouses, nextBranchId) }); resetCreateLines(); }} | value={form.branch_id}";
       }
       if (fingerprint === 'Select onChange={(e) => { setForm({ ...form, warehouse_id: e.target.value }); resetCreateLines(); }} | value={form.warehouse_id}') {
         reviewedActionMapping = 'Select onChange={(e) => { if (!formWarehouses.some(w => w.id === e.target.value)) return; setForm({ ...form, warehouse_id: e.target.value }); resetCreateLines(); }} | value={form.warehouse_id}';
       }
     }
     // Same guarded close behavior for supplier saves, with the title and callback intact.
     if (baseline.file.endsWith('/SuppliersPage.tsx') &&
         fingerprint === "Modal onClose={() => setModalOpen(false)} | title={editing ? `${t('edit')} — ${supplierLabel}` : `${t('add')} — ${supplierLabel}`}") {
       reviewedActionMapping = fingerprint.replace('onClose={() => setModalOpen(false)}', 'onClose={() => { if (!mutationLock.current) setModalOpen(false); }}');
     }
     // Reviewed purchase form branch-scope migration: the existing selector is
     // now limited to authorized aggregate branches and locked after item selection.
     // A single branch is shown read-only; product selection gains an accessible label.
     // The actual scoped controls are verified by finance-branch-selector.spec.ts
     // and premier-purchase-quick-entry.test.tsx.
     if (baseline.file.endsWith('/PurchasesPage.tsx')) {
       // Same purchase dialog, exact title and close action. A pending
       // independently confirmed catalogue creation must also finish before
       // closing or switching the draft. Browser fixture holds the native
       // create response and checks both dialog close controls are disabled.
       if (fingerprint === "Modal onClose={() => { if (!purchaseSaveLock.current) { setModalOpen(false); setEditingPurchase(null); } }} | title={editingPurchase ? (lang === 'ar' ? `تعديل فاتورة ${editingPurchase.invoice_number}` : `Edit ${editingPurchase.invoice_number}`) : t('purchaseInvoice')}") {
         reviewedActionMapping = fingerprint.replace('!purchaseSaveLock.current)', '!purchaseSaveLock.current && !scanCreateLock.current)');
       }
       if (fingerprint === "Select onChange={(e) => { const nextBranchId = e.target.value; setForm({ ...form, branch_id: nextBranchId, supplier_id: suppliers.find((supplier) => supplier.branch_id === nextBranchId)?.id || '', warehouse_id: warehouses.find((warehouse) => warehouse.branch_id === nextBranchId)?.id || '', }); }} | value={form.branch_id}") {
         reviewedActionMapping = "Select onChange={(e) => { const nextBranchId = e.target.value; if (!branchScope.selectedBranchSet.has(nextBranchId) || hasSelectedLines || purchaseSaving || scanCreateLock.current) return; setForm(prev => ({ ...prev, branch_id: nextBranchId, supplier_id: '', warehouse_id: '' })); }} | value={form.branch_id}";
       }
       if (fingerprint === "select onChange={(e) => updateLine(i, 'product_id', e.target.value)} | value={l.product_id}") {
         reviewedActionMapping = "select aria-label={`${t('product')} ${i + 1}`} | onChange={(e) => updateLine(i, 'product_id', e.target.value)} | value={l.product_id}";
       }
     }
     // Reviewed overview picker consolidation: unchanged directory action and
     // test ID; the former duplicate dropdown is replaced by this clearly
     // named, keyboard-accessible primary chooser (sales-ant-pilot.spec.ts).
     if (baseline.file.endsWith('/ReportsCenterPage.tsx') &&
         fingerprint === 'button data-testid="toggle-reports-directory" | onClick={() => setShowDirectory(true)}') {
       reviewedActionMapping = "button aria-label={isAr ? 'اختر التقرير' : 'Select report'} | data-testid=\"toggle-reports-directory\" | onClick={() => setShowDirectory(true)}";
     }

     // Reports reference layout: keep the full original filter callback fingerprint
     // and add only the newly reachable Cancel action. The column control keeps
     // its original open action and has an accessible name. The old dates modal
     // is now the anchored dialog with the same close/title; manual date input
     // changes additionally synchronize the visible calendar and reset errors.
     // Original date presets/reset/apply, scope and report choice remain audited.
     // Actual calendar/keyboard and report outputs: sales-ant-pilot.spec.ts,
     // mobile-sidebar-scroll.spec.ts and recorded-modifier-sales-page.test.tsx.
     if (baseline.file === 'src/features/reporting/pages/ReportsPage.tsx') {
       if (fingerprint === "ReportFilterBar onBranchFilterChange={() => undefined} | onFilterChange={(dim, value) => { setFilters((prev) => ({ ...prev, [dim]: value })); setFiltersDirty(true); }} | onFinancialSelect={(key) => navigate(\`/financial-reports?view=\${key}&from=\${from}&to=\${to}\`)} | onFromChange={(value) => { setFrom(value); setPeriod('custom'); setFiltersDirty(true); }} | onPeriodChange={(key) => applyPeriod(key as PeriodKey)} | onReportTypeChange={standalone ? undefined : handleReportTypeSelect} | onRunReport={runReport} | onToChange={(value) => { setTo(value); setPeriod('custom'); setFiltersDirty(true); }}") {
         reviewedActionMapping = fingerprint.replace(' | onFilterChange=', ' | onCancel={closeDetailFilters} | onFilterChange=');
       }
       if (fingerprint === 'button data-testid="report-output-actions" | onClick={() => setReportToolsOpen(true)}') {
         reviewedActionMapping = "button aria-label={lang==='ar'?'الأعمدة':'Columns'} | data-testid=\"report-output-actions\" | onClick={() => setReportToolsOpen(true)}";
       }
     }
     if (baseline.file === 'src/features/reporting/pages/ReportsCenterPage.tsx') {
       if (fingerprint === 'button data-testid="toggle-reports-filters" | onClick={() => { setDraftFrom(dateRange.from); setDraftTo(dateRange.to); setPeriodError(false); setFiltersOpen(true); }}') {
         reviewedActionMapping = 'button data-testid="toggle-reports-filters" | onClick={() => { if(filtersOpen){setFiltersOpen(false);return;} setDraftFrom(dateRange.from);setDraftTo(dateRange.to); setCalendarMonth(reportCalendarMonth(dateRange.to)??today.slice(0,7));setChoosingEnd(false); setPeriodError(false);setFiltersOpen(true); }}';
       }
       if (fingerprint === "Modal onClose={() => setFiltersOpen(false)} | title={isAr ? 'فترة مخصّصة' : 'Custom dates'}") {
         reviewedActionMapping = fingerprint.replace('Modal ', 'ReportAnchoredPopover ');
       }
       if (fingerprint === 'input onChange={(event) => setDraftFrom(event.target.value)} | value={draftFrom}') {
         reviewedActionMapping = 'input onChange={event=>{setDraftFrom(event.target.value);const next=reportCalendarMonth(event.target.value);if(next)setCalendarMonth(next);setChoosingEnd(false);setPeriodError(false);}} | value={draftFrom}';
       }
       if (fingerprint === 'input onChange={(event) => setDraftTo(event.target.value)} | value={draftTo}') {
         reviewedActionMapping = 'input onChange={event=>{setDraftTo(event.target.value);const next=reportCalendarMonth(event.target.value);if(next)setCalendarMonth(next);setChoosingEnd(false);setPeriodError(false);}} | value={draftTo}';
       }
     }
     // Keep both create-user controls; protect a pending submission and clear
     // only a role that cannot be granted in the newly selected branch.
     // The real owner form is covered by owner-user-creation.test.tsx.
     if (baseline.file.endsWith('/UsersPage.tsx')) {
       // Preserve edit dialog and cancel actions while adding single-submit lock.
       if (fingerprint === "Modal onClose={() => setModalOpen(false)} | title={t('edit')}") reviewedActionMapping = "Modal onClose={closeEdit} | title={t('edit')}";
       if (fingerprint === "button onClick={() => setModalOpen(false)}") reviewedActionMapping = "button onClick={closeEdit}";
       if (fingerprint === "Select onChange={(e) => { const branchId = e.target.value; setForm({ ...form, branch_id: branchId }); setBranchAccessIds((ids) => ensurePrimaryBranch(ids, branchId)); }} | value={form.branch_id}") {
         reviewedActionMapping = "Select onChange={(e) => { const branchId = e.target.value; setForm({ ...form, branch_id: branchId, role: editRoleOptions(branchId).includes(form.role) ? form.role : '' }); setBranchAccessIds((ids) => ensurePrimaryBranch(ids, branchId)); }} | value={form.branch_id}";
       }
       if (fingerprint === "Modal onClose={() => setAddModal(false)} | title={t('addUser')}") {
         reviewedActionMapping = "Modal onClose={() => { if (!createInFlight.current) setAddModal(false); }} | title={t('addUser')}";
       }
       if (fingerprint === "Select onChange={(e) => { const branchId = e.target.value; setAddForm({ ...addForm, branch_id: branchId }); setBranchAccessIds(branchId ? [branchId] : []); }} | value={addForm.branch_id}") {
         reviewedActionMapping = "Select onChange={(e) => { const branchId = e.target.value; const role = createRoleOptions(branchId).includes(addForm.role) ? addForm.role : ''; setAddForm({ ...addForm, branch_id: branchId, role }); setBranchAccessIds(branchId ? [branchId] : []); }} | value={addForm.branch_id}";
       }
     }
     // Same three shift-close controls; retire stale dialog verification and
     // keep actual cash blank until explicitly entered. Exact behavioral
     // regression: shift-zreport-print-no-popup.test.tsx (including zero,
     // negative, failed/mismatched read and ordinary branch change).
     if (baseline.file === 'src/features/trade/pages/ShiftsPage.tsx') {
       if (fingerprint === "Modal onClose={() => { if (!closing) { setCloseTarget(null); setCloseBlock(null); } }} | title={isAr ? 'إغلاق الوردية' : t('closeShift')}") {
         reviewedActionMapping = "Modal onClose={() => { if (!closing) dismissClose(); }} | title={isAr ? 'إغلاق الوردية' : t('closeShift')}";
       }
       if (fingerprint === 'Input onChange={(e) => setCloseForm({ ...closeForm, actual_amount: Number(e.target.value) })} | value={String(closeForm.actual_amount)}') {
         reviewedActionMapping = 'Input onChange={(e) => setCloseForm({ ...closeForm, actual_amount: e.target.value })} | value={closeForm.actual_amount}';
       }
       if (fingerprint === 'Button onClick={() => { setCloseTarget(null); setCloseBlock(null); }}') {
         reviewedActionMapping = 'Button onClick={dismissClose}';
       }
     }
     // Raw-material register safety: preserve the same selector and quantity
     // input with their exact value bindings. The selected scope follows the
     // header, and an empty adjustment stays empty instead of becoming zero.
     // Behavior is covered by raw-materials-operational-tabs.test.tsx.
     if (baseline.file === 'src/features/manufacturing/pages/RawMaterialsPage.tsx') {
       if (fingerprint === 'Select onChange={(e) => setStockBranch(e.target.value)} | value={stockBranch}') {
         reviewedActionMapping = 'Select onChange={(e) => setStockSelection({ header: branchFilter, branch: e.target.value })} | value={stockBranch}';
       }
       if (fingerprint === 'Input onChange={(e) => setAdjustQty(parseFloat(e.target.value) || 0)} | value={adjustQty}') {
         reviewedActionMapping = 'Input onChange={(e) => setAdjustQty(e.target.value)} | value={adjustQty}';
       }
     }
     if(Math.max(current.records[reviewedActionMapping]??0,current.records[financeScopeMapping]??0,current.records[fingerprint]??0,current.records[countMapping]??0,current.records[amountMapping]??0,current.records[customerBalanceMapping]??0,current.records[treasuryBalanceMapping]??0,current.records[namedAction]??0)<count)missing.push(baseline.file+' '+fingerprint);
   }
   for(const id of baseline.testIds) {
     // Exactly the removed bar-chart surface, not any report action or table.
     if (baseline.file === 'src/features/reporting/pages/ReportsPage.tsx' && id === '"premier-report-chart"') {
       if (current.testIds.includes(id)) missing.push(baseline.file+' retired report decoration testId '+id);
       continue;
     }
     if(!current.testIds.includes(id))missing.push(baseline.file+' testId '+id);
   }
 }
 const inventory=JSON.parse(fs.readFileSync(inventoryFile,'utf8'));
 for(const page of inventory.pages)if(!fs.existsSync(page.file))missing.push('page '+page.file);
 if(missing.length){console.error('Removed/changed protected UI surface:',missing);process.exit(1)}
 console.log('PASS: all',inventory.pages.length,'baseline page files remain; protected JSX fingerprints and test IDs preserved for',baselines.map(b=>path.basename(b.file)+': '+Object.keys(b.records).length+' / '+b.testIds.length).join(', ')+'. This is a source guard, not functional proof.');
}
