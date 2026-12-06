import { describe, expect, it } from 'vitest';
import { completeDashboardRows, dashboardNumber, sumDashboardRows } from '@/features/dashboard/services/dashboardCompleteness';

describe('dashboard completeness gates', () => {
  it('distinguishes matching genuine zero, missing count and truncated/error results', () => {
    expect(completeDashboardRows({ count: 0, data: [], error: null })).toEqual([]);
    expect(completeDashboardRows({ count: 5, data: [1, 2], error: null })).toBeNull();
    expect(completeDashboardRows({ count: null, data: [], error: null })).toBeNull();
    expect(completeDashboardRows({ count: 0, data: [], error: new Error('timeout') })).toBeNull();
  });

  it('publishes a sum only if every value is an explicit finite amount', () => {
    expect(sumDashboardRows([], dashboardNumber)).toBe(0);
    expect(sumDashboardRows([0, '12.50'], dashboardNumber)).toBe(12.5);
    expect(sumDashboardRows([0, null], dashboardNumber)).toBeNull();
    expect(sumDashboardRows([0, ''], dashboardNumber)).toBeNull();
    expect(sumDashboardRows(null, dashboardNumber)).toBeNull();
  });
});
