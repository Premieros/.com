import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserChequeAttempts, type ChequeBrowserPorts, type ChequeSession } from '@/features/accounting/services/incomingChequeBrowser';
import type { ChequeAttempt, ChequeScope } from '@/features/accounting/services/incomingChequeAttempt';

const actorId = '00000000-0000-4000-8000-000000000001';
const branchId = '00000000-0000-4000-8000-000000000002';
const instrumentId = '00000000-0000-4000-8000-000000000003';
const operationId = '00000000-0000-4000-8000-000000000004';
const journalId = '00000000-0000-4000-8000-000000000005';
const scope = { actorId, branchId };
const session = { ...scope, accessToken: 'volatile-token' };
const evidence = (a: ChequeAttempt) => ({
  operation_id: a.operationId, actor_id: a.actorId, branch_id: a.branchId,
  instrument_id: a.instrumentId, action: a.action, journal_id: journalId, state: 'pending',
});
function setup() {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  let tail: Promise<unknown> = Promise.resolve();
  const request = vi.fn((_name: string, _opts: unknown, callback: () => Promise<unknown>) => {
    const next = tail.then(callback, callback);
    tail = next.catch(() => undefined);
    return next;
  });
  vi.stubGlobal('window', { isSecureContext: true, localStorage: storage, crypto: { randomUUID: () => operationId } });
  vi.stubGlobal('navigator', { locks: { request } });
  let active: ChequeScope | null = scope;
  const ports = {
    currentScope: () => active,
    authenticatedSession: vi.fn<ChequeBrowserPorts['authenticatedSession']>(async () => session),
    attempt: vi.fn<ChequeBrowserPorts['attempt']>(async (_s, a) => ({ ...evidence(a), status: 'posted' })),
    journal: vi.fn<ChequeBrowserPorts['journal']>(async (_s, a) => ({ ...evidence(a), posted: true })),
  };
  return { ports, data, request, change: (s: ChequeScope | null) => { active = s; }, open: (timeoutMs = 100) => createBrowserChequeAttempts(scope, ports, timeoutMs) };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
describe('opt-in incoming cheque browser adapter', () => {
  it('uses a shared browser lock and durable metadata, requires fresh matching journal review and never stores token/payload', async () => {
    const { open, ports, data, request } = setup();
    const c = open();
    await c.submit(instrumentId, 'receive', { number: 'sensitive-number' });
    expect(ports.attempt).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(expect.stringContaining(actorId), { mode: 'exclusive' }, expect.any(Function));
    expect([...data.values()].join('')).not.toMatch(/volatile-token|sensitive-number/);
    const reopened = open();
    await expect(reopened.submit(instrumentId, 'receive', {})).rejects.toThrow('RESOLVE_OR_REVIEW_EXISTING_ATTEMPT');
    ports.journal.mockImplementationOnce(async (_s, a) => ({ ...evidence(a), branch_id: instrumentId, posted: true }));
    await expect(reopened.acknowledge(operationId)).rejects.toThrow('JOURNAL_REVIEW_REQUIRED');
    expect(reopened.pending()?.result).toEqual({ status: 'posted', journalId, state: 'pending' });
    await reopened.acknowledge(operationId);
    expect(reopened.pending()).toBeNull();
    expect(ports.journal).toHaveBeenCalledTimes(2);
  });
  it('fails closed without browser cross-tab locking or a secure context', () => {
    const { open } = setup();
    vi.stubGlobal('navigator', {});
    expect(() => open()).toThrow('SAFE_BROWSER_STORAGE_UNAVAILABLE');
  });
  it('rejects a different authenticated actor without sending the mutation', async () => {
    const { open, ports } = setup();
    ports.authenticatedSession.mockResolvedValueOnce({ ...session, actorId: instrumentId });
    const c = open();
    await expect(c.submit(instrumentId, 'receive', {})).rejects.toThrow('SESSION_CHANGED');
    expect(ports.attempt).not.toHaveBeenCalled();
    expect(c.pending()?.attempt.operationId).toBe(operationId);
  });
  it('times out an authentication lookup and prevents a late auth response starting the mutation', async () => {
    vi.useFakeTimers();
    const { open, ports } = setup();
    let finish!: (s: ChequeSession) => void;
    ports.authenticatedSession.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const c = open();
    const rejected = expect(c.submit(instrumentId, 'receive', {})).rejects.toThrow('CHEQUE_REQUEST_TIMEOUT');
    await vi.advanceTimersByTimeAsync(101);
    await rejected;
    finish(session);
    await Promise.resolve(); await Promise.resolve();
    expect(ports.attempt).not.toHaveBeenCalled();
    expect(c.pending()?.result).toBeUndefined();
  });
  it('bounds an uncertain submit, aborts waiting, resolves the same UUID and never resends payload', async () => {
    vi.useFakeTimers();
    const { open, ports } = setup();
    let signal: AbortSignal | undefined;
    ports.attempt.mockImplementationOnce((_s, _a, _mode, _payload, requestSignal) => {
      signal = requestSignal;
      return new Promise(() => {});
    });
    const c = open();
    const rejected = expect(c.submit(instrumentId, 'receive', { number: 'test' })).rejects.toThrow('CHEQUE_REQUEST_TIMEOUT');
    await vi.advanceTimersByTimeAsync(101);
    await rejected;
    expect(signal?.aborted).toBe(true);
    expect(c.pending()?.attempt.operationId).toBe(operationId);
    expect(await open().resolve()).toEqual({ status: 'posted', journalId, state: 'pending' });
    expect(ports.attempt.mock.calls[1].slice(1, 4)).toEqual([expect.objectContaining({ operationId }), 'resolve', undefined]);
  });
  it('does not disclose old-scope evidence or clear it after a branch switch during journal readback', async () => {
    const { open, ports, change } = setup();
    const c = open();
    await c.submit(instrumentId, 'receive', {});
    ports.journal.mockImplementationOnce(async (_s, a) => {
      change({ actorId, branchId: instrumentId });
      return { ...evidence(a), posted: true };
    });
    await expect(c.acknowledge(operationId)).rejects.toThrow('SCOPE_CHANGED');
    expect(() => c.pending()).toThrow('SCOPE_CHANGED');
    change(scope);
    expect(open().pending()?.result).toEqual({ status: 'posted', journalId, state: 'pending' });
  });
});
