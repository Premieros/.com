import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePosRealtime } from '@/features/pos/hooks/usePosRealtime';
import { useActiveOrders } from '@/features/pos/hooks/useActiveOrders';
import type { PosRealtimeData } from '@/features/pos/types';

const mock = vi.hoisted(() => ({ fetch: vi.fn(), wake: new Map<string, () => void>() }));
const empty: PosRealtimeData = { orders: [], tables: [], orderItems: [], kitchenSends: [], watchedOrderIds: [] };
vi.mock('@/features/pos/services/posOrders', () => ({
  fetchActiveOrders: mock.fetch,
  EMPTY_POS_REALTIME: { orders: [], tables: [], orderItems: [], kitchenSends: [], watchedOrderIds: [] },
}));
vi.mock('@/features/pos/services/posRealtime', () => ({
  posRealtimeEventMatchesWatchedOrders: () => true,
  subscribePosRealtime: ({ branchId, onEvent }: { branchId: string; onEvent: () => void }) => {
    mock.wake.set(branchId, onEvent);
    return () => { mock.wake.delete(branchId); };
  },
}));

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(100_000);
  mock.fetch.mockReset().mockResolvedValue(empty); mock.wake.clear();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});
afterEach(() => { cleanup(); vi.useRealTimers(); delete (document as unknown as { hidden?: boolean }).hidden; });

it('bounds full snapshots during sustained notifications and retains the final refresh', async () => {
  const hook = renderHook(() => usePosRealtime('a'));
  await act(async () => {});
  for (let i = 0; i < 20; i++) {
    await act(async () => { mock.wake.get('a')?.(); await vi.advanceTimersByTimeAsync(500); });
  }
  expect(mock.fetch.mock.calls.length).toBeLessThanOrEqual(6);
  expect(mock.fetch.mock.calls.length).toBeGreaterThan(1);
  expect(hook.result.current.loading).toBe(false);
  await act(async () => { mock.wake.get('a')?.(); await vi.advanceTimersByTimeAsync(2_000); });
  expect(mock.fetch).toHaveBeenLastCalledWith('a', expect.any(Function));
});

it('shows tables while the full order snapshot is still pending and ignores an old branch callback', async () => {
  const callbacks = new Map<string, (tables: PosRealtimeData['tables']) => void>();
  let finish!: (value: PosRealtimeData) => void;
  mock.fetch.mockImplementation((branch, onTables) => {
    callbacks.set(branch, onTables);
    return new Promise<PosRealtimeData>(resolve => { finish = resolve; });
  });
  const hook = renderHook(({ branch }) => usePosRealtime(branch), { initialProps: { branch: 'a' } });
  const tables = [{ id: 'table-a', branch_id: 'a' }] as PosRealtimeData['tables'];
  act(() => callbacks.get('a')?.(tables));
  expect(hook.result.current.data.tables).toEqual(tables);
  expect(hook.result.current.loading).toBe(true);
  hook.rerender({ branch: 'b' });
  act(() => callbacks.get('a')?.(tables));
  expect(hook.result.current.data.tables).toEqual([]);
  await act(async () => { finish(empty); });
  hook.unmount();
});

it('finishes initial loading despite an event during a slow read, then refreshes once', async () => {
  let finish!: (value: PosRealtimeData) => void;
  mock.fetch.mockImplementationOnce(() => new Promise<PosRealtimeData>(resolve => { finish = resolve; }));
  const hook = renderHook(() => usePosRealtime('a'));
  await act(async () => { mock.wake.get('a')?.(); await vi.advanceTimersByTimeAsync(2_000); });
  expect(mock.fetch).toHaveBeenCalledTimes(1);
  await act(async () => { finish(empty); });
  expect(hook.result.current.loading).toBe(false);
  expect(mock.fetch).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(150); });
  expect(mock.fetch).toHaveBeenCalledTimes(2);
});

