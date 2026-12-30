import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiningArea } from '@/lib/types';

type Result = { data: DiningArea[] | null; error: unknown };
const mock = vi.hoisted(() => ({ reads: [] as { branch: string; order: string[] }[], responses: [] as Promise<Result>[], from: vi.fn() }));
vi.mock('@/api', () => ({ supabase: { from: (table: string) => {
  mock.from(table);
  let branch = '';
  const order: string[] = [];
  const query = {
    select: () => query,
    eq: (key: string, value: string) => { expect(key).toBe('branch_id'); branch = value; return query; },
    order: (key: string) => { order.push(key); return query; },
    then: (resolve: (v: Result) => unknown, reject: (e: unknown) => unknown) => {
      mock.reads.push({ branch, order });
      const response = mock.responses.shift();
      if (!response) throw new Error('Unexpected dining area read');
      return response.then(resolve, reject);
    },
  };
  return query;
} } }));

import { useScopedDiningAreas } from '@/features/pos/hooks/useScopedDiningAreas';

function deferred() {
  let resolve!: (value: Result) => void;
  const promise = new Promise<Result>(done => { resolve = done; });
  mock.responses.push(promise);
  return resolve;
}
const row = (branch_id: string, id: string) => ({ id, branch_id, name: id } as DiningArea);
beforeEach(() => { mock.reads.length = 0; mock.responses.length = 0; mock.from.mockClear(); });

describe('actor and active-branch scoped dining areas', () => {
  it('does not read any areas while actor or branch is unresolved; distinguishes pending, empty and error', async () => {
    const { result, rerender, unmount } = renderHook(({ actor, branch }) => useScopedDiningAreas(actor, branch), { initialProps: { actor: '', branch: '' } });
    await act(async () => { await result.current.refresh(); });
    rerender({ actor: 'actor-a', branch: '' });
    await act(async () => { await result.current.refresh(); });
    expect(mock.from).not.toHaveBeenCalled();
    expect(result.current.areas).toEqual([]);
    rerender({ actor: 'actor-a', branch: 'branch-a' });
    expect(result.current.loading).toBe(true);
    const empty = deferred();
    act(() => { void result.current.refresh(); });
    await act(async () => empty({ data: [], error: null }));
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.areas).toEqual([]);
    const failed = deferred();
    act(() => { void result.current.refresh(); });
    expect(result.current.loading).toBe(true);
    await act(async () => failed({ data: null, error: { message: 'synthetic read failure' } }));
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toEqual({ message: 'synthetic read failure' });
    expect(mock.reads).toEqual([{ branch: 'branch-a', order: ['name'] }, { branch: 'branch-a', order: ['name'] }]);
    unmount();
  });

  it('settles an offline scope honestly without starting any network read', async () => {
    const offline = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      const { result, unmount } = renderHook(() => useScopedDiningAreas('actor-a', 'branch-a'));
      await act(async () => { await result.current.refresh(); });
      expect(mock.from).not.toHaveBeenCalled();
      expect(result.current.loading).toBe(false);
      expect(result.current.areas).toEqual([]);
      expect(result.current.error).toEqual(new Error('DINING_AREAS_OFFLINE'));
      unmount();
    } finally { offline.mockRestore(); }
  });

  it('rejects late A→B→A responses and unexpected branch rows, even if earlier branch returned after current A', async () => {
    const { result, rerender, unmount } = renderHook(({ actor, branch }) => useScopedDiningAreas(actor, branch), { initialProps: { actor: 'actor-a', branch: 'branch-a' } });
    const oldA = deferred();
    act(() => { void result.current.refresh('sort_order'); });
    const staleProjection = result.current.setAreas;
    rerender({ actor: 'actor-a', branch: 'branch-b' });
    expect(result.current.areas).toEqual([]);
    const oldB = deferred();
    act(() => { void result.current.refresh('sort_then_name'); });
    rerender({ actor: 'actor-a', branch: 'branch-a' });
    expect(result.current.loading).toBe(true);
    const freshA = deferred();
    act(() => { void result.current.refresh(); });
    await act(async () => freshA({ data: [row('branch-a', 'current-a'), row('branch-b', 'unexpected-row')], error: null }));
    expect(result.current.areas.map(area => area.id)).toEqual(['current-a']);
    await act(async () => { oldA({ data: [row('branch-a', 'previous-a')], error: null }); oldB({ data: [row('branch-b', 'previous-b')], error: null }); });
    act(() => staleProjection([row('branch-a', 'stale-local')]));
    expect(result.current.areas.map(area => area.id)).toEqual(['current-a']);
    expect(result.current.loading).toBe(false);
    expect(mock.reads).toEqual([{ branch: 'branch-a', order: ['sort_order'] }, { branch: 'branch-b', order: ['sort_order', 'name'] }, { branch: 'branch-a', order: ['name'] }]);
    unmount();
  });

  it('hides old actor data immediately and keeps only latest same-scope refresh', async () => {
    const { result, rerender, unmount } = renderHook(({ actor, branch }) => useScopedDiningAreas(actor, branch), { initialProps: { actor: 'actor-a', branch: 'branch-a' } });
    const a = deferred();
    act(() => { void result.current.refresh(); });
    await act(async () => a({ data: [row('branch-a', 'actor-a-visible')], error: null }));
    const lateA = deferred();
    act(() => { void result.current.refresh(); });
    rerender({ actor: 'actor-b', branch: 'branch-a' });
    expect(result.current.areas).toEqual([]);
    expect(result.current.loading).toBe(true);
    const firstB = deferred();
    act(() => { void result.current.refresh(); });
    const lastB = deferred();
    act(() => { void result.current.refresh(); });
    await act(async () => lastB({ data: [row('branch-a', 'actor-b-latest')], error: null }));
    await act(async () => { lateA({ data: [row('branch-a', 'actor-a-late')], error: null }); firstB({ data: [row('branch-a', 'actor-b-older')], error: null }); });
    expect(result.current.areas.map(area => area.id)).toEqual(['actor-b-latest']);
    expect(result.current.loading).toBe(false);
    unmount();
  });
});
