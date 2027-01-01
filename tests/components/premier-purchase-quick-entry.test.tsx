import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  detail: vi.fn(), price: vi.fn(), process: vi.fn(), resolve: vi.fn(), show: vi.fn(), allowPrice: true,
  nextNumber: vi.fn(), filters: vi.fn(), select: vi.fn(), lte: vi.fn(), order: vi.fn(), limit: vi.fn(), includePurchase: false, includeSecondPurchase: false, aggregate: false, actor: 'operator', actionBranch: 'branch-a', allowManage: true,
}));
vi.mock('@/api', () => {
  const fixtures = {
    suppliers: [{ id: 'vendor', name: 'Vendor', branch_id: 'branch-a' }],
    products: [{ id: 'product', name: 'Product', branch_id: 'branch-a' }],
    raw_materials: [
      { id: 'rice', name: 'أرز أبيض', code: 'R-100', default_cost: 999, branch_id: 'branch-a', unit_id: 'kg-unit', unit: { symbol: 'kg' } },
      { id: 'salt', name: 'ملح', code: 'S-200', default_cost: 333, branch_id: 'branch-a', unit_id: 'g-unit', unit: { symbol: 'g' } },
      { id: 'sugar', name: 'سكر', code: 'S-300', branch_id: 'branch-a', unit_id: 'g-unit', unit: { symbol: 'g' } },
      { id: 'missing', name: 'خامة دون وحدة', code: 'M-404', branch_id: 'branch-a', unit_id: null, unit: null },
      { id: 'elsewhere', name: 'Rice elsewhere', code: 'R-900', branch_id: 'branch-b', unit_id: 'kg-unit', unit: { symbol: 'kg' } },
    ],
    warehouses: [{ id: 'warehouse', name: 'Warehouse', branch_id: 'branch-a' }],
    measurement_units: [],
  };
  function from(table: string) {
    const filters: Record<string, string> = {};
    const isPrice = table === 'raw_material_price_events';
    const builder = {
      select: (columns: string) => { if (isPrice) mocks.select(columns); return builder; },
      eq: (column: string, value: string) => { filters[column] = value; if (isPrice) mocks.filters(column, value); return builder; },
      lte: (...args: unknown[]) => { mocks.lte(...args); return builder; },
      order: (...args: unknown[]) => { if (isPrice) mocks.order(...args); return builder; },
      limit: (size: number) => { mocks.limit(size); return builder; },
      maybeSingle: () => mocks.price(filters.branch_id, filters.raw_material_id),
      range: (from: number, to: number) => Promise.resolve({ data: (fixtures[table as keyof typeof fixtures] ?? []).filter(row => !filters.branch_id || ('branch_id' in row && row.branch_id === filters.branch_id)).slice(from, to + 1), error: null }),
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => (table === 'purchase_items'
        ? mocks.detail(filters.purchase_id)
        : Promise.resolve({ data: (fixtures[table as keyof typeof fixtures] ?? []).filter(row => !filters.branch_id || ('branch_id' in row && row.branch_id === filters.branch_id)), error: null })).then(resolve, reject),
    };
    return builder;
  }
  return {
    supabase: { from },
    trade: {
      processPurchase: mocks.process,
      guardPurchaseSave: (payload: { p_action: string }) => payload.p_action === 'submit' ? mocks.process(payload) : mocks.resolve(payload),
      nextDocumentNumber: mocks.nextNumber,
    },
  };
});
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'ar', t: (key: string) => key }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: mocks.actor, branch_id: mocks.actionBranch } }) }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => null }));
vi.mock('@/lib/branchScope', () => ({ useBranchScope: () => ({ branches: [], actionBranchId: mocks.actionBranch, loading: false, isAggregate: mocks.aggregate, selectedBranchIds: mocks.aggregate ? ['branch-a', 'branch-b'] : [mocks.actionBranch], selectedBranchSet: new Set(mocks.aggregate ? ['branch-a', 'branch-b'] : [mocks.actionBranch]) }) }));
vi.mock('@/lib/useHistoryAccess', () => ({ useHistoryAccess: () => ({ minIso: null }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: mocks.show }) }));
vi.mock('@/lib/audit', () => ({ logAudit: async () => {} }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (key: string) => (key === 'purchases.manage' && mocks.allowManage) || (key === 'raw_materials.view' && mocks.allowPrice) }));
vi.mock('@/context/SettingsContext', () => ({ useSettings: () => ({ effectiveSettings: () => ({ currency: 'EGP' }) }) }));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [{ id: 'branch-a', name: 'A' }, { id: 'branch-b', name: 'B' }] }) }));
vi.mock('@/hooks/usePaginatedRows', () => ({ usePaginatedRows: () => ({
  rows: mocks.includePurchase ? (mocks.includeSecondPurchase ? ['PUR-LAYOUT','PUR-SECOND'] : ['PUR-LAYOUT']).map((invoice_number,index)=>({id:`layout-purchase-${index}`,invoice_number,supplier:{name:'Vendor'},branch_id:'branch-a',status:'completed',created_at:'2026-12-14T12:00:00Z',total:250,paid_amount:50,returned_amount:0})) : [],
  loading: false, error: null, total: 0, hasMore: false, refresh: () => {}, fetchAll: async () => [],
}) }));
vi.mock('@/core/guard', () => ({
  useOperationalGuard: () => ({ guardPurchase: () => true }),
  PrerequisiteAlertBanner: () => null,
  PREREQUISITE_STEPS: {},
}));

