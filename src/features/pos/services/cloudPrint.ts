import { supabase, shifts as shiftsApi, pos as apiPos } from '@/api';
import type { KitchenSendItem } from '../types';
import {
  buildKitchenFixedTemplate,
  buildStationTicketText,
  groupKitchenItemsByStation,
  type FixedThermalTemplate,
  type LocalKitchenPrintContext,
} from './localPrintAgent';

const STORAGE_AGENT_ENABLED_KEY = 'johns_pos_cloud_print_agent_enabled';
const STORAGE_AGENT_BRANCH_KEY = 'johns_pos_cloud_print_agent_branch_id';
const STORAGE_AGENT_ID_KEY = 'johns_pos_cloud_print_agent_id';

export interface CloudPrintPayload { event?: string; void_id?: string; text?: string; html?: string; template?: FixedThermalTemplate; paperWidthMm?: number; copies?: number; }
export interface CloudPrintJob {
  id: string; branch_id: string; kind: 'kitchen' | 'receipt' | 'test' | 'report'; station_code: string;
  payload: CloudPrintPayload; sale_id?: string | null; expected_print_number?: number | null;
  attempts: number; created_at: string;
}

export type CloudVoidReviewState = 'deferred_branch_busy' | 'deferred_missing_or_busy' | 'deferred_native_busy' | 'deferred_cloud_busy';
export interface CloudPrintQueueRow extends CloudPrintJob {
  void_review_state?: CloudVoidReviewState;
  idempotency_key?: string | null;
  status: 'pending' | 'claimed' | 'printing' | 'submitted' | 'failed' | string;
  last_error?: string | null;
  claimed_at?: string | null;
  submitted_at?: string | null;
  printed_at?: string | null;
  updated_at?: string | null;
}
type RpcResult = { success?: boolean; error?: string; detail?: string; job_id?: string; status?: string; jobs?: CloudPrintJob[] };
const safeText = (value: unknown) => String(value ?? '').trim();
const KITCHEN_ENQUEUE_MAX_ATTEMPTS = 3;
const KITCHEN_ENQUEUE_RETRY_MS = 250;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function randomId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const hex = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx';
  return hex.replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    const nibble = char === 'x' ? value : ((value & 0x3) | 0x8);
    return nibble.toString(16);
  });
}

export function isCloudPrintAgentEnabled(): boolean {
  return typeof window !== 'undefined' && window.localStorage.getItem(STORAGE_AGENT_ENABLED_KEY) === 'true';
}
export function getCloudPrintAgentBranchId(): string {
  return typeof window === 'undefined' ? '' : safeText(window.localStorage.getItem(STORAGE_AGENT_BRANCH_KEY));
}
export function saveCloudPrintAgentConfig(config: { enabled: boolean; branchId: string }): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_AGENT_ENABLED_KEY, config.enabled ? 'true' : 'false');
  const branchId = safeText(config.branchId);
  if (branchId) window.localStorage.setItem(STORAGE_AGENT_BRANCH_KEY, branchId);
  else window.localStorage.removeItem(STORAGE_AGENT_BRANCH_KEY);
  window.dispatchEvent(new CustomEvent('johns:cloud-print-agent-config'));
}
export function getCloudPrintAgentId(): string {
  if (typeof window === 'undefined') return randomId();
  const current = safeText(window.localStorage.getItem(STORAGE_AGENT_ID_KEY));
  if (current) return current;
  const id = randomId();
  window.localStorage.setItem(STORAGE_AGENT_ID_KEY, id);
  return id;
}

