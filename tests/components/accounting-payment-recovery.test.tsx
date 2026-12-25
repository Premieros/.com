import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PaymentsPage } from '@/features/accounting/pages/PaymentsPage';

const mock = vi.hoisted(() => ({
  guard: vi.fn(), toast: vi.fn(), refresh: vi.fn(), audit: vi.fn(),
  branch: { id: 'branch-1', ids: ['branch-1'] },
  salesRows: [] as {id:string;invoice_number:string;total:number;paid_amount:number;refunded_amount:number}[],
  auth: { actor: 'actor-1' },
  transport: { data: null, error: { code: '', message: 'AbortError: The operation was aborted' } },
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { user: { id: mock.auth.actor } } }) }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ t: (x: string) => x, lang: 'ar' }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: mock.toast }) }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => mock.branch.id }));
vi.mock('@/lib/branchScope', () => ({ useBranchScope: () => ({ selectedBranchIds: mock.branch.ids, scopeKey: mock.branch.id, branches: [], selectedBranchSet: new Set(mock.branch.ids) }) }));
vi.mock('@/lib/useHistoryAccess', () => ({ useHistoryAccess: () => ({}) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));
vi.mock('@/context/SettingsContext', () => ({ useSettings: () => ({ effectiveSettings: () => ({ currency: 'EGP' }) }) }));
vi.mock('@/hooks/usePaginatedRows', () => ({ usePaginatedRows: () => ({ rows: [], refresh: mock.refresh, total: 0 }) }));
vi.mock('@/hooks/useMovementActors', () => ({ useMovementActors: () => ({ column: (key: string) => ({ key, header: key }) }) }));
vi.mock('@/lib/audit', () => ({ logAudit: mock.audit }));
vi.mock('@/api', () => {
  const query: Record<string, unknown> = {};
  ['select', 'eq', 'neq'].forEach((key) => { query[key] = () => query; });
  query.order = async () => ({ data: mock.salesRows, error: null });
  return {
    supabase: { from: () => query },
    accounting: {
      guardPayment: mock.guard,
      receivePayment: mock.guard,
      paySupplierFromTreasury: mock.guard,
      getArAging: async () => ({ data: [{ customer_id: 'customer-1', name: 'CI customer', open_amount: 80 }] }),
      getApAging: async () => ({ data: [{ supplier_id: 'supplier-1', name: 'CI supplier', open_amount: 90 }] }),
      getAccessibleTreasuryAccounts: async () => ({
        data: [{ id: 'account-1', branch_id: mock.branch.id, kind: 'branch_cash', scope: 'branch', balance: 100, account_name: 'CI cash' }],
      }),
    },
  };
});
beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  mock.guard.mockReset();
  mock.auth.actor = 'actor-1';
  mock.branch.id = 'branch-1';
  mock.salesRows = [];
});
afterEach(cleanup);
const page = (view: string) => render(<MemoryRouter initialEntries={['/payments?view='+view]}><PaymentsPage /></MemoryRouter>);

it.each([['ar', 'collect'], ['ap', 'paySupplier']])(
  'keeps %s blocked after a returned transport error and checks the same attempt after reload',
  async (kind, button) => {
    mock.guard.mockResolvedValueOnce(mock.transport)
      .mockResolvedValueOnce({ data: { status: 'posted', reference_number: 'CI-42' }, error: null });
    const first = page(kind);
    fireEvent.click((await screen.findAllByRole('button', { name: button }))[0]);
    const dialog = screen.getByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: button });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(mock.toast).toHaveBeenCalledWith(expect.stringContaining('غير مؤكدة'), 'warning'));
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(mock.guard).toHaveBeenCalledTimes(1);
    expect(mock.audit).not.toHaveBeenCalled();
    const attempt = mock.guard.mock.calls[0][0];
    expect(attempt).toMatchObject({ p_kind: kind, p_action: 'submit', p_operation_id: expect.any(String) });
    first.unmount();

    mock.auth.actor = 'actor-2';
    const other = page(kind);
    expect(screen.queryByText(attempt.p_operation_id)).not.toBeInTheDocument();
    other.unmount();
    mock.auth.actor = 'actor-1';

    page(kind);
    expect(screen.getByText(attempt.p_operation_id)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'تحقّق وأغلق المحاولة لو لم تُسجّل' }));
    await waitFor(() => expect(mock.toast).toHaveBeenCalledWith(expect.stringContaining('CI-42'), 'success'));
    expect(mock.guard).toHaveBeenCalledTimes(2);
    expect(mock.guard.mock.calls[1][0]).toMatchObject({ p_action: 'resolve', p_operation_id: attempt.p_operation_id });
    expect(mock.guard.mock.calls[1][0]).not.toHaveProperty('p_input');
    expect(screen.queryByText(attempt.p_operation_id)).not.toBeInTheDocument();
  },
);