import { PurchasesPage } from '@/features/trade/pages/PurchasesPage';

async function openInvoice() {
  const mounted = render(<MemoryRouter><PurchasesPage /></MemoryRouter>);
  await screen.findByTestId('purchases-page');
  const open = screen.getByRole('button', { name: /^add$/ });
  await waitFor(() => expect(open).toBeEnabled());
  fireEvent.click(open);
  const invoice = within(await screen.findByRole('dialog'));
  const search = invoice.getByRole('searchbox', { name: 'ابحث عن خامة بالاسم أو الكود' });
  const find = (value: string) => fireEvent.change(search, { target: { value } });
  const add = (value: string) => { find(value); fireEvent.keyDown(search, { key: 'Enter' }); };
  return { invoice, search, find, add, unmount: mounted.unmount };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mocks.detail.mockReset().mockResolvedValue({ data: [], error: null });
  mocks.allowPrice = true;
  mocks.includePurchase = false;
  mocks.includeSecondPurchase = false;
  mocks.aggregate = false;
  mocks.actor = 'operator';
  mocks.actionBranch = 'branch-a';
  mocks.allowManage = true;
  mocks.price.mockReset().mockImplementation(async (_branch: string, raw: string) => ({
    data: raw === 'sugar' ? null : { unit_cost: raw === 'rice' ? '12.5' : '0' }, error: null,
  }));
  mocks.process.mockReset().mockResolvedValue({ data: { status: 'posted', invoice_number: 'PUR-MOCK', purchase_id: 'purchase' }, error: null });
  mocks.resolve.mockReset();
  mocks.nextNumber.mockReset().mockResolvedValue({data:{success:true,number:'PUR-MOCK'},error:null});
});