it('reads the new branch before ending its loading and never schedules work after unmount', async () => {
  let finish!: (value: PosRealtimeData) => void;
  mock.fetch.mockImplementationOnce(() => new Promise<PosRealtimeData>(resolve => { finish = resolve; }));
  const hook = renderHook(({ branch }) => usePosRealtime(branch), { initialProps: { branch: 'a' } });
  hook.rerender({ branch: 'b' });
  expect(hook.result.current.loading).toBe(true);
  await act(async () => { finish(empty); });
  expect(mock.fetch.mock.calls.map(args => args[0])).toEqual(['a', 'b']);
  expect(hook.result.current.loading).toBe(false);
  act(() => { mock.wake.get('b')?.(); });
  hook.unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(mock.fetch).toHaveBeenCalledTimes(2);
});

const snapshotFor = (branch: string, id: string): PosRealtimeData => ({
  ...empty,
  orders: [{ id, branch_id: branch, status: 'open' } as PosRealtimeData['orders'][number]],
  watchedOrderIds: [id],
});

it('never renders the prior branch snapshot or error under a newly selected branch or signout', async () => {
  const commits: Array<{ branch: string; ids: string[]; loading: boolean; error: string }> = [];
  mock.fetch.mockResolvedValueOnce(snapshotFor('a', 'a-order')).mockRejectedValueOnce(new Error('a-only-error'));
  const hook = renderHook(({ branch }) => {
    const state = usePosRealtime(branch);
    commits.push({ branch, ids: state.data.watchedOrderIds, loading: state.loading, error: state.error });
    return state;
  }, { initialProps: { branch: 'a' } });
  await act(async () => {});
  await act(async () => { mock.wake.get('a')?.(); await vi.advanceTimersByTimeAsync(2_000); });
  expect(hook.result.current.data.watchedOrderIds).toEqual(['a-order']);
  expect(hook.result.current.error).toBe('a-only-error');
  mock.fetch.mockResolvedValueOnce(snapshotFor('b', 'b-order'));
  hook.rerender({ branch: 'b' });
  await act(async () => {});
  expect(commits.filter(row => row.branch === 'b').every(row => !row.ids.includes('a-order') && row.error !== 'a-only-error')).toBe(true);
  expect(hook.result.current.data.watchedOrderIds).toEqual(['b-order']);
  hook.rerender({ branch: '' });
  expect(commits.filter(row => row.branch === '').every(row => row.ids.length === 0 && row.error === '' && !row.loading)).toBe(true);
});

it('does not start reads from a retired callback after branch switch, signout or unmount', async () => {
  const hook = renderHook(({ branch }) => usePosRealtime(branch), { initialProps: { branch: 'a' } });
  await act(async () => {});
  const wakeA = mock.wake.get('a')!;
  hook.rerender({ branch: 'b' });
  await act(async () => {});
  const wakeB = mock.wake.get('b')!;
  await act(async () => { wakeA(); await vi.advanceTimersByTimeAsync(5_000); });
  expect(mock.fetch.mock.calls.map(args => args[0])).toEqual(['a', 'b']);
  hook.rerender({ branch: '' });
  await act(async () => { wakeB(); await vi.advanceTimersByTimeAsync(5_000); });
  expect(mock.fetch.mock.calls.map(args => args[0])).toEqual(['a', 'b']);
  hook.unmount();
  await act(async () => { wakeA(); wakeB(); await vi.advanceTimersByTimeAsync(5_000); });
  expect(mock.fetch.mock.calls.map(args => args[0])).toEqual(['a', 'b']);
});

