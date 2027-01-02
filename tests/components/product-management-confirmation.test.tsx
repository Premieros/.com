import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProductsPage } from '@/features/catalog/pages/ProductsPage';

const mock = vi.hoisted(() => ({
  actorId: 'fixture-operator', notice: vi.fn(), log: vi.fn(), rpc: vi.fn(), invalidate: vi.fn(), refresh: vi.fn(), create: vi.fn(), edit: vi.fn(), listing: vi.fn(), rawComponents: vi.fn(),
}));
vi.mock('@/api', () => ({
  supabase: { rpc: mock.rpc, from: (table: string) => {
    const read = {
      then: (resolve: (value: unknown) => void) => Promise.resolve(resolve({ data: table === 'product_units' ? [{ unit_name: 'box', unit_name_en: 'Box', conversion_factor: 1, sale_price: 5, cost_price: 3, is_base: false }] : [], error: null })),
      select: () => read, eq: () => read, not: () => read,
      order: async () => ({ data: table === 'raw_materials'
        ? [{ id: 'raw', name: 'Demo flour', branch_id: 'branch' }]
        : table === 'inventory_units'
          ? [{ id: 'unit', name: 'Demo mix', unit_type: 'manufactured', cost_price: 10, branch_id: 'branch' }]
          : [], error: null }),
    };
    return read;
  } },
  catalog: { createProductOperational: mock.create, editProductOperational: mock.edit, getProductLiveCosts: async () => ({ data: [], error: null }),
    getProductOperationalComposition: async () => ({ data: null, error: null }),
    getProductDirectRawComponents: mock.rawComponents, },
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user:{ id:mock.actorId, role:'owner' } }) }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en', t: (s: string) => s }) }));
vi.mock('@/context/SettingsContext', () => ({ useSettings: () => ({ effectiveSettings: () => ({ currency: 'EGP' }) }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: mock.notice }) }));
vi.mock('@/lib/audit', () => ({ logAudit: mock.log }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => 'branch' }));
// The default view is now the real DataTable; retain the same single-branch fixture.
vi.mock('@/lib/branchScope', () => ({ useBranchScope: () => ({ branches: [{ id: 'branch', name: 'Demo Branch' }], selectedBranchIds: ['branch'], selectedBranchSet: new Set(['branch']), scopeKey: 'branch' }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [{ id: 'branch', name: 'Demo Branch' }] }) }));
vi.mock('@/components/RecordFocus', async (importOriginal) => ({ ...await importOriginal<typeof import('@/components/RecordFocus')>(), RecordFocus: () => null }));
vi.mock('@/core/offline/invalidatePosCatalogCache', () => ({ invalidatePosCatalogCache: mock.invalidate }));
vi.mock('@/core/modules/OrganizationModulesContext', () => ({ useOrganizationModules: () => ({
  runtime: { capabilities: new Set(['raw_materials', 'component_groups']), terminology: { item: { ar: 'صنف', en: 'Item' } }, runtimeFields: [] },
  canAccessPath: () => true,
}) }));
vi.mock('@/hooks/usePaginatedRows', () => ({ usePaginatedRows: (options: {filters?: {column:string;value:unknown}[]}) => {
  mock.listing(options);
  const active = { id: 'p', name: 'Existing demo', barcode: 'OLD001', sku: 'SKU-001', branch_id: 'branch', sale_price: 5, cost_price: 3, is_active: true, product_type: 'ready' };
  const includeArchived = !options.filters?.some(f => f.column === 'is_active' && f.value === true);
  const rows = includeArchived ? [active, {...active,id:'a',name:'Archived demo',barcode:'OLD002',is_active:false}] : [active];
  return { rows, total: rows.length, loading:false, hasMore:false, refresh:mock.refresh };
} }));
vi.mock('@/features/catalog/components/BarcodeProductImportDialog', () => ({ BarcodeProductImportDialog: () => null }));
vi.mock('@/components/Modal', () => ({ Modal: ({open,children}: {open: boolean; children: React.ReactNode}) => open ? <section>{children}</section> : null }));
vi.mock('@/components/ConfirmDialog', () => ({ ConfirmDialog: ({open,onConfirm}: {open:boolean; onConfirm:()=>void}) =>
  open ? <button onClick={onConfirm}>Confirm removal</button> : null }));

function open() { render(<MemoryRouter><ProductsPage /></MemoryRouter>); }
function remove() {
  fireEvent.click(screen.getAllByTitle('delete')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));
}
beforeEach(() => { mock.actorId='fixture-operator'; vi.resetAllMocks(); mock.rawComponents.mockResolvedValue({items:[],yield_quantity:1,recipe_version:null}); });
afterEach(cleanup);

