// Advice only. This never sends a sale or purchase, and contains no prices/supplier.
export interface RawShortageAdvice {
  ownerId: string;
  branchId: string;
  warehouseId: string;
  source: 'before_send' | 'checkout_refusal';
  observedAt: string;
  lines: { rawMaterialId: string; unitId: string; quantity: number }[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROVENANCE = 'premier_explicit_raw_cart_v1';
const CHANNEL_PREFIX = 'premier:raw-shortage-purchase:v1:';
const TRANSFER_TIMEOUT_MS = 30_000;
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function uuid(value: unknown): value is string { return typeof value === 'string' && UUID.test(value); }
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function positive(value: unknown): value is number { return finite(value) && value > 0 && value < 100_000_000; }
function dateString(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export function parseRawShortageAdvice(result: unknown, expected: {
  ownerId: string; branchId: string; warehouseId: string;
  source: RawShortageAdvice['source']; operationKey?: string;
}): RawShortageAdvice | null {
  const r = record(result);
  if (!r || !uuid(expected.ownerId) || !uuid(expected.branchId) || !uuid(expected.warehouseId)) return null;
  if (expected.source === 'checkout_refusal') {
    if (!expected.operationKey || r.success !== false || r.error !== 'INSUFFICIENT_RAW_MATERIAL_STOCK'
      || r.checkout_refused !== true || r.client_operation_key !== expected.operationKey || r.idempotent_replay !== false) return null;
  } else if (r.success !== true || r.preview_only !== true || 'checkout_refused' in r) return null;
  const plan = record(r.raw_shortage);
  if (!plan || plan.complete !== true || plan.provenance !== PROVENANCE
    || plan.branch_id !== expected.branchId || plan.warehouse_id !== expected.warehouseId
    || !dateString(plan.observed_at) || !Array.isArray(plan.shortages)
    || plan.shortages.length < 1 || plan.shortages.length > 500) return null;
  const lines: RawShortageAdvice['lines'] = [];
  const seen = new Set<string>();
  for (const raw of plan.shortages) {
    const item = record(raw);
    if (!item || !uuid(item.raw_material_id) || !uuid(item.unit_id) || seen.has(item.raw_material_id)
      || !positive(item.required) || !finite(item.available) || !positive(item.shortage)
      || item.required <= item.available || Math.abs(item.required - item.available - item.shortage) > 0.00001) return null;
    seen.add(item.raw_material_id);
    lines.push({ rawMaterialId: item.raw_material_id, unitId: item.unit_id, quantity: item.shortage });
  }
  return { ownerId: expected.ownerId, branchId: expected.branchId, warehouseId: expected.warehouseId,
    source: expected.source, observedAt: plan.observed_at, lines };
}

// Receiver checks advisory transport separately from current authoritative purchase metadata.
export function validateTransferredRawShortage(value: unknown, ownerId: string, branchId: string): RawShortageAdvice | null {
  const d = record(value);
  if (!d || !uuid(ownerId) || !uuid(branchId) || d.ownerId !== ownerId || d.branchId !== branchId
    || !uuid(d.warehouseId) || !dateString(d.observedAt) || (d.source !== 'before_send' && d.source !== 'checkout_refusal')
    || !Array.isArray(d.lines) || d.lines.length < 1 || d.lines.length > 500) return null;
  const seen = new Set<string>();
  const lines: RawShortageAdvice['lines'] = [];
  for (const line of d.lines) {
    const l = record(line);
    if (!l || !uuid(l.rawMaterialId) || !uuid(l.unitId) || !positive(l.quantity) || seen.has(l.rawMaterialId)) return null;
    seen.add(l.rawMaterialId);
    lines.push({ rawMaterialId: l.rawMaterialId, unitId: l.unitId, quantity: l.quantity });
  }
  return { ownerId, branchId, warehouseId: d.warehouseId, source: d.source, observedAt: d.observedAt, lines };
}

// The original POS stays mounted. Only an opaque one-use nonce appears in the URL.
// Same-origin BroadcastChannel is ephemeral, and noopener prevents a page-control link.
// The purchase page must independently revalidate owner/branch/warehouse/units/permissions.
export function openRawShortagePurchaseWindow(advice: RawShortageAdvice, isCurrent: () => boolean): Promise<boolean> {
  if (typeof BroadcastChannel === 'undefined' || !globalThis.crypto?.randomUUID || !isCurrent()) return Promise.resolve(false);
  return new Promise((resolve) => {
    const nonce = globalThis.crypto.randomUUID();
    let channel: BroadcastChannel;
    try { channel = new BroadcastChannel(CHANNEL_PREFIX + nonce); } catch { resolve(false); return; }
    let settled = false;
    let recipientId: string | null = null;
    const expiresAt = Date.now() + TRANSFER_TIMEOUT_MS;
    const finish = (ok: boolean) => { if (settled) return; settled = true; clearTimeout(timer); channel.close(); resolve(ok); };
    const timer = setTimeout(() => finish(false), TRANSFER_TIMEOUT_MS);
    channel.onmessage = (event) => {
      const data = record(event.data);
      if (!data || settled) return;
      if (data.kind === 'ready') {
        // A duplicated same-nonce tab must never receive another purchase draft.
        // Bind only the first valid recipient; other peers cannot accept/reject it.
        if (recipientId || !uuid(data.recipientId)) return;
        if (!isCurrent()) { finish(false); return; }
        if (data.ownerId !== advice.ownerId || data.branchId !== advice.branchId) {
          channel.postMessage({ kind: 'reject', recipientId: data.recipientId });
          return;
        }
        recipientId = data.recipientId;
        channel.postMessage({ kind: 'draft', recipientId, advice, expiresAt });
      } else if (recipientId && data.recipientId === recipientId) {
        if (data.kind === 'accepted') finish(true);
        else if (data.kind === 'reject') finish(false);
      }
    };
    try {
      const url = new URL(window.location.href);
      url.hash = '/purchases?rawShortage=' + encodeURIComponent(nonce);
      window.open(url.toString(), '_blank', 'noopener');
      // noopener often returns null even on success; only receiver acknowledgment confirms opening.
    } catch { finish(false); }
  });
}

export interface RawShortageReceiver { accept: () => void; reject: () => void; close: () => void }
export function receiveRawShortagePurchaseWindow(
  nonce: string, ownerId: string, branchId: string,
  onDraft: (advice: RawShortageAdvice) => void, onFailure: () => void,
): RawShortageReceiver | null {
  if (!uuid(nonce) || !uuid(ownerId) || !uuid(branchId) || typeof BroadcastChannel === 'undefined'
    || !globalThis.crypto?.randomUUID) return null;
  const recipientId = globalThis.crypto.randomUUID();
  let channel: BroadcastChannel;
  try { channel = new BroadcastChannel(CHANNEL_PREFIX + nonce); } catch { return null; }
  let done = false;
  let received = false;
  const close = () => { if (!done) { done = true; clearTimeout(timer); channel.close(); } };
  const accept = () => { if (!done && received) { channel.postMessage({ kind: 'accepted', recipientId }); close(); } };
  const reject = () => { if (!done) { channel.postMessage({ kind: 'reject', recipientId }); close(); } };
  const timer = setTimeout(() => { reject(); onFailure(); }, TRANSFER_TIMEOUT_MS);
  channel.onmessage = (event) => {
    const data = record(event.data);
    if (done || !data || data.recipientId !== recipientId) return;
    if (data.kind === 'reject') { close(); onFailure(); return; }
    if (data.kind !== 'draft' || received) return;
    const advice = validateTransferredRawShortage(data.advice, ownerId, branchId);
    if (!advice || !finite(data.expiresAt) || data.expiresAt < Date.now() || data.expiresAt > Date.now() + TRANSFER_TIMEOUT_MS) {
      reject(); onFailure(); return;
    }
    received = true;
    onDraft(advice);
  };
  channel.postMessage({ kind: 'ready', ownerId, branchId, recipientId });
  return { accept, reject, close };
}
