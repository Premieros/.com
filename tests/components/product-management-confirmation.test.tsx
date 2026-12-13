import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProductsPage } from '@/features/catalog/pages/ProductsPage';

const mock = vi.hoisted(() => ({
  notice: vi.fn(), log: vi.fn(), deleteResult: vi.fn(), archiveResult: vi.fn(),
  deleteFilter: vi.fn(), archiveFilter: vi.fn(), invalidate: vi.fn(), refresh: vi.fn(), create: vi.fn(), edit: vi.fn(),
}));
vi.mock('@/api', () => ({
  supabase: { from: (table: string) => {
    const read = {
      then: (resolve: (value: unknown) => void) => Promise.resolve(resolve({ data: table === 'product_units' ? [{ unit_name: 'box', unit_name_en: 'Box', conversion_factor: 1, sale_price: 5, cost_price: 3, is_base: false }] : [], error: null })),
      select: () => read, eq: () => read, not: () => read,
      order: async () => ({ data: table === 'raw_materials'
        ? [{ id: 'raw', name: 'Demo flour', branch_id: 'branch' }]
        : table === 'inventory_units'
          ? [{ id: 'unit', name: 'Demo mix', unit_type: 'manufactured', cost_price: 10, branch_id: 'branch' }]
          : [], error: null }),
      delete: () => write(mock.deleteResult, mock.deleteFilter),
      update: () => write(mock.archiveResult, mock.archiveFilter),
    };
    return read;
  } },
  catalog: { createProductOperational: mock.create, editProductOperational: mock.edit, getProductLiveCosts: async () => ({ data: [], error: null }),
    getProductOperationalComposition: async () => ({ data: null, error: null }),
    getProductDirectRawComponents: async () => ({ items: [], yield_quantity: 1, recipe_version: null }), },
}));
function write(result: () => unknown, filter: (key: string, value: string) => void) {
  const chain = { eq: (key: string, value: string) => { filter(key, value); return chain; }, select: () => chain, maybeSingle: async () => result() };
  return chain;
}

vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en', t: (s: string) => s }) }));
vi.mock('@/context/SettingsContext', () => ({ useSettings: () => ({ effectiveSettings: () => ({ currency: 'EGP' }) }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: mock.notice }) }));
vi.mock('@/lib/audit', () => ({ logAudit: mock.log }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => 'branch' }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [{ id: 'branch', name: 'Demo Branch' }] }) }));
vi.mock('@/components/RecordFocus', () => ({ RecordFocus: () => null, useRecordFocus: () => ({ id: null }) }));
vi.mock('@/core/offline/invalidatePosCatalogCache', () => ({ invalidatePosCatalogCache: mock.invalidate }));
vi.mock('@/core/modules/OrganizationModulesContext', () => ({ useOrganizationModules: () => ({
  runtime: { capabilities: new Set(['raw_materials', 'component_groups']), terminology: { item: { ar: 'صنف', en: 'Item' } }, runtimeFields: [] },
  canAccessPath: () => true,
}) }));
vi.mock('@/hooks/usePaginatedRows', () => ({ usePaginatedRows: () => ({
  rows: [{ id: 'p', name: 'Existing demo', barcode: 'OLD001', sku: 'SKU-001', branch_id: 'branch', sale_price: 5, cost_price: 3, is_active: true, product_type: 'ready' }],
  total: 1, loading: false, hasMore: false, refresh: mock.refresh,
}) }));
vi.mock('@/features/catalog/components/BarcodeProductImportDialog', () => ({ BarcodeProductImportDialog: () => null }));
vi.mock('@/components/Modal', () => ({ Modal: ({open,children}: {open: boolean; children: React.ReactNode}) => open ? <section>{children}</section> : null }));
vi.mock('@/components/ConfirmDialog', () => ({ ConfirmDialog: ({open,onConfirm}: {open:boolean; onConfirm:()=>void}) =>
  open ? <button onClick={onConfirm}>Confirm removal</button> : null }));

function open() { render(<MemoryRouter><ProductsPage /></MemoryRouter>); }
function remove() {
  fireEvent.click(screen.getAllByTitle('delete')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));
}
beforeEach(() => { vi.resetAllMocks(); });
afterEach(cleanup);

