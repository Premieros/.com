import { beforeEach, expect, it, vi } from 'vitest';
import { loadSalesByProductItems, loadTopConsumedProductItems } from '@/features/reporting/services/reportInventoryLoaders';

const mocks = vi.hoisted(() => ({
  from: vi.fn(), select: vi.fn(), gte: vi.fn(), lt: vi.fn(), order: vi.fn(), in: vi.fn(), eq: vi.fn(), range: vi.fn(),
}));
vi.mock('@/api', () => ({ supabase: { from: mocks.from } }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.from.mockReturnValue(mocks);
  for (const method of [mocks.select, mocks.gte, mocks.lt, mocks.order, mocks.in, mocks.eq]) method.mockReturnValue(mocks);
  mocks.range.mockResolvedValue({ data: [], error: null });
});

const period = { branchId: null, branchIds: ['branch-1'], fromTs: '2025-01-01T00:00:00Z', toExclusiveTs: '2026-01-01T00:00:00Z' };

it('restricts both product reports to the branch and period before paging rows', async () => {
  await loadSalesByProductItems({ ...period, filters: { category: 'food', product: 'tea' } });
  expect(mocks.select.mock.calls[0][0]).toContain('product:products(name,category_id)');
  expect(mocks.eq).not.toHaveBeenCalled();
  await loadTopConsumedProductItems({ ...period, filters: { category: 'food' } });
  expect(mocks.select.mock.calls[1][0]).toContain('product:products!inner(name)');
  for (const [select] of mocks.select.mock.calls) expect(select).toContain('sale:sales!inner');
  expect(mocks.gte).toHaveBeenNthCalledWith(1, 'sale.created_at', period.fromTs);
  expect(mocks.gte).toHaveBeenNthCalledWith(2, 'sale.created_at', period.fromTs);
  expect(mocks.lt).toHaveBeenNthCalledWith(1, 'sale.created_at', period.toExclusiveTs);
  expect(mocks.lt).toHaveBeenNthCalledWith(2, 'sale.created_at', period.toExclusiveTs);
  expect(mocks.in).toHaveBeenNthCalledWith(1, 'sale.branch_id', period.branchIds);
  expect(mocks.in).toHaveBeenNthCalledWith(2, 'sale.branch_id', period.branchIds);
  expect(mocks.eq).toHaveBeenCalledWith('product.category_id', 'food');
  expect(mocks.order).toHaveBeenCalledWith('id');
  expect(mocks.range).toHaveBeenCalledTimes(2);
});

it('does not issue an unscoped report read', async () => {
  expect(await loadSalesByProductItems({ ...period, branchIds: [], filters: {} })).toEqual([]);
  expect(mocks.range).not.toHaveBeenCalled();
});
