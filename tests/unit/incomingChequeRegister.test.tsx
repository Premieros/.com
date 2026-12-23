import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseIncomingChequePage } from '@/features/accounting/services/incomingChequeRead';
const scope = vi.hoisted(() => ({ branch: 'branch-a', allowed: true }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'user' }, session: { user: { id: 'user' } }, loading: false }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => scope.allowed }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en' }) }));
vi.mock('@/lib/branchScope', () => ({ useBranchScope: () => ({ actionBranchId: scope.branch, loading: false, selectedBranchSet: new Set([scope.branch]) }) }));
import { IncomingChequeRegister } from '@/features/accounting/components/IncomingChequeRegister';

function fixture(branch = 'branch-a', number = 'CHEQUE-A') {
  return { branch_id: branch, has_more: false, next_cursor: null, rows: [{
    id: '00000000-0000-4000-8000-000000000001', branch_id: branch, instrument_number: number, invoice_number: 'INV-1',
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
  it('checks exact ordered cursor, 20-row page size and next/previous navigation', async () => {
    const firstRow = fixture().rows[0];
    const rows = Array.from({length:20}, (_,i) => ({
      ...firstRow, id: '00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),
      instrument_number: 'P-'+(i+1),
    }));
    const cursor = { due_on: rows[19].due_on, id: rows[19].id };
    const first = { branch_id:'branch-a', has_more:true,next_cursor:cursor,rows };
    const next = { ...fixture('branch-a','P-21'), rows:[{...firstRow,
      id:'00000000-0000-4000-8000-000000000021', instrument_number:'P-21'}] };
    expect(parseIncomingChequePage(first,'branch-a')?.next_cursor).toEqual(cursor);
    expect(parseIncomingChequePage({...first,next_cursor:{...cursor,id:rows[0].id}},'branch-a')).toBeNull();
    expect(parseIncomingChequePage({...first,rows:[...rows].reverse()},'branch-a')).toBeNull();
    expect(parseIncomingChequePage({...first,rows:rows.slice(0,19)},'branch-a')).toBeNull();
    expect(parseIncomingChequePage(first,'branch-a',cursor)).toBeNull();
    expect(parseIncomingChequePage(next,'branch-a',cursor)?.rows[0].instrument_number).toBe('P-21');
    const load = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(next).mockResolvedValueOnce(first);
    render(<IncomingChequeRegister load={load} />);
    expect(await screen.findByText('P-20')).toBeInTheDocument();
    expect(load).toHaveBeenNthCalledWith(1,'branch-a',null);
    fireEvent.click(screen.getByRole('button',{name:'Next'}));
    expect(await screen.findByText('P-21')).toBeInTheDocument();
    expect(screen.queryByText('P-20')).not.toBeInTheDocument();
    expect(load).toHaveBeenNthCalledWith(2,'branch-a',cursor);
    expect(screen.getByRole('button',{name:'Next'})).toBeDisabled();
    fireEvent.click(screen.getByRole('button',{name:'Previous'}));
    expect(await screen.findByText('P-20')).toBeInTheDocument();
    expect(load).toHaveBeenNthCalledWith(3,'branch-a',null);
  });

  it('shows a verification error, not an empty register, for mismatched data', async () => {
    const load = vi.fn().mockResolvedValue(fixture('branch-b'));
    render(<IncomingChequeRegister load={load} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not verify');
    expect(screen.queryByText('No cheques in the permitted scope.')).not.toBeInTheDocument();
  });
});
