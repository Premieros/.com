// Isolated client contract: no production RPC binding and no browser-global storage default.
// Persist only operation metadata and terminal evidence, never cheque numbers, reasons or amounts.
export type ChequeAction = 'receive' | 'clear' | 'return_pending' | 'return_cleared';
export type ChequeScope = { actorId: string; branchId: string };
export type ChequeAttempt = ChequeScope & { operationId: string; instrumentId: string; action: ChequeAction };
export type ChequeResult =
  | { status: 'posted'; state: 'pending' | 'cleared' | 'returned'; journalId: string }
  | { status: 'rejected'; error: string }
  | { status: 'not_posted' };
export type ChequePending = { attempt: ChequeAttempt; result?: ChequeResult };
export type ChequeTransport = (attempt: ChequeAttempt, mode: 'submit' | 'resolve', payload?: Readonly<Record<string, unknown>>) => Promise<unknown>;
export type ChequeStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type ChequeLock = <T>(name: string, callback: () => Promise<T>) => Promise<T>;

const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const actions: readonly ChequeAction[] = ['receive', 'clear', 'return_pending', 'return_cleared'];
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const stateFor = (action: ChequeAction) => action === 'receive' ? 'pending' : action === 'clear' ? 'cleared' : 'returned';
const errorCode = (v: unknown): v is string => typeof v === 'string' && /^[A-Z0-9_]{1,80}$/.test(v);
function validAttempt(v: unknown, scope: ChequeScope): v is ChequeAttempt {
  return record(v) && uuid(v.actorId) && uuid(v.branchId) && v.actorId === scope.actorId && v.branchId === scope.branchId &&
    uuid(v.operationId) && uuid(v.instrumentId) && v.operationId !== v.instrumentId && actions.includes(v.action as ChequeAction);
}
function validResult(v: unknown, action: ChequeAction): v is ChequeResult {
  return record(v) && (v.status === 'not_posted' ||
    (v.status === 'rejected' && errorCode(v.error)) ||
    (v.status === 'posted' && v.state === stateFor(action) && uuid(v.journalId)));
}
export function parseChequeResult(value: unknown, attempt: ChequeAttempt): ChequeResult | null {
  if (!record(value) || value.operation_id !== attempt.operationId || value.branch_id !== attempt.branchId ||
      value.instrument_id !== attempt.instrumentId || value.action !== attempt.action) return null;
  if (value.status === 'not_posted') return { status: 'not_posted' };
  if (value.status === 'rejected' && errorCode(value.error)) return { status: 'rejected', error: value.error };
  if (value.status === 'posted' && value.state === stateFor(attempt.action) && uuid(value.journal_id)) {
    return { status: 'posted', state: stateFor(attempt.action), journalId: value.journal_id };
  }
  return null;
}
export function createChequeAttemptCoordinator(
  scope: ChequeScope, storage: ChequeStorage, lock: ChequeLock, transport: ChequeTransport,
  currentScope: () => ChequeScope | null, createId: () => string,
) {
  if (!uuid(scope.actorId) || !uuid(scope.branchId)) throw new Error('INVALID_SCOPE');
  scope = { ...scope };
  const key = 'premier:incoming-cheque-attempt:v1:' + scope.actorId + ':' + scope.branchId;
  const assertScope = () => {
    const active = currentScope();
    if (!active || active.actorId !== scope.actorId || active.branchId !== scope.branchId) throw new Error('SCOPE_CHANGED');
  };
  const read = (): ChequePending | null => {
    const raw = storage.getItem(key);
    if (raw === null) return null;
    const value: unknown = JSON.parse(raw);
    if (!record(value) || !validAttempt(value.attempt, scope)) throw new Error('INVALID_SAVED_ATTEMPT');
    const { attempt, result } = value;
    if (result === undefined) return { attempt };
    if (!validResult(result, attempt.action)) throw new Error('INVALID_SAVED_ATTEMPT');
    return { attempt, result };
  };
  const write = (value: ChequePending) => {
    storage.setItem(key, JSON.stringify(value));
    const persisted = read();
    if (JSON.stringify(persisted) !== JSON.stringify(value)) throw new Error('ATTEMPT_NOT_PERSISTED');
  };
  async function settle(pending: ChequePending, mode: 'submit' | 'resolve', payload?: Readonly<Record<string, unknown>>) {
    assertScope();
    // A thrown transport error or mismatched response leaves the durable pending ID.
    const response = parseChequeResult(await transport(pending.attempt, mode, payload), pending.attempt);
    if (!response) throw new Error('UNVERIFIED_RESULT');
    // Persist the original scoped result even when the screen changed in flight.
    write({ attempt: pending.attempt, result: response });
    assertScope();
    return response;
  }
  return {
    pending: () => { assertScope(); return read(); },
    submit: (instrumentId: string, action: ChequeAction, payload: Readonly<Record<string, unknown>>) => lock(key, async () => {
      assertScope();
      if (read()) throw new Error('RESOLVE_OR_REVIEW_EXISTING_ATTEMPT');
      const attempt: ChequeAttempt = { ...scope, instrumentId, action, operationId: createId() };
      if (!validAttempt(attempt, scope)) throw new Error('INVALID_ATTEMPT');
      const pending = { attempt };
      write(pending); // no network mutation before durable, readable metadata
      return settle(pending, 'submit', structuredClone(payload));
    }),
    resolve: () => lock(key, async () => {
      assertScope();
      const pending = read();
      if (!pending) throw new Error('NO_PENDING_ATTEMPT');
      if (pending.result) return pending.result;
      return settle(pending, 'resolve'); // never resend the mutation
    }),
    acknowledge: (operationId: string, verifiedJournal?: string) => lock(key, async () => {
      assertScope();
      const pending = read();
      if (!pending?.result || operationId !== pending.attempt.operationId) throw new Error('UNRESOLVED_ATTEMPT');
      if (pending.result.status === 'posted' && pending.result.journalId !== verifiedJournal) {
        throw new Error('JOURNAL_REVIEW_REQUIRED');
      }
      storage.removeItem(key);
      if (read() !== null) throw new Error('ATTEMPT_NOT_REMOVED');
    }),
  };
}
