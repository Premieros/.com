import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const center = readFileSync(resolve(process.cwd(), 'src/features/reporting/pages/ReportsCenterPage.tsx'), 'utf8');
const full = readFileSync(resolve(process.cwd(), 'src/features/reporting/pages/ReportFullPage.tsx'), 'utf8');
const routeSource = readFileSync(resolve(process.cwd(), 'src/app/routes.tsx'), 'utf8');
const layout = readFileSync(resolve(process.cwd(), 'src/components/Layout.tsx'), 'utf8');
const branchSelector = readFileSync(resolve(process.cwd(), 'src/components/BranchScopeSelector.tsx'), 'utf8');
const report = readFileSync(resolve(process.cwd(), 'src/features/reporting/pages/ReportsPage.tsx'), 'utf8');

describe('Premier Reports Center: reuse, access and truthful presentation', () => {
  it('keeps the existing /reports entry and operational/financial report engines', () => {
    expect(center).toContain('data-testid="reports-header-actions"');
    expect(center).toContain('data-testid="unified-reports-center"');
    expect(full).toContain('<ReportsPage key={allowedReport.key}');
    expect(full).toContain('<FinancialReportsPage hideViewPicker compactFilters key={routePeriodKey}');
    expect(routeSource).toContain('path="/reports/view"');
    expect(center).toContain("const route = pathname === '/reports/view' ? pathname : '/reports'");
    expect(center).toContain('navigate(`${route}?${new URLSearchParams({ ...(report ?? {}), from:dates.from, to:dates.to })}`)');
    expect(center).toContain('{hasSelection ? <ReportFullPage embedded');
    expect(center.match(/<ReportTypeSelect heading/g)).toHaveLength(1);
    expect(routeSource).toContain('<Route path="/reports/view" element={<ProtectedRoute permissionsAny={["reports.view", "reports.financial"]}><ReportsCenterPage /></ProtectedRoute>} />');
    expect(center).toContain('data-testid="toggle-reports-filters"');
  });
  it('uses the existing registry and the organization and permission gates', () => {
    expect(center).toContain('REPORT_REGISTRY.filter');
    expect(center).toContain('report.permissions.every');
    expect(center).toContain('businessReportAllowed(runtime');
    expect(center).toContain('businessFinancialViewAllowed(runtime');
    expect(center).toContain('useBranchScope()');
    expect(center).toContain('branchScope.selectedBranchIds.length === 0');
    expect(center).not.toContain('<ReportsShowcase');
    expect(layout).toContain('data-testid="page-branch-wrapper"');
    expect(layout).toContain('!branchScope.loading && branchScope.organizationBranches.length > 0');
    expect(branchSelector).toContain('useBranchScope()');
    expect(branchSelector).toContain('scope.toggleBranch(branch.id)');
    expect(center).toContain("can('reports.financial')");
    expect(center).not.toContain('from(\'sales\')');
  });
  it('displays tabular results without charts, retaining export/print permissions', () => {
    expect(report).not.toContain('setChartData(');
    expect(report).not.toContain('premier-report-chart');
    expect(report).not.toContain("key:'graph'");
    expect(report).toContain('setData(rows)');
    expect(report).toContain('projectReportColumns(presentedRows, columns)');
    expect(report).toContain('!reportError');
    expect(report).toContain("can('reports.export')");
    expect(report).toContain("can('reports.print')");
    expect(report).toContain('<ReportFilterBar');
    expect(report).toContain('<CustomReportBar');
  });
});