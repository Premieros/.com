import { describe, expect, it, vi } from 'vitest';
import { createChequeAttemptCoordinator, type ChequeAttempt, type ChequeScope, type ChequeStorage, type ChequeTransport, type ChequeLock } from '@/features/accounting/services/incomingChequeAttempt';
const actorId = '00000000-0000-4000-8000-000000000001';
const branchId = '00000000-0000-4000-8000-000000000002';
const instrumentId = '00000000-0000-4000-8000-000000000003';
const operationId = '00000000-0000-4000-8000-000000000004';
const journalId = '00000000-0000-4000-8000-000000000005';
const scope = { actorId, branchId };
function setup(transport: ChequeTransport) {
  const entries = new Map<string, string>();
  const storage: ChequeStorage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, value); },
    removeItem: key => { entries.delete(key); },
  };
  let active: ChequeScope | null = scope;
  let tail: Promise<unknown> = Promise.resolve();
  const lock: ChequeLock = (_key, fn) => {
    const result = tail.then(fn, fn);
    tail = result.catch(() => undefined);
    return result;
  };
  const coordinator = () => createChequeAttemptCoordinator(scope, storage, lock, transport, () => active, () => operationId);
  return { entries, storage, lock, coordinator, change: (v: ChequeScope | null) => { active = v; } };
}
const evidence = (attempt: ChequeAttempt) => ({ operation_id: attempt.operationId, branch_id: attempt.branchId,
  instrument_id: attempt.instrumentId, action: attempt.action });
const posted = (attempt: ChequeAttempt) => ({ ...evidence(attempt), status: 'posted',
  state: attempt.action === 'receive' ? 'pending' : attempt.action === 'clear' ? 'cleared' : 'returned', journal_id: journalId });
describe('incoming cheque attempt coordinator (isolated)', () => {
  it('durably recovers a missing response through resolve, never resubmits sensitive payload, and blocks until journal is checked', async () => {
    const transport = vi.fn<ChequeTransport>(async (attempt, mode) => {
      if (mode === 'submit') throw new Error('lost response');
      return posted(attempt);
    });
    const { coordinator, entries } = setup(transport);
    await expect(coordinator().submit(instrumentId, 'receive', { number: 'PRIVATE_NUMBER', amount: '10.00' })).rejects.toThrow('lost response');
    expect([...entries.values()].join('')).not.toContain('PRIVATE_NUMBER');
    const reopened = coordinator();
    expect(reopened.pending()?.attempt.operationId).toBe(operationId);
    await expect(reopened.submit(instrumentId, 'receive', {})).rejects.toThrow('RESOLVE_OR_REVIEW_EXISTING_ATTEMPT');
    expect(await reopened.resolve()).toEqual({ status: 'posted', state: 'pending', journalId });
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls[1]).toEqual([expect.objectContaining({ operationId }), 'resolve', undefined]);
    await expect(reopened.acknowledge(operationId)).rejects.toThrow('JOURNAL_REVIEW_REQUIRED');
    await reopened.acknowledge(operationId, journalId);
    expect(reopened.pending()).toBeNull();
  });
  it('serializes two tabs and requires review of a verified not-posted result', async () => {
    const transport = vi.fn<ChequeTransport>(async (attempt, mode) => {
      if (mode === 'submit') throw new Error('timeout');
      return { ...evidence(attempt), status: 'not_posted' };
    });
    const { coordinator } = setup(transport);
    const [a, b] = await Promise.allSettled([coordinator().submit(instrumentId, 'clear', {}), coordinator().submit(instrumentId, 'clear', {})]);
    expect(a.status).toBe('rejected'); expect(b.status).toBe('rejected');
    expect(transport).toHaveBeenCalledTimes(1);
    const c = coordinator();
    expect(await c.resolve()).toEqual({ status: 'not_posted' });
    await c.acknowledge(operationId);
    expect(c.pending()).toBeNull();
  });
  it('rejects wrong branch, instrument or action evidence without clearing the pending attempt', async () => {
    const transport = vi.fn<ChequeTransport>(async attempt => ({ ...posted(attempt), branch_id: actorId }));
    const { coordinator } = setup(transport);
    const c = coordinator();
    await expect(c.submit(instrumentId, 'return_pending', { reason: 'test' })).rejects.toThrow('UNVERIFIED_RESULT');
    await expect(c.resolve()).rejects.toThrow('UNVERIFIED_RESULT');
    expect(c.pending()?.result).toBeUndefined();
  });
  it('does not submit with invalid or unavailable storage', async () => {
    const transport = vi.fn<ChequeTransport>();
    const { storage, lock } = setup(transport);
    storage.setItem = () => { throw new Error('storage unavailable'); };
    const c = createChequeAttemptCoordinator(scope, storage, lock, transport, () => scope, () => operationId);
    await expect(c.submit(instrumentId, 'receive', {})).rejects.toThrow('storage unavailable');
    expect(transport).not.toHaveBeenCalled();
  });
  it('persists in-flight evidence in the old scope, but cannot display it or allow a new attempt after switching', async () => {
    let release!: (value: unknown) => void;
    const transport = vi.fn<ChequeTransport>(() => new Promise(resolve => { release = resolve; }));
    const { coordinator, change } = setup(transport);
    const c = coordinator();
    const running = c.submit(instrumentId, 'receive', {});
    await Promise.resolve(); await Promise.resolve();
    expect(transport).toHaveBeenCalledTimes(1);
    const attempt = transport.mock.calls[0][0];
    change({ actorId, branchId: instrumentId });
    release(posted(attempt));
    await expect(running).rejects.toThrow('SCOPE_CHANGED');
    expect(() => c.pending()).toThrow('SCOPE_CHANGED');
    change(scope);
    expect(coordinator().pending()?.result).toEqual({ status: 'posted', state: 'pending', journalId });
  });
});