describe('Premier purchase quick entry', () => {
  it('searches by Arabic name/code with no reads while typing, prevents repeat/foreign choices, and uses bounded approved prices including zero', async () => {
    const { invoice, search, find, add } = await openInvoice();
    find('ارز');
    expect(mocks.price).not.toHaveBeenCalled();
    find('r-900');
    expect(invoice.queryByRole('button', { name: /R-900/ })).not.toBeInTheDocument();
    find('ar');
    expect(mocks.price).not.toHaveBeenCalled();
    add('r-100');
    expect(search).toHaveFocus();
    await waitFor(() => expect(invoice.getByLabelText('cost 1')).toHaveValue(12.5));
    expect(invoice.queryByRole('button', { name: /R-100/ })).not.toBeInTheDocument();
    add('s-200');
    add('s-300');
    await waitFor(() => expect(invoice.getByLabelText('cost 3')).toHaveValue(0));
    expect(invoice.getByLabelText('cost 2')).toHaveValue(0);
    expect(invoice.getByTestId('purchase-active-branch')).toHaveTextContent('A');
    expect(mocks.price.mock.calls).toEqual([['branch-a', 'rice'], ['branch-a', 'salt'], ['branch-a', 'sugar']]);
    expect(mocks.select).toHaveBeenCalledWith('unit_cost');
    expect(mocks.limit).toHaveBeenCalledWith(1);
    expect(mocks.order.mock.calls.slice(0, 2)).toEqual([['priced_at', { ascending: false }], ['id', { ascending: false }]]);
    expect(mocks.lte).toHaveBeenCalledWith('priced_at', expect.any(String));
    expect(mocks.process).not.toHaveBeenCalled();
  });

  it('moves only between selected raw quantity fields and saves the original RPC payload without UI metadata', async () => {
    const { invoice, add } = await openInvoice();
    add('r-100');
    fireEvent.click(invoice.getByRole('button', { name: /^add$/ }));
    add('s-200');
    await waitFor(() => expect(invoice.getByLabelText('cost 3')).toHaveValue(0));
    fireEvent.click(invoice.getByRole('button', { name: 'إدخال الكميات' }));
    const first = invoice.getByLabelText('quantity 1');
    const third = invoice.getByLabelText('quantity 3');
    expect(first).toHaveFocus();
    expect(fireEvent.keyDown(first, { key: 'ArrowDown' })).toBe(false);
    expect(third).toHaveFocus();
    expect(fireEvent.keyDown(third, { key: 'ArrowDown' })).toBe(false);
    expect(third).toHaveFocus();
    expect(fireEvent.keyDown(third, { key: 'ArrowUp' })).toBe(false);
    expect(first).toHaveFocus();
    expect(fireEvent.keyDown(invoice.getByLabelText('cost 1'), { key: 'ArrowDown' })).toBe(true);
    fireEvent.change(first, { target: { value: '2' } });
    fireEvent.change(third, { target: { value: '3' } });
    fireEvent.change(invoice.getByLabelText('cost 1'), { target: { value: '15.25' } });
    fireEvent.click(invoice.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(mocks.process).toHaveBeenCalledWith(expect.objectContaining({
      p_branch_id: 'branch-a',
      p_input: expect.objectContaining({ total: 30.5,
      items: [
        { raw_material_id: 'rice', unit_name: 'kg', quantity: 2, unit_cost: 15.25 },
        { raw_material_id: 'salt', unit_name: 'جم', quantity: 3, unit_cost: 0 },
      ] }),
    })));
  });

  it('ignores late approved prices after removal or a manual override and keeps branch scope', async () => {
    let resolveRice!: (value: unknown) => void;
    let resolveSalt!: (value: unknown) => void;
    mocks.price.mockImplementation((_branch, raw) => new Promise((resolve) => {
      if (raw === 'rice') resolveRice = resolve;
      else resolveSalt = resolve;
    }));
    const { invoice, add } = await openInvoice();
    add('r-100'); add('s-200');
    await waitFor(() => expect(mocks.price).toHaveBeenCalledTimes(2));
    fireEvent.change(invoice.getByLabelText('cost 2'), { target: { value: '23' } });
    fireEvent.click(invoice.getByRole('button', { name: 'حذف البند 1' }));
    resolveRice({ data: { unit_cost: 44 }, error: null });
    resolveSalt({ data: { unit_cost: 99 }, error: null });
    await waitFor(() => expect(invoice.getByLabelText('cost 1')).toHaveValue(23));
    expect(invoice.queryByLabelText('cost 2')).not.toBeInTheDocument();
  });

  it('never carries a pending price into a different invoice branch', async () => {
    mocks.aggregate = true;
    let finishOld!: (value: unknown) => void;
    mocks.price.mockImplementation((branch: string) => branch === 'branch-a'
      ? new Promise((resolve) => { finishOld = resolve; })
      : Promise.resolve({ data: { unit_cost: 18 }, error: null }));
    const { invoice, add } = await openInvoice();
    add('r-100');
    await waitFor(() => expect(mocks.price).toHaveBeenCalledWith('branch-a', 'rice'));
    expect(invoice.getByLabelText('branch')).toBeDisabled();
    fireEvent.click(invoice.getByRole('button', { name: 'حذف البند 1' }));
    const branch = invoice.getByLabelText('branch');
    expect(branch).toBeEnabled();
    fireEvent.change(branch, { target: { value: 'branch-b' } });
    await waitFor(() => expect(invoice.getByRole('searchbox', { name: 'ابحث عن خامة بالاسم أو الكود' })).toBeEnabled());
    add('r-900');
    await waitFor(() => expect(invoice.getByLabelText('cost 1')).toHaveValue(18));
    finishOld({ data: { unit_cost: 99 }, error: null });
    expect(mocks.price.mock.calls).toEqual([['branch-a', 'rice'], ['branch-b', 'elsewhere']]);
    await waitFor(() => expect(invoice.getByLabelText('cost 1')).toHaveValue(18));
  });


  it('keeps a legacy material with no stock unit in the draft and never allocates an invoice number', async () => {
    const { invoice, add } = await openInvoice();
    add('m-404');
    await waitFor(()=>expect(invoice.getByLabelText('cost 1')).toHaveValue(0));
    fireEvent.change(invoice.getByLabelText('quantity 1'),{target:{value:'2'}});
    fireEvent.click(invoice.getByRole('button',{name:'save'}));
    await waitFor(()=>expect(mocks.show).toHaveBeenCalledWith(expect.stringContaining('خامة دون وحدة'),'error'));
    expect(mocks.nextNumber).not.toHaveBeenCalled();
    expect(mocks.process).not.toHaveBeenCalled();
    expect(invoice.getByLabelText('quantity 1')).toHaveValue(2);
  });

  it('asks for an explicit invoice price when price permission is missing; never fetches restricted prices', async () => {
    mocks.allowPrice = false;
    const { invoice, add } = await openInvoice();
    add('r-100');
    fireEvent.change(invoice.getByLabelText('quantity 1'), { target: { value: '2' } });
    fireEvent.click(invoice.getByRole('button', { name: 'save' }));
    expect(mocks.price).not.toHaveBeenCalled();
    expect(mocks.process).not.toHaveBeenCalled();
    fireEvent.change(invoice.getByLabelText('cost 1'), { target: { value: '0' } });
    fireEvent.click(invoice.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(mocks.process).toHaveBeenCalledWith(expect.objectContaining({ p_input: expect.objectContaining({ total: 0 }) })));
  });
});