const choiceId='00000000-0000-4000-8000-000000000001';
function choiceFixture(branch='branch-1',party='customer-1') {
  return {branch_id:branch,party_id:party,has_more:false,next_cursor:null,rows:[{
    id:choiceId,branch_id:branch,party_id:party,invoice_number:'CI-INV',created_at:'2026-12-23T10:30:00.123456Z',
    native_paid:'20.00',instrument_paid:'120.00',open_amount:'60.00',
  }]};
}
const pilot = (loader: (branch:string,party:string,cursor:unknown)=>Promise<unknown>) => render(<MemoryRouter initialEntries={['/payments?view=ar']}><PaymentsPage isolatedCollectibleInvoiceLoader={loader}/></MemoryRouter>);
it('isolated selector rejects wrong scope, then submits only the verified cheque-adjusted invoice amount',async()=>{
  const load=vi.fn().mockResolvedValueOnce(choiceFixture('wrong-branch')).mockResolvedValueOnce(choiceFixture());
  mock.guard.mockResolvedValueOnce({data:{status:'posted',reference_number:'CI-VALID'},error:null});
  pilot(load);
  fireEvent.click((await screen.findAllByRole('button',{name:'collect'}))[0]);
  const dialog=screen.getByRole('dialog');
  const confirm=within(dialog).getByRole('button',{name:'collect'});
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('تعذر التحقق');
  expect(confirm).toBeDisabled();
  expect(mock.guard).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button',{name:'إعادة المحاولة'}));
  await waitFor(()=>expect(confirm).toBeEnabled());
  expect(load).toHaveBeenLastCalledWith('branch-1','customer-1',null);
  fireEvent.change(within(dialog).getByLabelText('invoice'),{target:{value:choiceId}});
  expect(within(dialog).getByRole('spinbutton',{name:/amount/})).toHaveValue(60);
  fireEvent.change(within(dialog).getByRole('spinbutton',{name:/amount/}),{target:{value:'61'}});
  fireEvent.click(confirm);
  expect(mock.guard).not.toHaveBeenCalled();
  fireEvent.change(within(dialog).getByRole('spinbutton',{name:/amount/}),{target:{value:'60'}});
  fireEvent.click(confirm);
  await waitFor(()=>expect(mock.guard).toHaveBeenCalledTimes(1));
  expect(mock.guard.mock.calls[0][0]).toMatchObject({p_branch_id:'branch-1',p_party_id:'customer-1',p_input:{amount:60,invoice_id:choiceId}});
});

it('isolated selector discards a late response after closing or switching actors',async()=>{
  let resolve!: (x:unknown)=>void;
  const pending=new Promise<unknown>(r=>{resolve=r});
  const loader=vi.fn().mockReturnValueOnce(pending);
  const view=pilot(loader);
  fireEvent.click((await screen.findAllByRole('button',{name:'collect'}))[0]);
  expect(within(screen.getByRole('dialog')).getByRole('button',{name:'collect'})).toBeDisabled();
  mock.auth.actor='actor-2';
  view.rerender(<MemoryRouter initialEntries={['/payments?view=ar']}><PaymentsPage isolatedCollectibleInvoiceLoader={loader}/></MemoryRouter>);
  resolve(choiceFixture());
  await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByText('CI-INV')).not.toBeInTheDocument();
  expect(mock.guard).not.toHaveBeenCalled();
});

it('default collection keeps the manually entered amount when choosing an invoice and cancels without posting',async()=>{
  mock.salesRows=[{id:choiceId,invoice_number:'LEGACY-INV',total:80,paid_amount:20,refunded_amount:0}];
  page('ar');
  fireEvent.click((await screen.findAllByRole('button',{name:'collect'}))[0]);
  const dialog=screen.getByRole('dialog');
  const amount=within(dialog).getByRole('spinbutton',{name:/amount/});
  const select=await within(dialog).findByLabelText('invoice');
  fireEvent.change(amount,{target:{value:'15'}});
  fireEvent.change(select,{target:{value:choiceId}});
  expect(amount).toHaveValue(15);
  fireEvent.click(within(dialog).getByRole('button',{name:'cancel'}));
  await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(mock.guard).not.toHaveBeenCalled();
});

it('isolated cancel invalidates the in-flight response before reopening',async()=>{
  let resolve!: (x:unknown)=>void;
  const pending=new Promise<unknown>(r=>{resolve=r});
  const load=vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(choiceFixture());
  pilot(load);
  fireEvent.click((await screen.findAllByRole('button',{name:'collect'}))[0]);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'cancel'}));
  await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fireEvent.click((await screen.findAllByRole('button',{name:'collect'}))[0]);
  const dialog=screen.getByRole('dialog');
  await within(dialog).findByLabelText('invoice');
  resolve(choiceFixture('wrong-branch'));
  await waitFor(()=>expect(within(dialog).getByRole('button',{name:'collect'})).toBeEnabled());
  expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  expect(mock.guard).not.toHaveBeenCalled();
});
