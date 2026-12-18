import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPaginatedRowsSessionCache, usePaginatedRows } from '@/hooks/usePaginatedRows';

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'test-user' } }) }));
vi.mock('@/api', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: (_column: string, branch: string) => ({
          range: (from: number, to: number) => read(branch, from, undefined, undefined, to),
          or: (filter: string) => ({
            range: (from: number, to: number) => ({ abortSignal: (signal: AbortSignal) => read(branch, from, filter, signal, to) }),
          }),
        }),
      }),
    }),
  },
}));

describe('paginated table scope', () => {
  beforeEach(() => { read.mockReset(); clearPaginatedRowsSessionCache(); });

  it('clears cached rows when the server revokes access', async () => {
    read.mockResolvedValueOnce({ data: ['restricted invoice'], error: null });
    const { result } = renderHook(() => usePaginatedRows<string>({ table: 'scope-proof', branch_id: 'first' }));
    await waitFor(() => expect(result.current.rows).toEqual(['restricted invoice']));
    read.mockResolvedValueOnce({ data: null, status: 403, error: { code: '42501', message: 'permission denied' } });
    await act(() => result.current.refresh());
    expect(result.current.rows).toEqual([]);
    expect(result.current.error).toBeTruthy();
  });

  it('aborts superseded searches and never presents the cancelled result', async () => {
    let oldSignal!: AbortSignal;
    let finishOldSearch!: (value: { data: string[]; error: null }) => void;
    read.mockImplementationOnce((_branch, _from, _filter, signal: AbortSignal) => {
      oldSignal = signal;
      return new Promise(resolve => { finishOldSearch = resolve; });
    }).mockResolvedValueOnce({ data: ['latest match'], error: null });
    const { result, rerender } = renderHook(
      ({ term }) => usePaginatedRows<string>({
        table: 'scope-proof', branch_id: 'first', search: { term, columns: ['name'] },
      }),
      { initialProps: { term: 'old' } },
    );

    rerender({ term: 'new' });
    expect(oldSignal.aborted).toBe(true);
    await waitFor(() => expect(result.current.rows).toEqual(['latest match']));
    await act(async () => finishOldSearch({ data: ['old match'], error: null }));
    expect(result.current.rows).toEqual(['latest match']);
    expect(result.current.error).toBeNull();
  });

  it('reuses a fresh low-volatility list for the same branch but never skips explicit refresh', async () => {
    read.mockResolvedValue({ data: ['first branch'], error: null });
    const mount = (branch: string) => renderHook(() => usePaginatedRows<string>({
      table: 'metadata-proof', branch_id: branch, freshForMs: 15_000,
    }));
    const initial = mount('first');
    await waitFor(() => expect(initial.result.current.rows).toEqual(['first branch']));
    initial.unmount();
    const reopened = mount('first');
    expect(reopened.result.current.rows).toEqual(['first branch']);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockResolvedValue({ data: ['updated'], error: null });
    await act(() => reopened.result.current.refresh());
    expect(reopened.result.current.rows).toEqual(['updated']);
    reopened.unmount();
    const other = mount('second');
    expect(other.result.current.rows).toEqual([]);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  });

  it('never flashes an expired display snapshot', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      const mount = () => renderHook(() => usePaginatedRows<string>({ table: 'expiry-proof', branch_id: 'first' }));
      read.mockResolvedValueOnce({ data: ['old'], error: null });
      const original = mount();
      await waitFor(() => expect(original.result.current.rows).toEqual(['old']));
      original.unmount();
      now.mockReturnValue(1_300_001);
      read.mockResolvedValueOnce({ data: ['current'], error: null });
      const reopened = mount();
      expect(reopened.result.current.rows).toEqual([]);
      await waitFor(() => expect(reopened.result.current.rows).toEqual(['current']));
    } finally {
      now.mockRestore();
    }
  });

  it('fetches exactly 20 rows at a time without skipping the last row or breaking export', async () => {
    const items = Array.from({ length: 40 }, (_, index) => String(index));
    read.mockImplementation((_branch, from, _filter, _signal, to) => Promise.resolve({
      data: items.slice(from, to + 1), error: null,
    }));
    const { result } = renderHook(() => usePaginatedRows<string>({
      table: 'strict-proof', branch_id: 'first', pageSize: 20, strictPageSize: true,
    }));
    await waitFor(() => expect(result.current.rows).toHaveLength(20));
    expect(result.current.hasMore).toBe(true);
    await act(() => result.current.loadMore());
    expect(result.current.rows).toEqual(items);
    await act(() => result.current.loadMore());
    expect(result.current.hasMore).toBe(false);
    expect(result.current.total).toBe(40);
    expect(read.mock.calls.map(([, from, , , to]) => [from, to])).toEqual([[0, 19], [20, 39], [40, 59]]);
    await expect(result.current.fetchAll()).resolves.toEqual(items);
  });

  it('ignores callbacks retained before switching branches and cancels an old export', async () => {
    let completeExport!: (result: { data: string[]; error: null }) => void;
    read.mockResolvedValueOnce({ data: ['first'], error: null });
    read.mockImplementationOnce(() => new Promise(resolve => { completeExport = resolve; }));
    read.mockResolvedValue({ data: ['second'], error: null });

    const { result, rerender } = renderHook(
      ({ branch }) => usePaginatedRows<string>({ table: 'scope-proof', branch_id: branch }),
      { initialProps: { branch: 'first' } },
    );
    await waitFor(() => expect(result.current.rows).toEqual(['first']));
    const oldRefresh = result.current.refresh;
    const oldUpdate = result.current.setRows;
    const cancelled = expect(result.current.fetchAll()).rejects.toThrow('PAGINATED_SCOPE_CHANGED');

    rerender({ branch: 'second' });
    await waitFor(() => expect(result.current.rows).toEqual(['second']));
    await act(async () => {
      await oldRefresh();
      oldUpdate(['old branch data']);
      completeExport({ data: ['first'], error: null });
    });
    await cancelled;
    expect(result.current.rows).toEqual(['second']);
    expect(read.mock.calls.filter(([branch]) => branch === 'first')).toHaveLength(2);
  });
});
