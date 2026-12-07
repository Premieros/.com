import { describe, expect, it } from 'vitest';
import { completeDashboardRows, dashboardNumber, sumDashboardRows, summarizeDashboardOpenOrders } from '@/features/dashboard/services/dashboardCompleteness';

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

describe('dashboard open order value', () => {
  it('sums saved totals once per nonempty order and excludes empty shells', () => {
    expect(summarizeDashboardOpenOrders(
      [{ id: 'a', total: '120.50' }, { id: 'b', total: 30 }, { id: 'empty', total: 999 }],
      [{ order_id: 'a', quantity: 1 }, { order_id: 'a', quantity: 2 }, { order_id: 'b', quantity: 1 }, { order_id: 'empty', quantity: 0 }],
    )).toEqual({ value: 150.5, count: 2, issue: null });
  });
  it('returns true zero when no operational orders exist', () => {
    expect(summarizeDashboardOpenOrders([], [])).toEqual({ value: 0, count: 0, issue: null });
    expect(summarizeDashboardOpenOrders([{ id: 'a', total: null }], [])).toEqual({ value: 0, count: 0, issue: null });
  });
  it('does not turn missing totals or invalid quantities into zero', () => {
    expect(summarizeDashboardOpenOrders([{ id: 'a', total: null }], [{ order_id: 'a', quantity: 1 }]))
      .toEqual({ value: null, count: 1, issue: 'invalid' });
    expect(summarizeDashboardOpenOrders([{ id: 'a', total: 100 }], [{ order_id: 'a', quantity: null }]))
      .toEqual({ value: null, count: null, issue: 'invalid' });
    expect(summarizeDashboardOpenOrders([{ id: 'a', total: -10 }], [{ order_id: 'a', quantity: 1 }]).value).toBeNull();
  });
  it('rejects duplicate or unrelated records rather than double counting', () => {
    expect(summarizeDashboardOpenOrders([{ id: 'a', total: 10 }, { id: 'a', total: 10 }], []).issue).toBe('incomplete');
    expect(summarizeDashboardOpenOrders([{ id: 'a', total: 10 }], [{ order_id: 'other', quantity: 1 }]).issue).toBe('invalid');
  });
});
