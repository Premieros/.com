import { beforeEach, describe, expect, it, vi } from 'vitest';
import { combinePriorityEvidence, loadOutstandingBalances, loadPriorityIndicator } from '@/features/dashboard/services/priorityIndicators';

const api = vi.hoisted(() => ({ readAging: vi.fn(), readConsumption: vi.fn(), stock: vi.fn() }));
vi.mock('@/api', () => ({
  reporting: { getAgingSummary: api.readAging, getRecordedRawConsumptionReport: api.readConsumption },
  supabase: { from: api.stock },
}));

describe('dashboard priority indicators', () => {
  beforeEach(() => vi.resetAllMocks());

  it('distinguishes a recorded zero, a missing source and an available subtotal', () => {
    expect(combinePriorityEvidence([0])).toEqual({ value: 0, incomplete: false });
    expect(combinePriorityEvidence([125, null])).toEqual({ value: 125, incomplete: true });
    expect(combinePriorityEvidence([null, null])).toEqual({ value: null, incomplete: true });
  });

  it('loads both current balances from one as-of request per selected branch', async () => {
    const asOf = '2026-12-06';
    api.readAging.mockResolvedValueOnce({ data: { as_of: asOf, ar_open: 60, ap_open: 15 } });
    api.readAging.mockResolvedValueOnce({ data: { as_of: asOf, ar_open: 25, ap_open: null } });
    await expect(loadOutstandingBalances(['A', 'B'], asOf)).resolves.toEqual({
      credit: { value: 85, incomplete: false }, payables: { value: 15, incomplete: true },
    });
    expect(api.readAging.mock.calls).toEqual([[{ p_branch_id: 'A', p_as_of: asOf }], [{ p_branch_id: 'B', p_as_of: asOf }]]);
  });

  it('uses the recorded consumption summary, not the single row requested for transport', async () => {
    const from = '2026-12-01'; const to = '2026-12-06';
    api.readConsumption.mockResolvedValue({ data: { branch_id: 'A', pricing_basis: 'recorded_ledger', from, to,
      rows: [{ consumption_value: 3 }], summary: { total: 140 } } });
    await expect(loadPriorityIndicator('consumption', ['A'], from, to)).resolves.toEqual({ value: 140, incomplete: false });
    expect(api.readConsumption).toHaveBeenCalledWith({ p_branch_id: 'A', p_from_date: from, p_to_date: to, p_page: 0, p_page_size: 1 });
    await expect(loadPriorityIndicator('consumption', ['A'], '2026-12-02', to)).resolves.toEqual({ value: null, incomplete: true });
  });

  it('returns confirmed zero stock, consumption and balances, but does not substitute zero on a failed read', async () => {
    const day = '2026-12-06';
    const zero = { value: 0, incomplete: false };
    const query = { select: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), range: vi.fn() };
    api.stock.mockReturnValue(query);
    query.range.mockResolvedValueOnce({ count: 0, data: [], error: null });
    query.range.mockResolvedValueOnce({ count: 0, data: null, error: { message: 'timeout' } });
    api.readAging.mockResolvedValue({ data: { as_of: day, ar_open: 0, ap_open: 0 } });
    api.readConsumption.mockResolvedValue({ data: {
      branch_id: 'A', pricing_basis: 'recorded_ledger', from: day, to: day, rows: [], summary: { total: 0 },
    } });
    await expect(loadPriorityIndicator('stock', ['A'], day, day)).resolves.toEqual(zero);
    await expect(loadPriorityIndicator('consumption', ['A'], day, day)).resolves.toEqual(zero);
    await expect(loadOutstandingBalances(['A'], day)).resolves.toEqual({ credit: zero, payables: zero });
    await expect(loadPriorityIndicator('stock', ['A'], day, day)).resolves.toEqual({ value: null, incomplete: true });
  });

  it('does not treat inventory rows without an authoritative cost as true zero', async () => {
    const query = { select: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), range: vi.fn() };
    api.stock.mockReturnValue(query);
    query.range.mockResolvedValue({ count: 2, data: [
      { branch_id: 'A', item_type: 'raw', item_id: 'X', warehouse_id: 'W', quantity: 2, current_stock_value: 8, cost_source: 'published' },
      { branch_id: 'A', item_type: 'raw', item_id: 'Y', warehouse_id: 'W', quantity: 5, current_stock_value: 0, cost_source: 'unknown' },
    ] });
    await expect(loadPriorityIndicator('stock', ['A'], '', '')).resolves.toEqual({ value: 8, incomplete: true });
    expect(query.in).toHaveBeenCalledWith('branch_id', ['A']);
  });
});
