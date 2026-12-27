import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EmployeeReceivablesPage } from '@/features/accounting/pages/EmployeeReceivablesPage';
import { EmployeeReceivablesAsOfPanel } from '@/features/accounting/components/EmployeeReceivablesAsOfPanel';
import { EmployeeReceivableDetailPage } from '@/features/accounting/pages/EmployeeReceivableDetailPage';

const state = vi.hoisted(() => ({ branch: 'A', actor: 'actor-a', sessionActor: 'actor-a', permitted: true, manage: true, receive: true, toast: vi.fn(), rpc: vi.fn(), insert: vi.fn() }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => state.branch }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (key: string) => state.permitted && (key === 'customers.manage' ? state.manage : key === 'sales.payment.receive' ? state.receive : true) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: state.actor }, session: { user: { id: state.sessionActor } } }) }));
vi.mock('@/lib/useHistoryAccess', () => ({ useHistoryAccess: () => ({ minDate: '', clampRange: (a: string,b: string)=>({from:a,to:b}) }) }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en', t: (x: string) => x }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: state.toast }) }));
vi.mock('@/context/SettingsContext', () => ({ useSettings: () => ({ effectiveSettings: () => ({ currency: 'EGP' }) }) }));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [] }) }));
vi.mock('@/components/DataTable', () => ({ DataTable: ({ data, columns }: { data: { name?: string; description?: string }[]; columns: { key: string; render?: (row: { name?: string; description?: string }) => ReactNode }[] }) => <div>{data.map((row,i)=> <div key={i}><span>{row.name ?? row.description}</span>{columns.find(column => column.key === 'actions')?.render?.(row)}</div>)}</div> }));
const person = (id = state.branch) => ({ id, name: 'Employee ' + id, branch_id: state.branch, customer_type: 'employee' });
const balance = (id = state.branch, amount=0) => ({customer_id:id,open_amount:amount,bucket_0_30:amount,bucket_31_60:0,bucket_61_90:0,bucket_90_plus:0});
vi.mock('@/api', () => ({
  supabase: {
    rpc: state.rpc,
    from: () => ({
      select() { return this; },
      eq() { return this; },
      order: async () => ({ data: [person()] }),
      maybeSingle: async () => ({ data: person() }),
      insert: state.insert,
    }),
  },
}));
beforeEach(() => { state.branch = 'A'; state.actor = 'actor-a'; state.sessionActor = 'actor-a'; state.permitted = true; state.manage = true; state.receive = true; state.rpc.mockReset(); state.toast.mockClear(); state.insert.mockReset(); state.insert.mockResolvedValue({error:null}); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('ignores old branch responses after the current branch has loaded', async () => {
  let resolve!: (value: { data: ReturnType<typeof balance>[] }) => void;
  state.rpc.mockReturnValueOnce(new Promise(done => { resolve = done; }))
    .mockImplementation(async () => ({ data: [balance()] }));
  const view = render(<EmployeeReceivablesPage />);
  state.branch = 'B';
  view.rerender(<EmployeeReceivablesPage />);
  await screen.findByText('Employee B');
  await act(async () => { resolve({ data: [balance('A')] }); });
  expect(screen.queryByText('Employee A')).toBeNull();
  expect(screen.getByText('Employee B')).toBeTruthy();
});

it('requests the Cairo date across UTC midnight and retries unavailable balances', async () => {
  vi.setSystemTime(new Date('2026-12-20T22:30:00Z'));
  state.rpc.mockResolvedValueOnce({ error: { message: 'timeout' } }).mockResolvedValue({ data: [balance()] });
  render(<EmployeeReceivablesPage />);
  await screen.findByRole('alert');
  expect(state.rpc).toHaveBeenCalledWith('get_employee_receivable_balances', {
    p_branch_id: 'A', p_as_of: '2026-12-21',
  });
  expect(screen.queryByText('Employee A')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText('Employee A');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('does not turn a missing employee balance into a successful zero', async () => {
  state.rpc.mockResolvedValue({data: []});
  render(<EmployeeReceivablesPage />);
  await screen.findByRole('alert', {}, {timeout: 1000});
  expect(screen.queryByText('Employee A')).toBeNull();
  expect(screen.getByText('—')).toBeTruthy();
  state.rpc.mockResolvedValue({data:[balance('A',0)]});
  fireEvent.click(screen.getByRole('button',{name:'Retry'}));
  await screen.findByText('Employee A');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('does not display a stale balance when the actor changes but the branch is unchanged', async () => {
  let resolve!: (value: { data: ReturnType<typeof balance>[] }) => void;
  state.rpc.mockResolvedValueOnce({data:[balance('A', 200)]})
    .mockReturnValueOnce(new Promise(done=>{resolve=done}));
  const view=render(<EmployeeReceivablesPage/>);
  await screen.findByText('Employee A');
  state.actor='actor-b'; state.sessionActor='actor-b';
  view.rerender(<EmployeeReceivablesPage/>);
  expect(screen.queryByText('Employee A')).toBeNull();
  expect(screen.getByText('—')).toBeTruthy();
  await act(async()=>resolve({data:[balance('A',0)]}));
  await screen.findByText('Employee A');
});

it('does not present a historical snapshot with a missing or mismatched identity', async () => {
  state.rpc.mockResolvedValueOnce({data:[balance('B',500)]}).mockResolvedValueOnce({data:[balance('A',12)]});
  render(<EmployeeReceivablesAsOfPanel branchId="A"/>);
  fireEvent.click(screen.getByRole('button',{name:'View balances'}));
  await screen.findByRole('alert');
  expect(screen.queryByText('Employee A')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'View balances'}));
  await screen.findByText('Employee A');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('validates detail identity and shows no invented zero or opening entry until verified', async () => {
  const statement = {party_id:'A',side:'ar',rows:[]};
  state.rpc.mockImplementation(async(name:string)=>name==='get_party_statement'?{data:statement}:{data:[]});
  const view=render(<EmployeeReceivableDetailPage customerId="A" branchId="A" onBack={()=>{}}/>);
  await screen.findByRole('alert');
  expect(screen.queryByText('Approved opening balance')).toBeNull();
  expect(screen.getAllByText('—')).toHaveLength(3);
  state.rpc.mockImplementation(async(name:string)=>name==='get_party_statement'?{data:{...statement,party_id:'B'}}:{data:[balance('A',12)]});
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button',{name:'Retry'}));
  await screen.findByRole('alert');
  expect(screen.queryByText('Approved opening balance')).toBeNull();
  state.rpc.mockImplementation(async(name:string)=>name==='get_party_statement'?{data:statement}:{data:[balance('A',12)]});
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button',{name:'Retry'}));
  await screen.findByText('Approved opening balance');
  expect(screen.queryByRole('alert')).toBeNull();
  state.sessionActor='another-actor';
  view.rerender(<EmployeeReceivableDetailPage customerId="A" branchId="A" onBack={()=>{}}/>);
  expect(screen.queryByText('Approved opening balance')).toBeNull();
});

it('retires a create-employee dialog immediately when its action permission is revoked', async () => {
  state.rpc.mockResolvedValue({data:[balance('A',12)]});
  const view=render(<EmployeeReceivablesPage/>);
  await screen.findByText('Employee A');
  fireEvent.click(screen.getByRole('button',{name:'Add Employee'}));
  fireEvent.change(screen.getByLabelText(/^Name/),{target:{value:'Stale draft'}});
  state.manage=false;
  view.rerender(<EmployeeReceivablesPage/>);
  expect(screen.queryByRole('button',{name:/^Save$/})).toBeNull();
  expect(state.insert).not.toHaveBeenCalled();
  state.manage=true;
  view.rerender(<EmployeeReceivablesPage/>);
  expect(screen.queryByRole('button',{name:/^Save$/})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Add Employee'}));
  expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('');
  fireEvent.change(screen.getByLabelText(/^Name/),{target:{value:'New draft'}});
  fireEvent.click(screen.getByRole('button',{name:/^Save$/}));
  await act(async()=>{});
  expect(state.insert).toHaveBeenCalledTimes(1);
  expect(state.insert).toHaveBeenCalledWith(expect.objectContaining({branch_id:'A',name:'New draft',customer_type:'employee'}));
});

it('retires a settlement when payment permission is revoked without blocking the permitted view', async () => {
  state.rpc.mockResolvedValue({data:[balance('A',12)]});
  const view=render(<EmployeeReceivablesPage/>);
  await screen.findByText('Employee A');
  fireEvent.click(screen.getByRole('button',{name:/^Settle$/}));
  fireEvent.change(screen.getByLabelText('Amount'),{target:{value:'3'}});
  state.receive=false;
  view.rerender(<EmployeeReceivablesPage/>);
  expect(screen.queryByRole('button',{name:'Record Payment'})).toBeNull();
  expect(screen.getByText('Employee A')).toBeTruthy();
  expect(state.rpc.mock.calls.some(([name])=>name==='receive_employee_receivable_payment')).toBe(false);
  state.receive=true;
  view.rerender(<EmployeeReceivablesPage/>);
  expect(screen.queryByRole('button',{name:'Record Payment'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:/^Settle$/}));
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('12');
  state.rpc.mockImplementation(async(name:string)=>name==='receive_employee_receivable_payment'?{data:{success:true}}:{data:[balance('A',12)]});
  fireEvent.click(screen.getByRole('button',{name:'Record Payment'}));
  await act(async()=>{});
  expect(state.rpc.mock.calls.filter(([name])=>name==='receive_employee_receivable_payment')).toEqual([['receive_employee_receivable_payment',{p_customer_id:'A',p_branch_id:'A',p_amount:12,p_payment_method:'cash',p_notes:null}]]);
});

it('retires the Add Employee draft when the actor changes on the same branch',async()=>{
  state.rpc.mockResolvedValue({data:[balance('A',12)]});
  const view=render(<EmployeeReceivablesPage/>);
  await screen.findByText('Employee A');
  fireEvent.click(screen.getByRole('button',{name:'Add Employee'}));
  fireEvent.change(screen.getByLabelText(/^Name/),{target:{value:'Old actor'}});
  state.actor='actor-b';state.sessionActor='actor-b';
  view.rerender(<EmployeeReceivablesPage/>);
  expect(screen.queryByRole('button',{name:/^Save$/})).toBeNull();
  expect(state.insert).not.toHaveBeenCalled();
  await screen.findByText('Employee A');
  fireEvent.click(screen.getByRole('button',{name:'Add Employee'}));
  expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('');
});
