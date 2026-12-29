import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const menu = read('src/core/navigation/menu.config.ts');
const layout = read('src/components/Layout.tsx');
const center = read('src/features/reporting/pages/ReportsCenterPage.tsx');
const detail = read('src/features/reporting/pages/ReportsPage.tsx');
const showcase = read('src/features/reporting/components/ReportsShowcase.tsx');
const kpis = read('src/features/reporting/components/ReportsExecutiveKpis.tsx');
const full = read('src/features/reporting/pages/ReportFullPage.tsx');
const routes = read('src/app/routes.tsx');

describe('Dedicated Reports Center navigation and reference-inspired UI', () => {
  it('adds the primary sidebar entry, protected by the existing reporting permissions and route', () => {
    expect(menu).toContain("id: 'reports', route: APP_ROUTES.reports, icon: 'reports'");
    expect(menu).toContain("label: { ar: 'التقارير', en: 'Reports' }");
    expect(center).toContain("title={isAr ? 'التقارير' : 'Reports'}");
    expect(center).toContain('primaryAction={<div data-testid="report-picker-row"');
    expect(menu).toContain("permissionsAny: ['reports.view', 'reports.financial'], group: 'main'");
    expect(layout).toContain('data-testid={`nav-item-${item.id}`}');
    expect(layout).toContain('const fullWidthContent = true');
  });

  it('keeps the global sidebar styling identical across reporting and other routes', () => {
    // Reports can have their own internal directory, but must not restyle the app shell.
    expect(layout).toContain('const fullWidthContent = true');
    expect(layout).toContain('data-testid="app-sidebar"');
    expect(layout).toContain('tone="navy"');
    expect(layout).not.toContain('style={isReportsWorkspace');
    expect(layout).not.toContain("isReportsWorkspace ? 'text-violet-300'");
    expect(layout).not.toContain("isReportsWorkspace ? 'text-slate-300");
    expect(layout).not.toContain("isReportsWorkspace ? (isActive");
    // Nested detail routes share the same active styling as their parent.
    expect(layout).toContain("location.pathname.startsWith(`${item.route}/`)");
    expect(layout).toContain("aria-current={activeSidebarItem?.id === item.id ? 'page' : undefined}");
    expect(layout).toContain("bg-ui-primary font-semibold text-ui-primary-fg");
  });

  it('retains current reporting engines and places the report directory in an optional picker', () => {
    expect(full).toContain('<FinancialReportsPage hideViewPicker compactFilters key={routePeriodKey}');
    expect(full).toContain('<ReportsPage key={allowedReport.key}');
    expect(center).toContain('data-testid="premier-reports-directory"');
    expect(center).toContain('data-testid="toggle-reports-directory"');
    expect(center).toContain('data-testid="reports-collapsible-directory"');
    expect(center).toContain('className="relative min-w-0"');
    expect(center).toContain('data-testid="premier-reports-content"');
    expect(center).toContain("dir={isAr ? 'rtl' : 'ltr'}");
    expect(center).toContain("report.permissions.every");
    expect(center).toContain('businessReportAllowed(runtime');
    expect(center).toContain('useBranchScope()');
    expect(center).toContain('branchScope.selectedBranchIds.length === 0');
  });

  it('lists only the authorized reports in one searchable favorites picker', () => {
    expect(center).toContain('permittedOperational');
    expect(center).toContain('filteredOperational');
    expect(center).toContain('filteredFinancial');
    expect(center).toContain('data-testid="apply-summary-filters"');
    expect(center).toContain('data-testid="reports-filters-popup"');
    expect(center.match(/<ReportTypeSelect isAr=/g)).toHaveLength(1);
    expect(center).toContain('operational={permittedOperational} financial={permittedFinancial} special={permittedSpecial} onPick={openReport}');
    expect(center).toContain('{hasSelection ? <ReportFullPage embedded');
    expect(full).toContain('{!embedded && <PageHeader');
    expect(center).toContain('canAccessPath(APP_ROUTES.consumptionReport)');
    expect(center).toContain('canAccessPath(APP_ROUTES.orderHours)');
    expect(center).toContain("can('reports.costing')");
    expect(center).toContain('data-testid="open-consumption-workspace"');
    expect(center).toContain('data-testid="open-month-review"');
    expect(center.match(/data-testid="toggle-reports-directory"/g)).toHaveLength(1);
    expect(center).toContain('primaryAction={<div data-testid="report-picker-row"');
    expect(center).toContain('<button type="button" data-testid="toggle-reports-directory"');
    expect(center).toContain('data-testid="reports-favorites-only"');
    expect(center).toContain('type="search"');
    expect(full).toContain('<ReportTypeSelect');
    expect(center).not.toContain('data-testid="reports-inline-directory"');
    expect(center).not.toContain('LEGACY_HIDDEN_REPORTS');
  });

  it('opens no dashboard or accounting summary until the user selects a report', () => {
    expect(center).not.toContain('ReportsShowcase');
    expect(center).not.toContain('ReportsExecutiveKpis');
    expect(center).not.toContain('loadDashboardSalesSnapshot');
    expect(center).toContain('Select a report and date range to view results or export to Excel');
  });

  it('uses the existing detailed-report handlers for header actions', () => {
    expect(full).toContain('standalone />');
    expect(routes).toContain('path="/reports/view"');
    expect(detail).toContain('data-testid="toggle-detail-filters"');
    expect(full).toContain('compactFilters key={routePeriodKey}');
    expect(detail).toContain('exportExcel: handleExportExcel');
    expect(detail).toContain('print: handlePrint');
    expect(detail).toContain('save: handleSaveCustomReport');
  });

  it('preserves the income statement validation implementation without mounting KPI decoration', () => {
    expect(kpis).toContain('assessIncomeReadiness(');
    expect(kpis).toContain('income-completion-checklist');
    expect(kpis).toContain('income-branch-values');
    expect(kpis).toContain('يلزم استكمال البيانات');
    expect(kpis).toContain('bg-gradient-to-br');
    expect(center).not.toContain('onVerifiedTotal={setVerifiedIncome}');
    expect(showcase).toContain('verifiedIncome: IncomeKpiVerified | null');
    expect(showcase).toContain('comparableIncome.cogs');
    expect(showcase).toContain('comparableIncome.net_income');
  });
});
