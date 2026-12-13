import { beforeEach, expect, it, vi } from 'vitest';
import { loadSalesByProductSummary } from '@/features/reporting/services/reportInventoryLoaders';
const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/api/domains/reporting', () => ({ reporting: { getSalesByProductReport: mocks.rpc } }));
vi.mock('@/api', () => ({ supabase: {} }));

const scope = { branchId: null, branchIds: ['b1', 'b2'], fromTs: '2025-01-01T00:00:00+02:00',
  toExclusiveTs: '2026-01-01T00:00:00+02:00', filters: { product: 'product', category: 'category', status: 'completed', warehouse: 'warehouse' } };
const row = { branch_id: 'b2', product_id: 'product', product_name: 'Product', quantity: 2, net_cents: 1201 };
beforeEach(() => vi.resetAllMocks());

it('passes the complete scoped period and product filters to the server', async () => {
  mocks.rpc.mockResolvedValue({ data: [row], error: null });
  expect(await loadSalesByProductSummary(scope)).toEqual([row]);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith({
    p_branch_ids: scope.branchIds, p_from: scope.fromTs, p_to: scope.toExclusiveTs,
    p_warehouse_id: 'warehouse', p_cashier_id: null, p_customer_id: null, p_order_type: null,
    p_payment_method: null, p_status: 'completed', p_product_id: 'product', p_category_id: 'category',
  });
});

it('uses legacy mode only if the server function is missing', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202' } })
    .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'forbidden' } })
    .mockResolvedValueOnce({ data: [{ ...row, branch_id: 'outside' }], error: null });
  expect(await loadSalesByProductSummary(scope)).toBeNull();
  await expect(loadSalesByProductSummary(scope)).rejects.toThrow('FINANCIAL_REPORT_INCOMPLETE');
  await expect(loadSalesByProductSummary(scope)).rejects.toThrow('INVALID_PAYLOAD');
});
