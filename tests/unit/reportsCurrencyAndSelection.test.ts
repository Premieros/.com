import { describe, expect, it } from 'vitest';
import { canonicalReportCurrency, sharedReportCurrency } from '@/features/reporting/reportCurrency';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('reports currency and detail selection', () => {
  it('recognizes production Egyptian pound aliases without exchange conversion', () => {
    expect(canonicalReportCurrency('EGP')).toBe('EGP');
    expect(canonicalReportCurrency(' L.E ')).toBe('EGP');
    expect(canonicalReportCurrency('ج.م')).toBe('EGP');
    expect(sharedReportCurrency(['EGP', 'L.E', 'EGP'])).toBe('EGP');
  });

  it('does not add truly mixed or missing currencies', () => {
    expect(sharedReportCurrency(['EGP', 'USD'])).toBeNull();
    expect(sharedReportCurrency(['EGP', null])).toBeNull();
    expect(sharedReportCurrency([])).toBeNull();
  });

  it('renders selected operational and financial report name in detail route', () => {
    const detail = readFileSync(resolve(process.cwd(), 'src/features/reporting/pages/ReportFullPage.tsx'), 'utf8');
    const report = readFileSync(resolve(process.cwd(), 'src/features/reporting/pages/ReportsPage.tsx'), 'utf8');
    const hub = readFileSync(resolve(process.cwd(), 'src/features/reporting/pages/ReportsCenterPage.tsx'), 'utf8');
    const picker = readFileSync(resolve(process.cwd(), 'src/features/reporting/components/ReportTypeSelect.tsx'), 'utf8');
    expect(detail).toContain('title={<ReportTypeSelect heading');
    expect(detail).toContain("value={isFinancial ? `financial:${financialView}` : type || 'unavailable'}");
    expect(detail).toContain('operational={permittedOperational} financial={permittedFinancial}');
    expect(detail).toContain('item.permissions.every(permission => can(permission as Permission))');
    expect(detail).toContain("can('reports.financial') ? FINANCIAL_REPORTS.filter(item => businessFinancialViewAllowed(runtime, item.key))");
    expect(picker).toContain("value={available ? value : 'unavailable'}");
    expect(picker).toContain('{isAr ? report.title : report.titleEn}');
    expect(picker).toContain('{isAr ? report.ar : report.en}');
    expect(detail).toContain('controlledReportType={allowedReport.key as ReportType}');
    expect(report).toContain('reportTypes.filter((item) => item.key === reportType)');
    expect(hub).toContain("const route = pathname === '/reports/view' ? pathname : '/reports'");
    expect(hub).toContain('navigate(`${route}?${new URLSearchParams({ ...(report ?? {}), from:dates.from, to:dates.to })}`)');
    expect(hub).toContain('{hasSelection ? <ReportFullPage embedded');
    expect(hub).toContain('value={selectionKey} operational={permittedOperational} financial={permittedFinancial}');
    expect(hub).toContain('onClick={() => openReport({ type: report.key })}');
  });
});