it('groups purchase search with audit filters and prioritizes invoice fields on small screens', async () => {
  mocks.includePurchase = true;
  render(<MemoryRouter><PurchasesPage /></MemoryRouter>);
  const panel = await screen.findByTestId('purchases-table-panel');
  const filters = within(panel).getByRole('group', { name: 'بحث وفلاتر المشتريات' });
  expect(within(filters).getByRole('searchbox', { name: 'ابحث برقم الفاتورة أو المورد' })).toBeInTheDocument();
  expect(within(filters).getByRole('checkbox', { name: 'نسخ الفواتير السابقة للمراجعة فقط' })).not.toBeChecked();
  const headers = Array.from(panel.querySelectorAll('thead th')).map(node => node.textContent?.trim());
  expect(headers.slice(0,2)).toEqual(['invoice','supplier']);
  const mobileRecord = within(panel).getAllByText('PUR-LAYOUT').map(el => el.closest('dd')).find(Boolean);
  expect(mobileRecord).toBeTruthy();
  const summary = mobileRecord?.closest('dl');
  expect(summary?.textContent).toMatch(/invoice.*supplier.*total.*status/);
  expect(summary?.textContent).not.toContain('منفّذ الشراء');
  expect(panel.querySelector('tfoot')).toHaveTextContent(/250.*200/);
  expect(mocks.process).not.toHaveBeenCalled();
});


