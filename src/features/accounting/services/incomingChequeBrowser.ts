import { createChequeAttemptCoordinator, type ChequeAttempt, type ChequeScope } from './incomingChequeAttempt';

// Opt-in isolated adapter. A future approved transport must bind each call to the
// supplied authenticated session, not whichever user is active after an await.
// It must not retry mutations; abort cancels waiting, not a database transaction.
export type ChequeSession = ChequeScope & { accessToken: string };
export type ChequeBrowserPorts = {
  currentScope: () => ChequeScope | null;
  authenticatedSession: (signal: AbortSignal) => Promise<ChequeSession | null>;
  attempt: (session: Readonly<ChequeSession>, attempt: ChequeAttempt, mode: 'submit' | 'resolve', payload: Readonly<Record<string, unknown>> | undefined, signal: AbortSignal) => Promise<unknown>;
  journal: (session: Readonly<ChequeSession>, attempt: ChequeAttempt, journalId: string, signal: AbortSignal) => Promise<unknown>;
};

const sameScope = (a: ChequeScope | null, b: ChequeScope) =>
  a?.actorId === b.actorId && a.branchId === b.branchId;

export function createBrowserChequeAttempts(scope: ChequeScope, ports: ChequeBrowserPorts, timeoutMs = 15000, projectNamespace = '') {
  const fixedScope = { ...scope };
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30000) throw new Error('INVALID_TIMEOUT');
  if (typeof window === 'undefined' || !window.isSecureContext ||
      typeof navigator.locks?.request !== 'function' || typeof window.crypto?.randomUUID !== 'function') {
    throw new Error('SAFE_BROWSER_STORAGE_UNAVAILABLE');
  }
  // Do not fall back to an in-memory lock or storage: across tabs or reloads
  // that would silently permit a second financial operation.
  const rawStorage = window.localStorage;
  // The explicit RPC adapter uses a project-specific namespace so a staging
  // and production project sharing an actor/branch UUID cannot resolve each
  // other's pending operation. Legacy isolated callers keep their old keys.
  const prefix = projectNamespace ? 'cheque-project:'+projectNamespace+':' : '';
  const storage = {
    getItem: (key:string) => rawStorage.getItem(prefix+key),
    setItem: (key:string,value:string) => rawStorage.setItem(prefix+key,value),
    removeItem: (key:string) => rawStorage.removeItem(prefix+key),
  };
  const currentScope = () => ports.currentScope();
  const assertScope = () => {
    if (!sameScope(currentScope(), fixedScope)) throw new Error('SCOPE_CHANGED');
  };

  async function authenticatedCall<T>(fn: (session: Readonly<ChequeSession>, signal: AbortSignal) => Promise<T>): Promise<T> {
    assertScope();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('CHEQUE_REQUEST_TIMEOUT'));
          controller.abort();
        }, timeoutMs);
      });
      const request = (async () => {
        const session = await ports.authenticatedSession(controller.signal);
        // The session lookup itself can outlast the timeout or a route change.
        if (controller.signal.aborted) throw new Error('CHEQUE_REQUEST_TIMEOUT');
        assertScope();
        if (!session || !sameScope(session, fixedScope) || !session.accessToken) throw new Error('SESSION_CHANGED');
        const bound = Object.freeze({ actorId: session.actorId, branchId: session.branchId, accessToken: session.accessToken });
        return fn(bound, controller.signal);
      })();
      return await Promise.race([request, deadline]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  const coordinator = createChequeAttemptCoordinator(fixedScope, storage,
    async (name, callback) => await navigator.locks.request(prefix+name, { mode: 'exclusive' }, callback),
    (attempt, mode, payload) => authenticatedCall((session, signal) => ports.attempt(session, attempt, mode, payload, signal)),
    currentScope, () => window.crypto.randomUUID());

  // Require a fresh scoped journal read, not a caller echoing the journal ID.
  // This strict evidence contract is a proposal; no public journal endpoint is
  // added and no production UI is wired until native readback is implemented.
  async function acknowledge(operationId: string) {
    const pending = coordinator.pending();
    if (!pending?.result || pending.attempt.operationId !== operationId) throw new Error('UNRESOLVED_ATTEMPT');
    if (pending.result.status !== 'posted') return coordinator.acknowledge(operationId);
    const { attempt, result } = pending;
    const journalId = result.journalId;
    const value = await authenticatedCall((session, signal) => ports.journal(session, attempt, journalId, signal));
    assertScope();
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('JOURNAL_REVIEW_REQUIRED');
    const proof = value as Record<string, unknown>;
    if (proof.journal_id !== journalId || proof.operation_id !== operationId ||
        proof.branch_id !== attempt.branchId || proof.actor_id !== attempt.actorId ||
        proof.instrument_id !== attempt.instrumentId || proof.action !== attempt.action ||
        proof.state !== result.state || proof.posted !== true) throw new Error('JOURNAL_REVIEW_REQUIRED');
    return coordinator.acknowledge(operationId, journalId);
  }
  return { pending: coordinator.pending, submit: coordinator.submit, resolve: coordinator.resolve, acknowledge };
}
