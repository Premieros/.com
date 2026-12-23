import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EmployeeReceivablesPage } from '@/features/accounting/pages/EmployeeReceivablesPage';

const state = vi.hoisted(() => ({ branch: 'A', toast: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => state.branch }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en', t: (x: string) => x }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: state.toast }) }));
vi.mock('@/context/SettingsContext', () => ({ useSettings: () => ({ effectiveSettings: () => ({ currency: 'EGP' }) }) }));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [] }) }));
vi.mock('@/components/DataTable', () => ({ DataTable: ({ data }: { data: { name: string }[] }) => <div>{data.map(row => row.name).join()}</div> }));
vi.mock('@/api', () => ({
  supabase: {
    rpc: state.rpc,
    from: () => ({
      select() { return this; },
      eq() { return this; },
      order: async () => ({ data: [{ id: state.branch, name: 'Employee ' + state.branch, branch_id: state.branch }] }),
    }),
  },
}));
beforeEach(() => { state.branch = 'A'; state.rpc.mockReset(); state.toast.mockClear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it('ignores old branch responses after the current branch has loaded', async () => {
  let resolve!: (value: { data: never[] }) => void;
  state.rpc.mockReturnValueOnce(new Promise(done => { resolve = done; })).mockResolvedValue({ data: [] });
  const view = render(<EmployeeReceivablesPage />);
  state.branch = 'B';
  view.rerender(<EmployeeReceivablesPage />);
  await screen.findByText('Employee B');
  await act(async () => { resolve({ data: [] }); });
  expect(screen.queryByText('Employee A')).toBeNull();
  expect(screen.getByText('Employee B')).toBeTruthy();
});

it('requests the Cairo date across UTC midnight and retries unavailable balances', async () => {
  vi.setSystemTime(new Date('2026-12-20T22:30:00Z'));
  state.rpc.mockResolvedValueOnce({ error: { message: 'timeout' } }).mockResolvedValue({ data: [] });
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