export async function enqueueCloudKitchenPrintJobs(params: { branchId: string; items: KitchenSendItem[]; context: LocalKitchenPrintContext; paperWidthMm?: number }) {
  const branchId = safeText(params.branchId);
  if (!branchId || params.items.length === 0 || (typeof navigator !== 'undefined' && !navigator.onLine)) return { accepted: false, queuedStations: [], failedStations: [], unconfirmedStations: [] };
  const entries = Object.entries(groupKitchenItemsByStation(params.items));
  if (!entries.length) return { accepted: false, queuedStations: [], failedStations: [], unconfirmedStations: [] };
  const results = await Promise.all(entries.map(async ([station, stationItems]) => {
    const deltaIdentities = stationItems
      .map((item) => {
        const sendIdentity = safeText(item.send_id || item.order_item_id);
        const currentQuantity = Number(item.current_quantity);
        if (!sendIdentity || !Number.isFinite(currentQuantity)) return '';
        return `${sendIdentity}:${currentQuantity}`;
      })
      .filter(Boolean)
      .sort();
    const fallbackIdentities = stationItems
      .map((item) => `${safeText(item.order_item_id || item.product_id)}:${Number(item.quantity || 0)}`)
      .sort();
    const keySeed = deltaIdentities.length === stationItems.length
      ? deltaIdentities.join(',')
      : `${safeText(params.context.orderNumber)}:${fallbackIdentities.join(',')}`;
    const idempotencyKey = `kitchen:${station}:${keySeed}`;
    const paperWidthMm = Number(params.context.kitchenDesign?.width || params.paperWidthMm || 80);
    const payload = {
      text: buildStationTicketText(station, stationItems, params.context),
      template: buildKitchenFixedTemplate(station, stationItems, params.context, paperWidthMm),
      paperWidthMm,
      copies: 1,
    };

    let lastError = '';
    let unconfirmed = false;
    for (let attempt = 1; attempt <= KITCHEN_ENQUEUE_MAX_ATTEMPTS; attempt += 1) {
      const { data, error } = await supabase.rpc('enqueue_cloud_kitchen_print', {
        p_branch_id: branchId,
        p_station_code: station,
        p_payload: payload,
        p_idempotency_key: idempotencyKey,
      });
      const result = (data ?? {}) as RpcResult;
      if (!error && Boolean(result.success)) return { station, ok: true, attempts: attempt, error: '' };

      // A transport/gateway error or malformed response may follow a
      // committed enqueue. Retrying this key is safe; local print is not.
      if (error || result.success !== false) unconfirmed = true;
      lastError = error?.message || result.error || result.detail || 'CLOUD_PRINT_ENQUEUE_FAILED';
      if (attempt < KITCHEN_ENQUEUE_MAX_ATTEMPTS) await sleep(KITCHEN_ENQUEUE_RETRY_MS * attempt);
    }

    console.error('[cloud-print] kitchen station enqueue failed after retries', {
      station,
      branchId,
      idempotencyKey,
      error: lastError,
    });
    return { station, ok: false, attempts: KITCHEN_ENQUEUE_MAX_ATTEMPTS, error: lastError, unconfirmed };
  }));
  const queuedStations = results.filter((x) => x.ok).map((x) => x.station);
  const failedStations = results.filter((x) => !x.ok).map((x) => x.station);
  return { accepted: queuedStations.length === entries.length, queuedStations, failedStations, unconfirmedStations: results.filter(x => !x.ok && x.unconfirmed).map(x => x.station) };
}

export async function enqueueCloudOpenOrderPrint(params: { orderId: string; payload: CloudPrintPayload; idempotencyKey: string }) {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return { accepted: false, error: 'OFFLINE' };
  const { data, error } = await apiPos.enqueueOpenOrderPrint({
    p_order_id: params.orderId,
    p_payload: params.payload as Record<string, unknown>,
    p_idempotency_key: params.idempotencyKey,
  });
  if (error) return { accepted: false, error: error.message };
  const result = (data ?? {}) as RpcResult;
  return result.success
    ? { accepted: true, jobId: result.job_id, stationCode: 'cashier' }
    : { accepted: false, error: result.error || result.detail || 'CLOUD_PRINT_ENQUEUE_FAILED' };
}

export async function enqueueCloudReceiptPrint(params: { saleId: string; approvalRequestId: string | null; payload: CloudPrintPayload; idempotencyKey?: string }) {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return { accepted: false, error: 'OFFLINE' };
  const { data, error } = await supabase.rpc('enqueue_cloud_receipt_print', {
    p_sale_id: params.saleId,
    p_approval_request_id: params.approvalRequestId,
    p_payload: params.payload,
    p_idempotency_key: params.idempotencyKey || `receipt:${params.saleId}:${Date.now()}`,
  });
  if (error) return { accepted: false, error: error.message };
  const result = (data ?? {}) as RpcResult;
  return result.success ? { accepted: true, jobId: result.job_id } : { accepted: false, error: result.error || result.detail || 'CLOUD_PRINT_ENQUEUE_FAILED' };
}

export async function enqueueCloudReportPrint(params: { branchId: string; payload: CloudPrintPayload; idempotencyKey: string }) {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return { accepted: false, error: 'OFFLINE' };
  const { data, error } = await shiftsApi.enqueueReportPrint({
    p_branch_id: params.branchId,
    p_payload: params.payload as Record<string, unknown>,
    p_idempotency_key: params.idempotencyKey,
  });
  if (error) return { accepted: false, error: error.message };
  const result = (data ?? {}) as RpcResult;
  return result.success
    ? { accepted: true, jobId: result.job_id, stationCode: 'cashier' }
    : { accepted: false, error: result.error || result.detail || 'CLOUD_PRINT_ENQUEUE_FAILED' };
}

