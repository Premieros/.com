import { createBrowserChequeAttempts, type ChequeSession, type ChequeBrowserPorts } from './incomingChequeBrowser';
import type { ChequeAttempt, ChequeScope } from './incomingChequeAttempt';
import type { IncomingChequeLoader } from './incomingChequeRead';
import type { ChequeCustomerLoader } from './incomingChequeCustomerChoices';
import type { CollectibleInvoiceLoader } from './collectibleInvoiceChoices';
import type { LifecycleChoiceLoader } from './incomingChequeLifecycle';
import type { ChequeSetupLoaders } from './incomingChequeSetup';
import type { SaleChequePositionLoader } from '@/features/trade/services/incomingChequeSalePositions';

// Explicit candidate transport: no default route, environment lookup, public
// grant or service credential. The caller supplies the configured project
// origin, publishable key and an authenticated, current branch scope.
type Ports = Pick<ChequeBrowserPorts, 'currentScope' | 'authenticatedSession'> & {
  projectUrl: string;
  publishableKey: string;
  fetch?: typeof fetch;
};
type RpcName =
  | 'finance_incoming_cheque_pilot_state'
  | 'finance_incoming_cheque_list'
  | 'finance_incoming_cheque_customers'
  | 'finance_incoming_cheque_collectible_invoices'
  | 'finance_incoming_cheque_lifecycle_choices'
  | 'finance_incoming_cheque_sale_positions'
  | 'finance_incoming_cheque_attempt'
  | 'finance_incoming_cheque_journal_evidence'
  | 'finance_incoming_cheque_setup'
  | 'finance_incoming_cheque_configure';

const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const same = (a: ChequeScope | null, b: ChequeScope) => a?.actorId === b.actorId && a.branchId === b.branchId;
// Local claims check prevents a mislabeled session/key from crossing scope.
// This does NOT authenticate a JWT; PostgREST verifies signature and claims.
function claims(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts.every(Boolean)) return null;
    const payload = JSON.parse(atob(parts[1].replace(/-/g,'+').replace(/_/g,'/')));
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
  } catch { return null; }
}