it('blocks rapid duplicate saves and does not resend after a lost purchase response', async () => {
  let finish!: (response: unknown) => void;
  mocks.process.mockImplementationOnce(() => new Promise(resolve => { finish=resolve; }));
  const { invoice, add }=await openInvoice();
  add('r-100');
  await waitFor(()=>expect(invoice.getByLabelText('cost 1')).toHaveValue(12.5));
  fireEvent.change(invoice.getByLabelText('quantity 1'),{target:{value:'1'}});
  const save=invoice.getByRole('button',{name:'save'});
  act(()=>{ fireEvent.click(save); fireEvent.click(save); });
  await waitFor(()=>expect(mocks.process).toHaveBeenCalledOnce());
  await act(async()=>finish({data:null,error:{code:'',message:'AbortError'}}));
  expect(invoice.getByRole('alert')).toHaveTextContent('PUR-MOCK');
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(mocks.process).toHaveBeenCalledOnce();
});

it('finds the original invoice after remount without sending another purchase', async () => {
  mocks.process.mockResolvedValueOnce({ data: null, error: { code: '', message: 'AbortError' } });
  mocks.resolve.mockResolvedValueOnce({ data: { status: 'posted', invoice_number: 'PUR-MOCK', purchase_id: 'purchase' }, error: null });
  const { invoice, add, unmount } = await openInvoice();
  add('r-100');
  await waitFor(() => expect(invoice.getByLabelText('cost 1')).toHaveValue(12.5));
  fireEvent.change(invoice.getByLabelText('quantity 1'), { target: { value: '1' } });
  fireEvent.click(invoice.getByRole('button', { name: 'save' }));
  await waitFor(() => expect(invoice.getByRole('alert')).toHaveTextContent('PUR-MOCK'));
  const request = mocks.process.mock.calls[0][0];
  unmount();
  render(<MemoryRouter><PurchasesPage /></MemoryRouter>);
  expect(screen.getByRole('alert')).toHaveTextContent('PUR-MOCK');
  fireEvent.click(screen.getByRole('button', { name: 'تحقّق وأغلق المحاولة لو الفاتورة ما اتسجلتش' }));
  await waitFor(() => expect(mocks.show).toHaveBeenCalledWith('الفاتورة مسجلة: PUR-MOCK', 'success'));
  expect(mocks.resolve).toHaveBeenCalledWith(expect.objectContaining({ p_operation_id: request.p_operation_id, p_action: 'resolve' }));
  expect(mocks.resolve.mock.calls[0][0]).not.toHaveProperty('p_input');
  expect(mocks.process).toHaveBeenCalledOnce();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('never shows one purchase’s rows under another purchase when responses arrive out of order', async () => {
  mocks.includePurchase=true;
  mocks.includeSecondPurchase=true;
  let first!: (response: unknown)=>void;
  mocks.detail.mockImplementationOnce(()=>new Promise(resolve=>{first=resolve;}));
  mocks.detail.mockResolvedValueOnce({data:[{product:{name:'Second purchase line'},quantity:1,unit_cost:20,total:20}],error:null});
  render(<MemoryRouter><PurchasesPage /></MemoryRouter>);
  const opener=(invoice:string)=>within(screen.getByRole('row',{name:new RegExp(invoice)})).getByRole('button',{name:'عرض الفاتورة'});
  fireEvent.click(await screen.findByRole('row',{name:/PUR-LAYOUT/}).then(()=>opener('PUR-LAYOUT')));
  await waitFor(()=>expect(mocks.detail).toHaveBeenCalledOnce());
  fireEvent.click(opener('PUR-SECOND'));
  const dialog=within(await screen.findByRole('dialog'));
  expect(await dialog.findByText('Second purchase line')).toBeVisible();
  await act(async()=>first({data:[{product:{name:'Stale first purchase line'},quantity:1}],error:null}));
  expect(dialog.queryByText('Stale first purchase line')).not.toBeInTheDocument();
  expect(dialog.getByText('Second purchase line')).toBeVisible();
});

const editRows=(raw:string,quantity:number,cost:number)=>({data:[{product_id:null,raw_material_id:raw,unit_name:'kg',quantity,unit_cost:cost}],error:null});
const editButton=(invoice:string)=>within(screen.getByRole('row',{name:new RegExp(invoice)})).getByTitle('تعديل فاتورة المشتريات');
it('keeps latest purchase edit B when earlier A item read settles after B',async()=>{
  mocks.includePurchase=true;mocks.includeSecondPurchase=true;
  let finishA!:(value:unknown)=>void;
  mocks.detail.mockImplementationOnce(()=>new Promise(resolve=>{finishA=resolve;})).mockResolvedValueOnce(editRows('salt',7,22));
  render(<MemoryRouter><PurchasesPage/></MemoryRouter>);
  await screen.findByRole('row',{name:/PUR-LAYOUT/});
  fireEvent.click(editButton('PUR-LAYOUT'));
  await waitFor(()=>expect(mocks.detail).toHaveBeenCalledWith('layout-purchase-0'));
  fireEvent.click(editButton('PUR-SECOND'));
  const dialog=within(await screen.findByRole('dialog'));
  expect(dialog.getByText('تعديل فاتورة PUR-SECOND')).toBeVisible();
  await act(async()=>finishA(editRows('rice',2,11)));
  expect(dialog.getByText('تعديل فاتورة PUR-SECOND')).toBeVisible();
  expect(dialog.getByLabelText('quantity 1')).toHaveValue(7);
  expect(dialog.getByLabelText('cost 1')).toHaveValue(22);
  expect(mocks.process).not.toHaveBeenCalled();
});
it('does not replace a deliberately opened new purchase with a delayed existing invoice edit',async()=>{
  mocks.includePurchase=true;
  let finish!:(value:unknown)=>void;
  mocks.detail.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  render(<MemoryRouter><PurchasesPage/></MemoryRouter>);
  await screen.findByRole('row',{name:/PUR-LAYOUT/});fireEvent.click(editButton('PUR-LAYOUT'));
  await waitFor(()=>expect(mocks.detail).toHaveBeenCalledOnce());
  const add=screen.getByRole('button',{name:/^add$/});
  await waitFor(()=>expect(add).toBeEnabled());fireEvent.click(add);
  const dialog=within(await screen.findByRole('dialog'));
  expect(dialog.getByText('purchaseInvoice')).toBeVisible();
  await act(async()=>finish(editRows('rice',2,11)));
  expect(dialog.getByText('purchaseInvoice')).toBeVisible();
  expect(dialog.queryByText('تعديل فاتورة PUR-LAYOUT')).not.toBeInTheDocument();
  expect(mocks.process).not.toHaveBeenCalled();
});
it('shows edit read failure and allows deliberate retry without opening an unverified editor',async()=>{
  mocks.includePurchase=true;
  mocks.detail.mockRejectedValueOnce(new Error('fixture network')).mockResolvedValueOnce(editRows('rice',3,11));
  render(<MemoryRouter><PurchasesPage/></MemoryRouter>);
  await screen.findByRole('row',{name:/PUR-LAYOUT/});fireEvent.click(editButton('PUR-LAYOUT'));
  const status=await screen.findByTestId('purchase-edit-read-status');
  await waitFor(()=>expect(within(status).getByRole('alert')).toHaveTextContent('PUR-LAYOUT'));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(editButton('PUR-LAYOUT'));
  const dialog=within(await screen.findByRole('dialog'));
  expect(dialog.getByText('تعديل فاتورة PUR-LAYOUT')).toBeVisible();
  expect(mocks.detail).toHaveBeenCalledTimes(2);
  expect(mocks.process).not.toHaveBeenCalled();
});

it.each(['actor','branch','permission'] as const)('retires pending purchase edit when %s scope changes',async(change)=>{
  mocks.includePurchase=true;
  let finish!:(value:unknown)=>void;
  mocks.detail.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const app=()=> <MemoryRouter><PurchasesPage/></MemoryRouter>;
  const mounted=render(app());
  await screen.findByRole('row',{name:/PUR-LAYOUT/});
  fireEvent.click(editButton('PUR-LAYOUT'));
  await waitFor(()=>expect(mocks.detail).toHaveBeenCalledOnce());
  expect(within(screen.getByTestId('purchase-edit-read-status')).getByRole('status')).toHaveTextContent('PUR-LAYOUT');
  if(change==='actor')mocks.actor='other-operator';
  if(change==='branch')mocks.actionBranch='branch-b';
  if(change==='permission')mocks.allowManage=false;
  mounted.rerender(app());
  await act(async()=>finish(editRows('rice',2,11)));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByTestId('purchase-edit-read-status')).not.toBeInTheDocument();
  expect(mocks.process).not.toHaveBeenCalled();
});
it('explicitly cancels a pending purchase edit without opening a late editor',async()=>{
  mocks.includePurchase=true;
  let finish!:(value:unknown)=>void;
  mocks.detail.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  render(<MemoryRouter><PurchasesPage/></MemoryRouter>);
  await screen.findByRole('row',{name:/PUR-LAYOUT/});fireEvent.click(editButton('PUR-LAYOUT'));
  const status=await screen.findByTestId('purchase-edit-read-status');
  expect(within(status).getByRole('status')).toHaveTextContent('PUR-LAYOUT');
  fireEvent.click(within(status).getByRole('button',{name:'cancel'}));
  await act(async()=>finish(editRows('rice',2,11)));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByTestId('purchase-edit-read-status')).not.toBeInTheDocument();
  expect(mocks.process).not.toHaveBeenCalled();
});
it('closing invoice details retires its pending edit, while a fresh deliberate detail edit works',async()=>{
  mocks.includePurchase=true;
  const viewed={data:[{product:{name:'Viewed invoice line'},quantity:1,unit_cost:5,total:5}],error:null};
  let finish!:(value:unknown)=>void;
  mocks.detail.mockResolvedValueOnce(viewed).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}))
    .mockResolvedValueOnce(viewed).mockResolvedValueOnce(editRows('rice',4,12));
  render(<MemoryRouter><PurchasesPage/></MemoryRouter>);
  await screen.findByRole('row',{name:/PUR-LAYOUT/});
  const opener=()=>within(screen.getByRole('row',{name:/PUR-LAYOUT/})).getByRole('button',{name:'عرض الفاتورة'});
  fireEvent.click(opener());
  const detail=within(await screen.findByRole('dialog'));
  await detail.findByText('Viewed invoice line');
  fireEvent.click(detail.getByRole('button',{name:'تعديل الفاتورة'}));
  await waitFor(()=>expect(mocks.detail).toHaveBeenCalledTimes(2));
  expect(detail.getByRole('status')).toHaveTextContent('PUR-LAYOUT');
  fireEvent.click(detail.getByRole('button',{name:'Close'}));
  await act(async()=>finish(editRows('rice',2,11)));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(opener());
  const reopened=within(await screen.findByRole('dialog'));
  await reopened.findByText('Viewed invoice line');
  fireEvent.click(reopened.getByRole('button',{name:'تعديل الفاتورة'}));
  const editor=within(await screen.findByRole('dialog',{name:'تعديل فاتورة PUR-LAYOUT'}));
  expect(editor.getByLabelText('quantity 1')).toHaveValue(4);
  expect(editor.getByLabelText('cost 1')).toHaveValue(12);
  expect(mocks.detail).toHaveBeenCalledTimes(4);
  expect(mocks.process).not.toHaveBeenCalled();
});