it('does not publish an old in-flight snapshot after A to B to A selection', async () => {
  let finishOld!: (value: PosRealtimeData) => void;
  let finishNew!: (value: PosRealtimeData) => void;
  mock.fetch.mockImplementationOnce(() => new Promise<PosRealtimeData>(resolve => { finishOld = resolve; }))
    .mockResolvedValueOnce(snapshotFor('b', 'retired-b'))
    .mockImplementationOnce(() => new Promise<PosRealtimeData>(resolve => { finishNew = resolve; }));
  const hook = renderHook(({ branch }) => usePosRealtime(branch), { initialProps: { branch: 'a' } });
  hook.rerender({ branch: 'b' });
  hook.rerender({ branch: 'a' });
  await act(async () => { finishOld(snapshotFor('a', 'retired-order')); });
  expect(hook.result.current.data.watchedOrderIds).toEqual([]);
  expect(mock.fetch.mock.calls.map(args => args[0])).toEqual(['a', 'b', 'a']);
  expect(hook.result.current.loading).toBe(true);
  await act(async () => { finishNew(snapshotFor('a', 'fresh-order')); });
  expect(hook.result.current.data.watchedOrderIds).toEqual(['fresh-order']);
  expect(hook.result.current.loading).toBe(false);
});

it('ignores a late in-flight response with a retired queued callback after unmount', async () => {
  let finish!: (value: PosRealtimeData) => void;
  mock.fetch.mockImplementationOnce(() => new Promise<PosRealtimeData>(resolve => { finish = resolve; }));
  const hook = renderHook(() => usePosRealtime('a'));
  const wakeA = mock.wake.get('a')!;
  hook.unmount();
  await act(async () => { finish(snapshotFor('a', 'retired')); wakeA(); await vi.advanceTimersByTimeAsync(5_000); });
  expect(mock.fetch).toHaveBeenCalledTimes(1);
});

it('keeps an authoritative same-branch transfer result over an older in-flight refresh', async () => {
  let finish!: (value: PosRealtimeData) => void;
  mock.fetch.mockResolvedValueOnce(snapshotFor('a', 'original')).mockImplementationOnce(() => new Promise<PosRealtimeData>(resolve => { finish = resolve; }));
  const hook = renderHook(() => usePosRealtime('a'));
  await act(async () => {});
  await act(async () => { mock.wake.get('a')?.(); await vi.advanceTimersByTimeAsync(2_000); });
  const fresh = snapshotFor('a', 'replacement');
  act(() => hook.result.current.applyTransferSnapshot({
    orders: fresh.orders, orderItems: [], kitchenSends: [], tables: [], order_ids: ['original', 'replacement'],
  }));
  expect(hook.result.current.data.watchedOrderIds).toEqual(['replacement']);
  await act(async () => { finish(snapshotFor('a', 'original')); });
  expect(hook.result.current.data.watchedOrderIds).toEqual(['replacement']);
});

it('rejects a retired transfer callback after leaving and returning to the same branch', async () => {
  const hook = renderHook(({ branch }) => usePosRealtime(branch), { initialProps: { branch: 'a' } });
  await act(async () => {});
  const retired = hook.result.current.applyTransferSnapshot;
  hook.rerender({ branch: 'b' });
  hook.rerender({ branch: 'a' });
  await act(async () => {});
  const old = snapshotFor('a', 'retired-transfer');
  act(() => retired({ orders: old.orders, orderItems: [], kitchenSends: [], tables: [], order_ids: ['retired-transfer'] }));
  expect(hook.result.current.data.watchedOrderIds).toEqual([]);
});

it('discards a retired in-flight error when returning to the same branch', async () => {
  let fail!: (error: Error) => void;
  let finish!: (value: PosRealtimeData) => void;
  mock.fetch.mockImplementationOnce(() => new Promise<PosRealtimeData>((_, reject) => { fail = reject; }))
    .mockResolvedValueOnce(snapshotFor('b', 'retired-b'))
    .mockImplementationOnce(() => new Promise<PosRealtimeData>(resolve => { finish = resolve; }));
  const hook = renderHook(({ branch }) => usePosRealtime(branch), { initialProps: { branch: 'a' } });
  hook.rerender({ branch: 'b' });
  hook.rerender({ branch: 'a' });
  await act(async () => { fail(new Error('retired branch epoch error')); });
  expect(hook.result.current.error).toBe('');
  expect(hook.result.current.loading).toBe(true);
  await act(async () => { finish(snapshotFor('a', 'fresh-after-error')); });
  expect(hook.result.current.data.watchedOrderIds).toEqual(['fresh-after-error']);
  expect(hook.result.current.error).toBe('');
});