export function createScopedChequeRpc(scope: ChequeScope, ports: Ports, timeoutMs = 15000) {
  const fixed = Object.freeze({ ...scope });
  const origin = new URL(ports.projectUrl);
  if (!uuid(fixed.actorId) || !uuid(fixed.branchId) || origin.protocol !== 'https:' ||
      origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ||
      !(ports.publishableKey.startsWith('sb_publishable_') || claims(ports.publishableKey)?.role === 'anon') || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30000) {
    throw new Error('INVALID_CHEQUE_API_CONFIG');
  }
  const key = ports.publishableKey;
  const request = ports.fetch ?? globalThis.fetch.bind(globalThis);
  const assertScope = (branch = fixed.branchId) => {
    if (branch !== fixed.branchId || !same(ports.currentScope(), fixed)) throw new Error('SCOPE_CHANGED');
  };
  const assertSession = (session: Readonly<ChequeSession> | null): Readonly<ChequeSession> => {
    assertScope();
    if (!session || !same(session, fixed)) throw new Error('SESSION_CHANGED');
    const jwt = claims(session.accessToken);
    if (jwt?.sub !== fixed.actorId || jwt.role !== 'authenticated') throw new Error('SESSION_CHANGED');
    return Object.freeze({ actorId: session.actorId, branchId: session.branchId, accessToken: session.accessToken });
  };
  const validateAttempt = (session: Readonly<ChequeSession>, attempt: ChequeAttempt) => {
    assertSession(session);
    if (!same(attempt, fixed) || !uuid(attempt.operationId) || !uuid(attempt.instrumentId) ||
        attempt.operationId === attempt.instrumentId ||
        !['receive','clear','return_pending','return_cleared'].includes(attempt.action)) throw new Error('INVALID_CHEQUE_ATTEMPT');
  };

  // The caller cannot select arbitrary endpoints. Redirects are refused to
  // avoid sending a bearer to a different origin. No automatic retry, no
  // cookies, no cache, no use of whichever auth session changes mid-flight.
  const rpc = async (session: Readonly<ChequeSession>, name: RpcName, args: Record<string, unknown>, signal: AbortSignal) => {
    const bound = assertSession(session);
    if (signal.aborted) throw new Error('CHEQUE_REQUEST_TIMEOUT');
    const response = await request(new URL('/rest/v1/rpc/' + name, origin).href, {
      method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', signal,
      headers: { apikey: key, Authorization: 'Bearer ' + bound.accessToken,
        'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(args),
    });
    // Do not surface or log response bodies, bearer tokens, or financial inputs.
    if (!response.ok || response.redirected) throw new Error('CHEQUE_RPC_UNCONFIRMED');
    const result: unknown = await response.json();
    if (signal.aborted) throw new Error('CHEQUE_REQUEST_TIMEOUT');
    assertScope();
    return result;
  };
  // Read requests have the same bounded session lookup deadline as mutations.
  const read = async (branch: string, name: RpcName, args: Record<string, unknown>) => {
    assertScope(branch);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const work = (async () => {
        const session = await ports.authenticatedSession(controller.signal);
        if (controller.signal.aborted) throw new Error('CHEQUE_REQUEST_TIMEOUT');
        return rpc(assertSession(session), name, { ...args, p_branch: branch }, controller.signal);
      })();
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(new Error('CHEQUE_REQUEST_TIMEOUT')); controller.abort(); }, timeoutMs);
      });
      return await Promise.race([work, deadline]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
    }
  };

  const browserPorts: ChequeBrowserPorts = {
    currentScope: ports.currentScope,
    authenticatedSession: ports.authenticatedSession,
    attempt: (session, attempt, mode, payload, signal) => {
      validateAttempt(session, attempt);
      if (mode !== 'submit' && mode !== 'resolve') throw new Error('INVALID_CHEQUE_ATTEMPT');
      if ((mode === 'submit' && !payload) || (mode === 'resolve' && payload !== undefined)) throw new Error('INVALID_CHEQUE_ATTEMPT');
      return rpc(session, 'finance_incoming_cheque_attempt', {
        p_operation: attempt.operationId, p_actor: fixed.actorId, p_branch: fixed.branchId,
        p_instrument: attempt.instrumentId, p_action: attempt.action, p_mode: mode, p_payload: payload ?? null,
      }, signal);
    },
    journal: (session, attempt, journalId, signal) => {
      validateAttempt(session, attempt);
      if (!uuid(journalId)) throw new Error('INVALID_CHEQUE_JOURNAL');
      return rpc(session, 'finance_incoming_cheque_journal_evidence', {
        p_operation: attempt.operationId, p_actor: fixed.actorId, p_branch: fixed.branchId,
        p_instrument: attempt.instrumentId, p_action: attempt.action, p_journal: journalId,
      }, signal);
    },
  };
  const load: IncomingChequeLoader = (b, cursor) => read(b, 'finance_incoming_cheque_list', {
    p_after_due: cursor?.due_on ?? null, p_after_id: cursor?.id ?? null,
  });
  const customers: ChequeCustomerLoader = (b, cursor) => read(b, 'finance_incoming_cheque_customers', { p_after_id: cursor });
  const invoices: CollectibleInvoiceLoader = (b, party, cursor) => read(b, 'finance_incoming_cheque_collectible_invoices', {
    p_party: party, p_after_created_at: cursor?.created_at ?? null, p_after_id: cursor?.id ?? null,
  });
  const lifecycle: LifecycleChoiceLoader = (b, instrument, action, cursor) => read(b, 'finance_incoming_cheque_lifecycle_choices', {
    p_instrument: instrument, p_action: action, p_after_id: cursor,
  });
  const salePositions: SaleChequePositionLoader = async (b, ids) => {
    if (!ids.length || ids.length > 20 || new Set(ids).size !== ids.length || !ids.every(uuid)) throw new Error('INVALID_SALE_POSITIONS');
    return read(b, 'finance_incoming_cheque_sale_positions', { p_sales: [...ids] });
  };
  const recovery = (requested: ChequeScope) => {
    if (!same(requested, fixed)) throw new Error('SCOPE_CHANGED');
    assertScope();
    return createBrowserChequeAttempts(fixed, browserPorts, timeoutMs, origin.origin);
  };

  const setup:ChequeSetupLoaders={
    load:(b,cursor)=>{
      if(cursor!==null&&!uuid(cursor))throw new Error('INVALID_CHEQUE_SETUP_CURSOR');
      return read(b,'finance_incoming_cheque_setup',{p_after_id:cursor});
    },
    configure:(b,holding)=>{
      if(!uuid(holding))throw new Error('INVALID_CHEQUE_HOLDING');
      // Same bounded one-request transport, no retry. UI must read back the
      // current configuration before treating this as a verified save.
      return read(b,'finance_incoming_cheque_configure',{p_holding:holding});
    },
  };
  const pilotState=(branch:string)=>read(branch,'finance_incoming_cheque_pilot_state',{});
  return { load, receipt: { customers, invoices }, lifecycle, salePositions, recovery, setup, pilotState };
}