it('does not confirm or audit a zero-row product deletion or archival', async () => {
  mock.deleteResult.mockReturnValueOnce({ data: null, error: null });
  open(); remove();
  await waitFor(() => expect(mock.notice).toHaveBeenCalledWith(expect.stringContaining('not changed'), 'error'));
  expect(mock.log).not.toHaveBeenCalled();
  expect(mock.invalidate).not.toHaveBeenCalled();
  expect(mock.deleteFilter.mock.calls).toEqual([['id','p'],['branch_id','branch']]);
  mock.deleteResult.mockReturnValueOnce({ error: { code: '23503' } });
  mock.archiveResult.mockReturnValueOnce({ data: null, error: null });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));
  await waitFor(() => expect(mock.notice).toHaveBeenCalledTimes(2));
  expect(mock.log).not.toHaveBeenCalled();
  expect(mock.archiveFilter.mock.calls).toEqual([['id','p'],['branch_id','branch']]);
});

it('retains component selectors while resetting each successive product entry', async () => {
  mock.create.mockResolvedValue({ data: { success: true, product_id: 'new' } });
  open();
  fireEvent.click(screen.getByTestId('products-add'));
  const form = within(screen.getByTestId('product-quick-editor'));
  await waitFor(() => expect(form.getByRole('option', { name: 'Demo mix' })).toBeInTheDocument());
  expect(form.getByText('Demo flour', { selector: 'option' })).toBeInTheDocument();
  fireEvent.change(form.getByTestId('quick-product-name'), { target: { value: 'First demo' } });
  fireEvent.change(form.getByTestId('quick-product-barcode'), { target: { value: '000111' } });
  fireEvent.click(form.getByRole('button', { name: 'Save and add another' }));
  await waitFor(() => expect(form.getByTestId('quick-product-name')).toHaveValue(''));
  expect(form.getByTestId('quick-product-barcode')).toHaveValue('');
  expect(form.getByText('Demo flour', { selector: 'option' })).toBeInTheDocument();
  expect(form.getByRole('option', { name: 'Demo mix' })).toBeInTheDocument();
  expect(mock.create).toHaveBeenCalledOnce();
  expect(mock.invalidate).toHaveBeenCalledWith('branch');
});

it('keeps the product entry open and does not claim success after a rejected create', async () => {
  mock.create.mockResolvedValue({ data: null, error: { message: 'DUPLICATE_ROW' } });
  open();
  fireEvent.click(screen.getByTestId('products-add'));
  const form = within(screen.getByTestId('product-quick-editor'));
  fireEvent.change(form.getByTestId('quick-product-name'), { target: { value: 'Duplicate demo' } });
  fireEvent.change(form.getByTestId('quick-product-barcode'), { target: { value: '000222' } });
  fireEvent.click(form.getByRole('button', { name: 'Save and add another' }));
  await waitFor(() => expect(mock.notice).toHaveBeenCalledWith('DUPLICATE_ROW', 'error'));
  expect(form.getByTestId('quick-product-name')).toHaveValue('Duplicate demo');
  expect(form.getByTestId('quick-product-barcode')).toHaveValue('000222');
  expect(mock.invalidate).not.toHaveBeenCalled();
  expect(mock.refresh).not.toHaveBeenCalled();
});

it('shows the barcode alongside SKU and sends a barcode-only edit without replacing unchanged units', async () => {
  mock.edit.mockResolvedValue({ data: { success: true, product_id: 'p' } });
  open();
  expect(screen.getByText('OLD001', { selector: 'bdi' })).toBeInTheDocument();
  expect(screen.getByText(/SKU-001/)).toBeInTheDocument();
  fireEvent.click(screen.getAllByTitle('edit')[0]);
  const form = within(await screen.findByTestId('product-quick-editor'));
  fireEvent.change(form.getByTestId('quick-product-barcode'), { target: { value: '  000NEW02  ' } });
  fireEvent.click(form.getByRole('button', { name: 'save' }));
  await waitFor(() => expect(mock.edit).toHaveBeenCalledOnce());
  expect(mock.edit).toHaveBeenCalledWith(expect.objectContaining({
    p_product_id: 'p', p_branch_id: 'branch', p_units: null,
    p_product: expect.objectContaining({ barcode: '000NEW02', sku: 'SKU-001' }),
  }));
  await waitFor(() => expect(mock.refresh).toHaveBeenCalledOnce());
});