it('publishes current partial tables, not retired A tables on A→B→A or after unmount', async () => {
  const onTables: Array<(tables: PosRealtimeData['tables']) => void> = [];
  const finish: Array<(data: PosRealtimeData) => void> = [];
  mock.fetch.mockImplementation((_, callback) => {
    onTables.push(callback);
    return new Promise<PosRealtimeData>(resolve => finish.push(resolve));
  });
  const hook = renderHook(({ branch }) => usePosRealtime(branch), { initialProps: { branch: 'a' } });
  const tables = (id: string) => [{ id, branch_id: 'a' }] as PosRealtimeData['tables'];
  act(() => onTables[0](tables('old-a')));
  expect(hook.result.current.data.tables).toEqual(tables('old-a'));
  hook.rerender({ branch: 'b' });
  hook.rerender({ branch: 'a' });
  act(() => onTables[0](tables('retired-a')));
  expect(hook.result.current.data.tables).toEqual([]);
  await act(async () => { finish[0](empty); });
  expect(hook.result.current.loading).toBe(true);
  act(() => onTables[2](tables('fresh-a')));
  expect(hook.result.current.data.tables).toEqual(tables('fresh-a'));
  await act(async () => { finish[2]({ ...empty, tables: tables('fresh-a') }); });
  expect(hook.result.current.data.tables).toEqual(tables('fresh-a'));
  hook.unmount();
  act(() => onTables[2](tables('retired-unmounted')));
  expect(mock.fetch.mock.calls.map(args => args[0])).toEqual(['a', 'b', 'a']);
});

it('keeps manual refresh tied to the render scope and rejects stale refresh callbacks', async () => {
  const hook = renderHook(({ branch }) => usePosRealtime(branch), { initialProps: { branch: 'a' } });
  await act(async () => {});
  const refreshA = hook.result.current.refresh;
  hook.rerender({ branch: 'b' });
  await act(async () => {});
  const refreshB = hook.result.current.refresh;
  await act(async () => { await refreshA(); });
  expect(mock.fetch.mock.calls.map(args => args[0])).toEqual(['a', 'b']);
  await act(async () => { await refreshB(); });
  expect(mock.fetch.mock.calls.map(args => args[0])).toEqual(['a', 'b', 'b']);
  hook.rerender({ branch: '' });
  await act(async () => { await refreshB(); await hook.result.current.refresh(); });
  expect(mock.fetch.mock.calls.map(args => args[0])).toEqual(['a', 'b', 'b']);
  hook.unmount();
  await act(async () => { await refreshB(); });
  expect(mock.fetch.mock.calls.map(args => args[0])).toEqual(['a', 'b', 'b']);
});

it('keeps the real active-order hook counters and table maps scoped on the first branch render', async () => {
  const rows = { ...snapshotFor('a','active-order'),
    tables: [{ id:'table-a', branch_id:'a' }] as PosRealtimeData['tables'],
    orderItems: [{ id:'item-a', order_id:'active-order', quantity:1 }] as PosRealtimeData['orderItems'] };
  mock.fetch.mockResolvedValueOnce(rows);
  const observed: Array<{ branch:string; count:number; tables:string[] }> = [];
  const hook = renderHook(({ branch }) => {
    const live = useActiveOrders(branch);
    observed.push({ branch, count:live.counts.active, tables: Object.keys(live.tableById) });
    return live;
  }, { initialProps: {branch:'a'} });
  await act(async () => {});
  expect(hook.result.current.counts.active).toBe(1);
  expect(Object.keys(hook.result.current.tableById)).toEqual(['table-a']);
  hook.rerender({branch:'b'});
  await act(async () => {});
  expect(observed.filter(row => row.branch==='b').every(row => row.count===0 && row.tables.length===0)).toBe(true);
});

