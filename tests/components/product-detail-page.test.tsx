import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ProductDetailPage } from '@/features/catalog/pages/ProductDetailPage';

const fixture = vi.hoisted(() => {
  const authorization = { branchId: 'branch-a' };
  const from = vi.fn();
  const product = {
    id: 'product-a', branch_id: 'branch-a', name: 'صنف تجريبي', barcode: '001234567890',
    sale_price: 45, wholesale_price: 35, cost_price: 25, is_active: true, product_type: 'ready',
  };
  return { authorization, from, product };
});

vi.mock('@/api', () => ({ supabase: { from: fixture.from } }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'ar', t: (k: string) => k }) }));
vi.mock('@/context/SettingsContext', () => ({ useSettings: () => ({ effectiveSettings: () => ({ currency: 'EGP' }) }) }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => fixture.authorization.branchId }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => false }));
vi.mock('@/features/catalog/components/ProductDetailCompositionCopy', () => ({ ProductDetailCompositionCopy: () => <p>Composition area</p> }));
vi.mock('@/features/catalog/components/ProductDetailOptionGroups', () => ({ ProductDetailOptionGroups: () => <p>Option groups area</p> }));

afterEach(() => { cleanup(); fixture.from.mockReset(); fixture.authorization.branchId = 'branch-a'; });

function detail() {
  return <MemoryRouter initialEntries={['/products/product-a']}>
    <Routes><Route path="/products/:productId" element={<ProductDetailPage/>}/></Routes>
  </MemoryRouter>;
}

function productQuery() {
  const response = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn(() => Promise.resolve({ data: fixture.product, error: null })),
  };
  response.select.mockReturnValue(response);
  response.eq.mockReturnValue(response);
  return response;
}

it('opens a dedicated scoped detail page with product identifiers and distinct sections', async () => {
  const query = productQuery();
  const order = vi.fn().mockReturnValueOnce({ order: () => Promise.resolve({ data: [{ id: 'unit', unit_name: 'علبة', sale_price: 45, conversion_factor: 1, barcode: '00012345' }], error: null }) });
  fixture.from.mockImplementation(table => table === 'products' ? query : { select: () => ({ eq: () => ({ order }) }) });
  render(detail());
  expect(await screen.findByText('001234567890')).toBeTruthy();
  expect(screen.getByText('صنف تجريبي')).toBeTruthy();
  const units = screen.getByRole('table', { name: 'وحدات البيع' });
  expect(units).toHaveTextContent('علبة');
  expect(units).toHaveTextContent('×1');
  expect(units).toHaveTextContent('00012345');
  expect(screen.getByText('Composition area')).toBeTruthy();
  expect(screen.getByText('Option groups area')).toBeTruthy();
  expect(screen.queryByText('تعديل المنتج')).toBeNull();
  expect(query.eq.mock.calls).toEqual([['id', 'product-a'], ['branch_id', 'branch-a']]);
});

it('never opens product tools or requests its units for a record outside the active branch', async () => {
  fixture.authorization.branchId = 'branch-b';
  const query = productQuery();
  fixture.from.mockReturnValue(query);
  render(detail());
  expect(await screen.findByRole('alert')).toHaveTextContent('المنتج غير متاح في الفرع الحالي.');
  await waitFor(() => expect(fixture.from.mock.calls).toEqual([['products']]));
  expect(screen.queryByText('Composition area')).toBeNull();
  expect(screen.queryByText('Option groups area')).toBeNull();
});
