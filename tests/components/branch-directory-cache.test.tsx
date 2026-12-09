import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { notifyBranchesChanged, useBranches } from '@/hooks/useBranches';

const mocked = vi.hoisted(() => ({ userId: 'branch-cache-test', read: vi.fn() }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: mocked.userId } }) }));
vi.mock('@/api', () => ({
  supabase: { from: () => ({ select: () => ({ order: mocked.read }) }) },
}));

it('shares the directory read, and invalidation never restores an older branch response', async () => {
  type Result = { data: { id: string; name: string }[]; error: null };
  const pending: ((value: Result) => void)[] = [];
  mocked.read.mockImplementation(() => new Promise(resolve => pending.push(resolve)));
  const first = renderHook(useBranches);
  const second = renderHook(useBranches);
  await waitFor(() => expect(pending).toHaveLength(1));

  act(notifyBranchesChanged);
  await waitFor(() => expect(pending).toHaveLength(2));
  const latest = [{ id: 'a', name: 'Corrected branch name' }];
  await act(async () => {
    pending[1]({ data: latest, error: null });
    pending[0]({ data: [{ id: 'a', name: 'Old branch name' }], error: null });
  });

  expect(first.result.current.branches).toEqual(latest);
  expect(second.result.current.branches).toEqual(latest);
  const reopened = renderHook(useBranches);
  expect(reopened.result.current.branches).toEqual(latest);
  expect(mocked.read).toHaveBeenCalledTimes(2);

  mocked.userId = 'other-account';
  first.rerender();
  expect(first.result.current.branches).toEqual([]);
  await waitFor(() => expect(pending).toHaveLength(3));
  await act(async () => pending[2]({ data: [], error: null }));
  expect(first.result.current.branches).toEqual([]);
});
