import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadDashboardSalesSnapshot } from '@/features/dashboard/services/dashboardSnapshot';

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/api', () => ({ reporting: { getDashboardSalesSnapshot: mocks.read } }));

const options = {
  branchId: 'branch-1',
  currentFrom: '2026-11-01T00:00:00Z',
  currentTo: '2026-11-09T00:00:00Z',
  previousFrom: '2026-10-23T00:00:00Z',
  previousTo: '2026-10-31T23:59:59Z',
  granularity: 'day' as const,
};

describe('Premier dashboard snapshot failure containment', () => {
  beforeEach(() => mocks.read.mockReset());

  it('keeps compatibility fallback for a missing snapshot RPC only', async () => {
    mocks.read.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'not found' } });
    await expect(loadDashboardSalesSnapshot(options)).resolves.toBeNull();
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  it('does not treat timeout as an empty snapshot eligible for expensive fallback', async () => {
    mocks.read.mockResolvedValue({ data: null, error: { code: '57014', message: 'statement timeout' } });
    await expect(loadDashboardSalesSnapshot(options)).rejects.toMatchObject({ code: '57014' });
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  it('does not convert permission failures to empty financial totals', async () => {
    mocks.read.mockResolvedValue({ data: null, error: { code: '42501', message: 'permission denied' } });
    await expect(loadDashboardSalesSnapshot(options)).rejects.toMatchObject({ code: '42501' });
  });

  it('rejects a malformed response instead of triggering fallback', async () => {
    mocks.read.mockResolvedValue({ data: null, error: null });
    await expect(loadDashboardSalesSnapshot(options)).rejects.toThrow('DASHBOARD_SNAPSHOT_INVALID');
  });

  it('parses a valid bounded snapshot as a successful result', async () => {
    mocks.read.mockResolvedValue({
      data: {
        current: { orders: 2, sales: 120, payments: 120, returns: 0, discounts: 0 },
        previous: { orders: 1, sales: 60, payments: 60, returns: 0, discounts: 0 },
        order_types: [],
        branches: [],
        recent_sales: [],
        top_products: [],
        current_series: [{ bucket: "2026-11-01", sales: 120 }],
        previous_series: [{ bucket: "2026-10-23", sales: 60 }],
        payment_methods: [{ branch_id: "branch-1", method: "cash", total: 120, count: 2 }],
        previous_payment_methods: [{ branch_id: "branch-1", method: "cash", total: 60, count: 1 }],
      },
      error: null,
    });
    await expect(loadDashboardSalesSnapshot(options)).resolves.toMatchObject({
      current: { orders: 2, sales: 120 },
      previous: { orders: 1, sales: 60 },
    });
  });

  it('rejects missing summary amounts and incomplete breakdowns instead of showing zero', async () => {
    const empty = { orders: 0, sales: 0, payments: 0, returns: 0, discounts: 0 };
    const data = { current: empty, previous: empty, order_types: [], branches: [], recent_sales: [],
      top_products: [], current_series: [], previous_series: [], payment_methods: [], previous_payment_methods: [] };
    mocks.read.mockResolvedValueOnce({ data: { ...data, current: { ...empty, sales: null } }, error: null })
      .mockResolvedValueOnce({ data: { ...data, current: { ...empty, sales: 120 } }, error: null })
      .mockResolvedValueOnce({ data: { ...data, previous_payment_methods: undefined }, error: null })
      .mockResolvedValueOnce({ data, error: null });
    for (let n = 0; n < 3; n++) {
      await expect(loadDashboardSalesSnapshot(options)).rejects.toThrow('DASHBOARD_SNAPSHOT_INVALID');
    }
    await expect(loadDashboardSalesSnapshot(options)).resolves.toMatchObject({ current: empty });
  });
  it('keeps recorded branches available without reporting them as the full scope', async () => {
    const zero = { orders: 0, sales: 0, payments: 0, returns: 0, discounts: 0 };
    const data = { current: zero, previous: zero, order_types: [], branches: [], recent_sales: [],
      top_products: [{ name: 'Tea', quantity: 3 }], current_series: [], previous_series: [],
      payment_methods: [], previous_payment_methods: [] };
    const onRecordedBranches = vi.fn();
    mocks.read.mockResolvedValueOnce({ data, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: '57014', message: 'timeout' } });
    await expect(loadDashboardSalesSnapshot({ ...options, branchIds: ['branch-1', 'branch-2'], onRecordedBranches }))
      .rejects.toMatchObject({ code: '57014' });
    expect(onRecordedBranches).toHaveBeenCalledWith([
      expect.objectContaining({ branchId: 'branch-1', snapshot: expect.objectContaining({ topProducts: [{ name: 'Tea', quantity: 3 }] }) }),
    ]);
  });

  it('keeps independently validated invoices when the summary is invalid, without retaining out-of-scope rows', async () => {
    const onRecordedSales = vi.fn();
    const sale = { id: 'one', branch_id: 'branch-1', created_at: options.currentFrom, total: 35, refunded_amount: null };
    mocks.read.mockResolvedValue({ error: null, data: {
      recent_sales: [sale, { ...sale, id: 'other', branch_id: 'different' }, { ...sale, id: 'bad', total: null }]
    } });
    await expect(loadDashboardSalesSnapshot({ ...options, onRecordedSales })).rejects.toThrow('DASHBOARD_SNAPSHOT_INVALID');
    expect(onRecordedSales).toHaveBeenCalledWith([expect.objectContaining({ id: 'one', total: 35 })]);
  });

  it('retries a transient connection failure once without converting it into zero sales', async () => {
    const zero = { orders: 0, sales: 0, payments: 0, returns: 0, discounts: 0 };
    mocks.read.mockResolvedValueOnce({ data: null, error: { code: 'PGRST001', message: 'connection unavailable' } })
      .mockResolvedValueOnce({ data: { current: zero, previous: zero, order_types: [], branches: [], recent_sales: [],
        top_products: [], current_series: [], previous_series: [], payment_methods: [], previous_payment_methods: [] },
      error: null });
    await expect(loadDashboardSalesSnapshot(options)).resolves.toMatchObject({ current: zero });
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });

});