it('finishes current branch while the retired branch is still unresolved', async () => {
  let retire!: (value: PosRealtimeData) => void;
  mock.fetch.mockImplementationOnce(() => new Promise<PosRealtimeData>(resolve => { retire = resolve; }))
    .mockResolvedValueOnce(snapshotFor('b', 'fresh-b'));
  const hook = renderHook(({ branch }) => usePosRealtime(branch), { initialProps: { branch: 'a' } });
  hook.rerender({ branch: 'b' });
  await act(async () => {});
  expect(hook.result.current.loading).toBe(false);
  expect(hook.result.current.data.watchedOrderIds).toEqual(['fresh-b']);
  await act(async () => { retire(snapshotFor('a','old-a')); });
  expect(hook.result.current.data.watchedOrderIds).toEqual(['fresh-b']);
});
it('does not claim empty before an initially hidden branch completes its actual snapshot', async () => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  mock.fetch.mockResolvedValueOnce(snapshotFor('a','visible-order'));
  const hook = renderHook(() => usePosRealtime('a'));
  await act(async () => {});
  expect(mock.fetch).not.toHaveBeenCalled();
  expect(hook.result.current.loading).toBe(true);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(hook.result.current.loading).toBe(false);
  expect(hook.result.current.data.watchedOrderIds).toEqual(['visible-order']);
});

it('keeps current A read coalesced while retired A and B finish in reverse order', async () => {
  const finish: Array<(data: PosRealtimeData) => void> = [];
  mock.fetch.mockImplementation(() => new Promise<PosRealtimeData>(resolve => finish.push(resolve)));
  const hook = renderHook(({ branch }) => usePosRealtime(branch), { initialProps: { branch: 'a' } });
  hook.rerender({ branch: 'b' });
  hook.rerender({ branch: 'a' });
  expect(mock.fetch.mock.calls.map(call => call[0])).toEqual(['a','b','a']);
  await act(async () => { finish[1](snapshotFor('b','old-b')); finish[0](snapshotFor('a','old-a')); });
  expect(hook.result.current.loading).toBe(true);
  let queued!: Promise<void>;
  act(() => { queued = hook.result.current.refresh(); });
  expect(mock.fetch).toHaveBeenCalledTimes(3);
  await act(async () => { finish[2](snapshotFor('a','new-a')); await queued; });
  expect(hook.result.current.data.watchedOrderIds).toEqual(['new-a']);
  expect(hook.result.current.loading).toBe(false);
  hook.unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(mock.fetch).toHaveBeenCalledTimes(3);
});
it('reconciles a hidden-tab notification once on resume and stops on signout', async () => {
  mock.fetch.mockResolvedValueOnce(snapshotFor('a','before-hidden')).mockResolvedValueOnce(snapshotFor('a','after-hidden'));
  const hook = renderHook(({branch})=>usePosRealtime(branch), {initialProps:{branch:'a'}});
  await act(async()=>{});
  Object.defineProperty(document,'hidden',{configurable:true,value:true});
  await act(async()=>{ document.dispatchEvent(new Event('visibilitychange')); mock.wake.get('a')?.(); await vi.advanceTimersByTimeAsync(5000); });
  expect(mock.fetch).toHaveBeenCalledTimes(1);
  Object.defineProperty(document,'hidden',{configurable:true,value:false});
  await act(async()=>{ document.dispatchEvent(new Event('visibilitychange')); document.dispatchEvent(new Event('visibilitychange')); });
  expect(mock.fetch).toHaveBeenCalledTimes(2);
  expect(hook.result.current.data.watchedOrderIds).toEqual(['after-hidden']);
  hook.rerender({branch:''});
  await act(async()=>{document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(5000);});
  expect(mock.fetch).toHaveBeenCalledTimes(2);
  expect(hook.result.current.loading).toBe(false);
});
