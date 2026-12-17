import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseIncomingChequePage } from '@/features/accounting/services/incomingChequeRead';
const scope = vi.hoisted(() => ({ branch: 'branch-a', allowed: true }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'user' }, session: { user: { id: 'user' } }, loading: false }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => scope.allowed }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en' }) }));
vi.mock('@/lib/branchScope', () => ({ useBranchScope: () => ({ actionBranchId: scope.branch, loading: false, selectedBranchSet: new Set([scope.branch]) }) }));
import { IncomingChequeRegister } from '@/features/accounting/components/IncomingChequeRegister';

function fixture(branch = 'branch-a', number = 'CHEQUE-A') {
  return { branch_id: branch, has_more: false, rows: [{
    id: 'id-1', branch_id: branch, instrument_number: number, invoice_number: 'INV-1',
    customer_name: 'Test customer', amount: '123.45', issued_on: '2026-12-01', due_on: '2026-12-02',
    state: 'pending', overdue: true,
  }] };
}
afterEach(() => { cleanup(); scope.branch = 'branch-a'; scope.allowed = true; });
describe('incoming cheque register pilot', () => {
  it('rejects foreign branch, duplicate, invalid money and inconsistent status', () => {
    const f = fixture();
    expect(parseIncomingChequePage(f, 'branch-a')?.rows[0].amount).toBe('123.45');
    expect(parseIncomingChequePage(f, 'branch-b')).toBeNull();
    expect(parseIncomingChequePage({ ...f, rows: [f.rows[0], f.rows[0]] }, 'branch-a')).toBeNull();
    expect(parseIncomingChequePage({ ...f, rows: [{ ...f.rows[0], amount: '1.001' }] }, 'branch-a')).toBeNull();
    expect(parseIncomingChequePage({ ...f, rows: [{ ...f.rows[0], state: 'cleared' }] }, 'branch-a')).toBeNull();
  });
  it('removes old branch data and ignores the previous request', async () => {
    let resolveOld!: (v: unknown) => void;
    const old = new Promise<unknown>(resolve => { resolveOld = resolve; });
    const load = vi.fn().mockReturnValueOnce(old).mockResolvedValueOnce(fixture('branch-b', 'CHEQUE-B'));
    const { rerender } = render(<IncomingChequeRegister load={load} />);
    scope.branch = 'branch-b';
    rerender(<IncomingChequeRegister load={load} />);
    expect(await screen.findByText('CHEQUE-B')).toBeInTheDocument();
    await act(async () => { resolveOld(fixture()); await old; });
    expect(screen.queryByText('CHEQUE-A')).not.toBeInTheDocument();
    scope.allowed = false;
    rerender(<IncomingChequeRegister load={load} />);
    expect(screen.queryByText('CHEQUE-B')).not.toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('shows a verification error, not an empty register, for mismatched data', async () => {
    const load = vi.fn().mockResolvedValue(fixture('branch-b'));
    render(<IncomingChequeRegister load={load} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not verify');
    expect(screen.queryByText('No cheques in the permitted scope.')).not.toBeInTheDocument();
  });
});