it('does not confirm a failed delete and archives a referenced item through the guarded RPC', async () => {
  mock.rpc.mockResolvedValueOnce({ data: { success: false, error: 'PRODUCT_NOT_CHANGED' }, error: null });
  open(); remove();
  await waitFor(() => expect(mock.notice).toHaveBeenCalledWith('PRODUCT_NOT_CHANGED', 'error'));
  expect(mock.log).not.toHaveBeenCalled();
  expect(mock.invalidate).not.toHaveBeenCalled();
  expect(mock.rpc).toHaveBeenCalledWith('delete_or_archive_product', { p_product_id: 'p', p_branch_id: 'branch' });
  mock.rpc.mockResolvedValueOnce({ data: { success: true, action: 'archived', product_id: 'p' }, error: null });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }));
  await waitFor(() => expect(mock.notice).toHaveBeenCalledWith(expect.stringContaining('Historical invoices and movements are preserved'), 'success'));
  expect(mock.log).toHaveBeenCalledWith('update', 'products', 'p', { is_active: false, reason: 'referenced_record_archived' });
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
  // Not in the active raw options returned by the branch anymore.
  mock.rawComponents.mockResolvedValue({items:[{raw_material_id:'old-raw',quantity:2,wastage_percent:0}],yield_quantity:1,recipe_version:7});
  open();
  const table = within(screen.getByTestId('data-table-scroll'));
  expect(table.getByText('OLD001', { selector: 'bdi' })).toBeInTheDocument();
  expect(table.getByText('SKU: SKU-001', { selector: 'bdi' })).toBeInTheDocument();
  fireEvent.click(screen.getAllByTitle('edit')[0]);
  const form = within(await screen.findByTestId('product-quick-editor'));
  fireEvent.change(form.getByTestId('quick-product-barcode'), { target: { value: '  000NEW02  ' } });
  fireEvent.click(form.getByRole('button', { name: 'save' }));
  await waitFor(() => expect(mock.edit).toHaveBeenCalledOnce());
  expect(mock.edit).toHaveBeenCalledWith(expect.objectContaining({
    p_product_id: 'p', p_branch_id: 'branch', p_units: null, p_items:null, p_links:null, p_legacy:null,
    p_product: expect.objectContaining({ barcode: '000NEW02', sku: 'SKU-001' }),
  }));
  await waitFor(() => expect(mock.refresh).toHaveBeenCalledOnce());
});

it('keeps archived products out of server pagination unless explicitly shown', () => {
  open();
  expect(mock.listing).toHaveBeenLastCalledWith(expect.objectContaining({
    filters:[{column:'is_active',value:true}],
  }));
  expect(screen.queryByText('Archived demo')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox',{name:'Show inactive items'}));
  expect(mock.listing).toHaveBeenLastCalledWith(expect.objectContaining({filters:undefined}));
  expect(within(screen.getByTestId('data-table-scroll')).getByText('Archived demo')).toBeInTheDocument();
});

function openFromDetail() {
  function ReturnedDetail() { return <p data-testid="returned-detail">{useLocation().pathname}</p>; }
  render(<MemoryRouter initialEntries={['/products?record=p&editProduct=1&returnToDetail=1']}>
    <Routes><Route path="/products" element={<ProductsPage/>}/><Route path="/products/:productId" element={<ReturnedDetail/>}/></Routes>
  </MemoryRouter>);
}

it('returns to the exact product detail on cancel without writing', async () => {
  openFromDetail();
  const form = within(await screen.findByTestId('product-quick-editor'));
  expect(form.getByTestId('quick-product-name')).toHaveValue('Existing demo');
  fireEvent.click(form.getByRole('button', {name:'cancel'}));
  expect(await screen.findByTestId('returned-detail')).toHaveTextContent('/products/p');
  expect(mock.edit).not.toHaveBeenCalled();
});

it('retains the draft on rejection and returns to original product only after confirmed save', async () => {
  mock.edit.mockResolvedValueOnce({data:null,error:{message:'REJECTED_EDIT'}})
    .mockResolvedValueOnce({data:{success:true,product_id:'p'},error:null});
  openFromDetail();
  const form = within(await screen.findByTestId('product-quick-editor'));
  fireEvent.change(form.getByTestId('quick-product-name'),{target:{value:'Edited product'}});
  fireEvent.click(form.getByRole('button',{name:'save'}));
  await waitFor(()=>expect(mock.notice).toHaveBeenCalledWith('REJECTED_EDIT','error'));
  expect(form.getByTestId('quick-product-name')).toHaveValue('Edited product');
  expect(screen.queryByTestId('returned-detail')).not.toBeInTheDocument();
  await waitFor(()=>expect(form.getByRole('button',{name:'save'})).toBeEnabled());
  fireEvent.click(form.getByRole('button',{name:'save'}));
  expect(await screen.findByTestId('returned-detail')).toHaveTextContent('/products/p');
  expect(mock.edit).toHaveBeenCalledTimes(2);
  expect(mock.edit).toHaveBeenLastCalledWith(expect.objectContaining({p_product_id:'p',p_branch_id:'branch',p_units:null,p_items:null,p_links:null,p_legacy:null}));
});

it('retires the manual batch modal intent when the authenticated operator changes', async () => {
  const element=()=> <MemoryRouter><ProductsPage /></MemoryRouter>;
  const view=render(element());
  const button=await screen.findByTestId('products-add-batch');
  await waitFor(()=>expect(button).toBeEnabled());
  fireEvent.click(button);
  expect(screen.getByTestId('manual-product-batch')).toBeInTheDocument();
  fireEvent.change(within(screen.getByTestId('manual-product-row-0')).getByRole('textbox',{name:/Product name/}),{target:{value:'Prior actor private draft'}});
  mock.actorId='other-fixture-operator';view.rerender(element());
  expect(screen.queryByTestId('manual-product-batch')).not.toBeInTheDocument();
  fireEvent.click(screen.getByTestId('products-add-batch'));
  expect(screen.queryByDisplayValue('Prior actor private draft')).not.toBeInTheDocument();
  expect(mock.create).not.toHaveBeenCalled();
});
