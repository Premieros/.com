import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const m = vi.hoisted(() => ({
  post: vi.fn(), from: vi.fn(), edit: vi.fn(), date: vi.fn(), shift: vi.fn(), routes: vi.fn(),
  refresh: vi.fn(), show: vi.fn(), read: vi.fn(), query: vi.fn(),
}));
vi.mock('@/api', () => ({
  accounting: { postShiftExpense: m.post, editShiftExpense: m.edit, getExpenseRoutingRules: m.routes },
  pos: { getActiveShift: m.shift },
  shifts: { getCurrentBusinessDay: m.date },
  supabase: { from: m.from },
}));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ t: (s: string) => s, lang: 'en' }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u', branch_id: 'b' } }) }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => 'b' }));
vi.mock('@/lib/branchScope', () => ({ useBranchScope: () => ({ selectedBranchIds: ['b'], actionBranchId: 'b', loading: false, includesBranch: (id: string) => id === 'b', branches: [{ id: 'b', name: 'Branch' }] }) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: m.show }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => (p: string) => p === 'expenses.manage' || p === 'expenses.view' }));
vi.mock('@/lib/useHistoryAccess', () => ({ useHistoryAccess: () => ({ minDate: undefined }) }));
vi.mock('@/context/SettingsContext', () => ({ useSettings: () => ({ effectiveSettings: () => ({ currency: 'EGP' }) }) }));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [{ id: 'b', name: 'Branch' }] }) }));
vi.mock('@/hooks/usePaginatedRows', () => ({
  usePaginatedRows: (opts: unknown) => { m.query(opts); return { rows: [], loading: false, error: null, total: 0, hasMore: false, refresh: m.refresh, fetchAll: async () => [] }; },
}));
vi.mock('@/lib/excel', () => ({ exportToExcel: vi.fn() }));
import { ExpensesPage } from '@/features/trade/pages/ExpensesPage';

describe('expense registration visibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.date.mockResolvedValue({ data: { success: true, business_date: '2026-12-12' }, error: null });
    m.shift.mockResolvedValue({ data: { open: true, shift: { id: 's' } }, error: null });
    m.routes.mockResolvedValue({ data: [{ category: 'other', expense_account_id: 'a', treasury_account_id: 't', payment_method: 'cash', is_active: true }], error: null });
    m.refresh.mockResolvedValue(undefined);
    m.read.mockResolvedValue({ data: { id: 'new' }, error: null });
    m.from.mockImplementation((table: string) => {
      if (table === 'expenses') return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: m.read }) }) }) };
      const order = vi.fn().mockResolvedValue({ data: table === 'chart_of_accounts' ? [{ id: 'a', code: '1', name: 'Expense' }] : [{ id: 't', account_name: 'Cash', account_type: 'cash' }] });
      const query = { select: () => query, eq: () => query, order };
      return query;
    });
  });
  it('sorts by registration time and uses the actual business date', async () => {
    render(<MemoryRouter><ExpensesPage /></MemoryRouter>);
    expect(m.query).toHaveBeenCalledWith(expect.objectContaining({ order: { column: 'created_at', ascending: false }, createdAtIdKeyset: true }));
    fireEvent.click(screen.getByRole('button', { name: 'add' }));
    await waitFor(() => expect(screen.getByDisplayValue('2026-12-12')).toBeTruthy());
  });
  async function fill() {
    fireEvent.click(screen.getByRole('button', { name: 'add' }));
    await waitFor(() => expect(screen.getByDisplayValue('2026-12-12')).toBeTruthy());
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('combobox', { name: 'expenseCategory' }), { target: { value: 'other' } });
    fireEvent.change(dialog.getByRole('spinbutton', { name: 'amount' }), { target: { value: '200' } });
    return dialog.getByRole('button', { name: 'save' });
  }
  it('locks a pending save, reads back its row, and refreshes once', async () => {
    let resolvePost!: (value: unknown) => void;
    m.post.mockImplementation(() => new Promise(resolve => { resolvePost = resolve; }));
    render(<MemoryRouter><ExpensesPage /></MemoryRouter>);
    const save = await fill();
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(m.post).toHaveBeenCalledTimes(1));
    resolvePost({ data: { success: true, expense_id: 'new' }, error: null });
    await waitFor(() => expect(m.show).toHaveBeenCalledWith('Expense saved for 2026-12-12', 'success'));
    expect(m.read).toHaveBeenCalledTimes(1);
    expect(m.refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('reuses the posting key after an ambiguous network failure', async () => {
    m.post.mockRejectedValueOnce(new Error('Network disconnected'))
      .mockResolvedValueOnce({ data: { success: true, expense_id: 'new' }, error: null });
    render(<MemoryRouter><ExpensesPage /></MemoryRouter>);
    fireEvent.click(await fill());
    await waitFor(() => expect(m.show).toHaveBeenCalledWith('Network disconnected', 'error'));
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(m.post).toHaveBeenCalledTimes(2));
    expect(m.post.mock.calls[0][0].p_idempotency_key).toBeTruthy();
    expect(m.post.mock.calls[1][0].p_idempotency_key).toBe(m.post.mock.calls[0][0].p_idempotency_key);
  });
  it('does not repost a possibly saved expense into a different shift', async () => {
    m.post.mockRejectedValueOnce(new Error('Network disconnected'));
    render(<MemoryRouter><ExpensesPage /></MemoryRouter>);
    fireEvent.click(await fill());
    await waitFor(() => expect(m.show).toHaveBeenCalledWith('Network disconnected', 'error'));
    m.shift.mockResolvedValue({ data: { open: true, shift: { id: 'next' } }, error: null });
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => expect(m.show).toHaveBeenCalledWith(expect.stringContaining('The shift changed'), 'warning'));
    expect(m.post).toHaveBeenCalledTimes(1);
  });
  it('does not reopen or retry a committed write if read-back fails', async () => {
    m.post.mockResolvedValue({ data: { success: true, expense_id: 'new' }, error: null });
    m.read.mockResolvedValue({ data: null, error: { message: 'Read failure' } });
    render(<MemoryRouter><ExpensesPage /></MemoryRouter>);
    fireEvent.click(await fill());
    await waitFor(() => expect(m.show).toHaveBeenCalledWith(expect.stringContaining('do not post again'), 'warning'));
    expect(m.post).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