export async function listCloudPrintQueue(branchId: string, limit = 100): Promise<CloudPrintQueueRow[]> {
  const scopedBranchId = safeText(branchId);
  if (!scopedBranchId) return [];
  const { data, error } = await supabase
    .from('cloud_print_jobs')
    .select('id,branch_id,kind,station_code,payload,idempotency_key,sale_id,expected_print_number,attempts,status,last_error,claimed_at,submitted_at,printed_at,created_at,updated_at')
    .eq('branch_id', scopedBranchId)
    .order('created_at', { ascending: false })
    .limit(Math.max(1, Math.min(250, Number(limit) || 100)));
  if (error) throw error;
  const rows = (Array.isArray(data) ? data : []) as CloudPrintQueueRow[];
  const scopedRows = ensureCloudPrintQueueBranchScope(rows, scopedBranchId);
  const pendingIds = scopedRows.filter(row => ['pending','failed'].includes(row.status)).map(row => row.id);
  if (!pendingIds.length) return scopedRows;
  const { data: review, error: reviewError } = await supabase.rpc('get_cloud_print_void_review', {p_branch_id:scopedBranchId,p_job_ids:pendingIds});
  if (reviewError) throw new Error('PRINT_REVIEW_READ_FAILED');
  return applyCloudVoidReviewFlags(scopedRows, scopedBranchId, review);
}

/** Reject unknown or duplicate flags instead of projecting them onto a different branch/job. */
export function applyCloudVoidReviewFlags(rows: CloudPrintQueueRow[], branchId: string, flags: unknown): CloudPrintQueueRow[] {
  ensureCloudPrintQueueBranchScope(rows, branchId);
  if (!Array.isArray(flags)) throw Error('PRINT_REVIEW_RESPONSE_INVALID');
  const allowed = new Set(rows.filter(row => ['pending','failed'].includes(row.status)).map(row => row.id));
  const known = new Set<CloudVoidReviewState>(['deferred_branch_busy','deferred_missing_or_busy','deferred_native_busy','deferred_cloud_busy']);
  const byId = new Map<string,CloudVoidReviewState>();
  for (const flag of flags) {
    if (!flag || typeof flag.job_id !== 'string' || !allowed.has(flag.job_id) || byId.has(flag.job_id) || !known.has(flag.review_state)) throw Error('PRINT_REVIEW_RESPONSE_INVALID');
    byId.set(flag.job_id,flag.review_state);
  }
  return rows.map(row => ({...row,void_review_state:byId.get(row.id)}));
}

/** Fail closed if a query ever returns jobs outside the requested branch. */
export function ensureCloudPrintQueueBranchScope(rows: CloudPrintQueueRow[], branchId: string): CloudPrintQueueRow[] {
  if (!branchId || rows.some(row => !row || row.branch_id !== branchId)) {
    throw new Error('CLOUD_PRINT_BRANCH_SCOPE_MISMATCH');
  }
  return rows;
}

export async function claimCloudPrintJobs(branchId: string, agentId: string, limit = 12): Promise<CloudPrintJob[]> {
  const { data, error } = await supabase.rpc('claim_cloud_print_jobs', { p_branch_id: branchId, p_agent_id: agentId, p_limit: limit });
  if (error) throw error;
  const result = (data ?? {}) as RpcResult;
  if (!result.success) throw new Error(result.error || result.detail || 'CLOUD_PRINT_CLAIM_FAILED');
  const jobs = Array.isArray(result.jobs) ? result.jobs : [];
  if (jobs.some((job) => !job || job.branch_id !== branchId)) {
    throw new Error('CLOUD_PRINT_BRANCH_SCOPE_MISMATCH');
  }
  return jobs;
}
export async function startCloudPrintJob(jobId: string, agentId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('start_cloud_print_job', { p_job_id: jobId, p_agent_id: agentId });
  return !error && Boolean((data as RpcResult | null)?.success);
}
export async function completeCloudPrintJob(jobId: string, agentId: string, success: boolean, errorMessage?: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('complete_cloud_print_job', {
    p_job_id: jobId, p_agent_id: agentId, p_success: success, p_error: errorMessage || null,
  });
  return !error && Boolean((data as RpcResult | null)?.success);
}
