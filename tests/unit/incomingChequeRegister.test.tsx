import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseIncomingChequePage } from '@/features/accounting/services/incomingChequeRead';
const scope = vi.hoisted(() => ({ branch: 'branch-a', allowed: true }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'user' }, session: { user: { id: 'user' } }, loading: false }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => scope.allowed }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en' }) }));
vi.mock('@/lib/branchScope', () => ({ useBranchScope: () => ({ actionBranchId: scope.branch, loading: false, selectedBranchSet: new Set([scope.branch]) }) }));
import { IncomingChequeRegister } from '@/features/accounting/components/IncomingChequeRegister';
import type { ChequePending, ChequeResult } from '@/features/accounting/services/incomingChequeAttempt';
import type { IncomingChequeRecoveryClient } from '@/features/accounting/components/IncomingChequeRecoveryPanel';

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
  it('shows an unresolved attempt, resolves the same ID, and retains it until fresh journal proof succeeds', async () => {
    const journalId = '00000000-0000-4000-8000-000000000005';
    const operationId = '00000000-0000-4000-8000-000000000004';
    let pending: ChequePending | null = { attempt: { actorId: 'user', branchId: 'branch-a', operationId,
      instrumentId: '00000000-0000-4000-8000-000000000003', action:'receive' } };
    const posted: ChequeResult = { status:'posted', state:'pending', journalId };
    const recovery: IncomingChequeRecoveryClient = {
      pending: vi.fn(() => pending),
      submit: vi.fn(),
      resolve: vi.fn(async () => { pending = { attempt: pending!.attempt, result: posted }; return posted; }),
      acknowledge: vi.fn().mockRejectedValueOnce(new Error('JOURNAL_REVIEW_REQUIRED')).mockImplementationOnce(async () => { pending=null; }),
    };
    const factory=vi.fn(()=>recovery);
    const load=vi.fn().mockResolvedValue(fixture());
    render(<IncomingChequeRegister load={load} recovery={factory} />);
    expect(await screen.findByText('Outcome uncertain. Do not repeat the operation; check the same attempt.')).toBeInTheDocument();
    expect(factory).toHaveBeenCalledWith({ actorId:'user',branchId:'branch-a' });
    fireEvent.click(screen.getByRole('button',{name:'Check same attempt'}));
    expect(await screen.findByText(journalId)).toBeInTheDocument();
    expect(recovery.resolve).toHaveBeenCalledTimes(1);
    expect(recovery.submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Verify journal'}));
    expect(await screen.findByText('Evidence could not be verified; the attempt was not cleared.')).toBeInTheDocument();
    expect(screen.getByText(journalId)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Verify journal'}));
    expect(await screen.findByText('Attempt outcome reviewed.')).toBeInTheDocument();
    expect(recovery.acknowledge).toHaveBeenCalledTimes(2);
    expect(recovery.acknowledge).toHaveBeenLastCalledWith(operationId);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('blocks recovery when secure storage is unavailable and removes old branch pending evidence immediately', async () => {
    let finish!: (r: ChequeResult)=>void;
    const posted: ChequeResult={status:'posted',state:'pending',journalId:'00000000-0000-4000-8000-000000000005'};
    const recovery: IncomingChequeRecoveryClient = {
      pending:()=>({attempt:{actorId:'user',branchId:'branch-a',operationId:'00000000-0000-4000-8000-000000000004',instrumentId:'00000000-0000-4000-8000-000000000003',action:'receive'}}),
      resolve:vi.fn(()=>new Promise<ChequeResult>(resolve=>{finish=resolve;})),submit:vi.fn(),acknowledge:vi.fn(),
    };
    const factory=vi.fn((s:{branchId:string})=>{if(s.branchId==='branch-b')throw new Error('storage');return recovery;});
    const load=vi.fn().mockResolvedValueOnce(fixture()).mockResolvedValueOnce(fixture('branch-b','CHEQUE-B'));
    const {rerender}=render(<IncomingChequeRegister load={load} recovery={factory} />);
    fireEvent.click(await screen.findByRole('button',{name:'Check same attempt'}));
    scope.branch='branch-b';
    rerender(<IncomingChequeRegister load={load} recovery={factory} />);
    expect(await screen.findByText('CHEQUE-B')).toBeInTheDocument();
    expect(screen.getByText('Cheque recovery is unavailable. Do not start another operation until secure storage and access are restored.')).toBeInTheDocument();
    await act(async()=>{finish(posted);});
    expect(screen.queryByText(posted.journalId)).not.toBeInTheDocument();
    expect(recovery.acknowledge).not.toHaveBeenCalled();
  });
  it('opt-in submit is locked, retains attempt and waits for verified journal', async()=>{
    const branch='00000000-0000-4000-8000-000000000010', bank='00000000-0000-4000-8000-000000000012';
    scope.branch=branch;
    const source=fixture(branch), instrumentId=source.rows[0].id;
    const operationId='00000000-0000-4000-8000-000000000014',journalId='00000000-0000-4000-8000-000000000015';
    const posted:ChequeResult={status:'posted',state:'cleared',journalId};
    let pending:ChequePending|null=null,resolveSubmit!:(r:ChequeResult)=>void;
    const recovery:IncomingChequeRecoveryClient={pending:()=>pending,resolve:vi.fn(),acknowledge:vi.fn(async()=>{pending=null}),submit:vi.fn(async()=>{
      pending={attempt:{actorId:'user',branchId:branch,operationId,instrumentId,action:'clear'}};
      const result=await new Promise<ChequeResult>(resolve=>{resolveSubmit=resolve});pending={attempt:pending!.attempt,result};return result;
    })};
    const load=vi.fn().mockResolvedValue(source);
    const lifecycle=vi.fn().mockResolvedValue({branch_id:branch,instrument_id:instrumentId,action:'clear',has_more:false,next_id:null,rows:[{id:bank,branch_id:branch,label:'Bank A'}]});
    render(<IncomingChequeRegister load={load} recovery={()=>recovery} lifecycle={lifecycle}/>);
    fireEvent.change(await screen.findByRole('combobox',{name:'Cheque'}),{target:{value:instrumentId}});
    await screen.findByRole('option',{name:'Bank A'});
    fireEvent.change(screen.getByRole('combobox',{name:'Bank account'}),{target:{value:bank}});
    const submitButton=screen.getByRole('button',{name:'Submit cheque action'});
    fireEvent.click(submitButton);fireEvent.click(submitButton);
    expect(recovery.submit).toHaveBeenCalledTimes(1);
    await act(async()=>{resolveSubmit(posted)});
    expect(await screen.findByText(journalId)).toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Submit cheque action'})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Verify journal'}));
    expect(await screen.findByText('Attempt outcome reviewed.')).toBeInTheDocument();
    expect(recovery.acknowledge).toHaveBeenCalledWith(operationId);
  });
});
