import { explicitShiftlessFactoryRuntime } from './directFactorySalePolicy';
import { pos as posApi, supabase, type SplitTenderInput } from '@/api';
import { enqueueOfflineSaleIdempotent, type OfflineSaleQueueItem } from '@/core/offline/offlineStorage';
import { SettingsRepository, InventoryRepository } from '@/core/repositories';
import { saveVerifiedSaleWarehouse } from '@/core/offline/warehouseBinding';
import type { RpcResult, OrderType } from '@/lib/types';
import type { ItemPayload } from '../utils/cart';
import { hasValidOfflineSaleItems } from '../utils/offlineSaleItemGuard';
import { cacheConfirmedSaleMovements } from './saleConfirmationCache';

export interface ProcessSalePayload {
  p_client_operation_key?: string;
  p_invoice_number: string;
  p_branch_id: string;
  p_shift_id: string | null;
  p_warehouse_id: string | null;
  p_customer_id: string | null;
  p_salesperson_id: string | null;
  p_subtotal: number;
  p_discount_amount: number;
  p_discount_type: 'percent' | 'amount';
  p_tax_amount: number;
  p_bonus_amount: number;
  p_total: number;
  p_paid_amount: number;
  p_payment_method: string;
  p_status: string;
  p_items: ItemPayload[];
  p_order_type: OrderType;
  p_table_id: string | null;
  p_order_id: string | null;
  p_guest_count: number | null;
}

export interface ProcessSplitSalePayload extends Omit<ProcessSalePayload, 'p_paid_amount' | 'p_payment_method'> {
  p_payments: SplitTenderInput[];
}

export interface ReceiptTender {
  payment_method: string;
  amount: number;
}

export type ManualPaymentMethod = 'instapay' | 'bank_transfer';

export interface ManualPaymentApproval {
  requestId: string;
  method: ManualPaymentMethod;
  amount: number;
  reference: string;
}

export type ManualPaymentApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed';

export type ProcessSaleResult = RpcResult & {
  offline?: boolean;
  pending_sync?: boolean;
  payments?: ReceiptTender[];
  invoice_number?: string;
  idempotent_replay?: boolean;
  client_operation_key?: string;
};

type OwnedOfflineSaleQueueItem = Omit<OfflineSaleQueueItem, 'status' | 'retry_count'> & {
  created_by_user_id: string;
};

let armedManualPayment: ManualPaymentApproval | null = null;
let armedManualPaymentAt = 0;
const pendingManualPaymentByOperationKey = new Map<string, ManualPaymentApproval>();
const MANUAL_APPROVAL_RETRY_TTL_MS = 24 * 60 * 60 * 1000;

function pendingManualApprovalStorageKey(operationKey: string): string {
  return `premier:pos:manual-payment-retry:v1:${encodeURIComponent(operationKey)}`;
}

function getPendingManualPaymentApproval(operationKey: string): ManualPaymentApproval | null {
  const memoryValue = pendingManualPaymentByOperationKey.get(operationKey);
  if (memoryValue) return memoryValue;
  if (typeof window === 'undefined') return null;
  const storageKey = pendingManualApprovalStorageKey(operationKey);
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { approval?: ManualPaymentApproval; expiresAt?: number };
    if (!saved.approval || !Number.isFinite(saved.expiresAt) || Number(saved.expiresAt) <= Date.now()) {
      window.localStorage.removeItem(storageKey);
      return null;
    }
    return saved.approval;
  } catch {
    return null;
  }
}

function setPendingManualPaymentApproval(operationKey: string, approval: ManualPaymentApproval): void {
  pendingManualPaymentByOperationKey.set(operationKey, approval);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(pendingManualApprovalStorageKey(operationKey), JSON.stringify({
      approval,
      expiresAt: Date.now() + MANUAL_APPROVAL_RETRY_TTL_MS,
    }));
  } catch {
    // The in-memory copy still makes same-page retries safe; POS sale attempt
    // storage separately fails closed if the operation key cannot persist.
  }
}

function clearPendingManualPaymentApproval(operationKey: string): void {
  pendingManualPaymentByOperationKey.delete(operationKey);
  if (typeof window !== 'undefined') {
    try { window.localStorage.removeItem(pendingManualApprovalStorageKey(operationKey)); } catch { /* best effort */ }
  }
}
const MANUAL_PAYMENT_ARM_TTL_MS = 60_000;

export function armManualPaymentApproval(approval: ManualPaymentApproval): void {
  armedManualPayment = { ...approval, amount: Number(approval.amount) };
  armedManualPaymentAt = Date.now();
}

export function clearArmedManualPaymentApproval(): void {
  armedManualPayment = null;
  armedManualPaymentAt = 0;
}

function consumeArmedManualPayment(): ManualPaymentApproval | null {
  if (!armedManualPayment || Date.now() - armedManualPaymentAt > MANUAL_PAYMENT_ARM_TTL_MS) {
    clearArmedManualPaymentApproval();
    return null;
  }
  const approval = armedManualPayment;
  clearArmedManualPaymentApproval();
  return approval;
}

function createOfflineToken(): string {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (randomUuid) return randomUuid;
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function createSaleOperationKey(): string {
  return `sale:${createOfflineToken()}`;
}

async function queueOfflineSale(p: ProcessSalePayload, allowNegative: boolean, startedOffline: boolean, expectedOwnerId: string): Promise<string> {
  // Revalidate at the durable write boundary: connectivity can change after
  // processSaleForOrder's initial offline check while settings load.
  if (!hasValidOfflineSaleItems(p.p_items)) throw new Error('OFFLINE_SALE_INVALID_ITEMS');
  if (!p.p_shift_id) throw new Error('SHIFT_REQUIRED_OFFLINE');
  if (!p.p_warehouse_id?.trim()) throw new Error('WAREHOUSE_REQUIRED_OFFLINE_CAPTURE');
  // Approvals require online server verification. Never persist these methods
  // as a plain offline sale, even when connectivity drops after preflight.
  if (p.p_payment_method === 'instapay' || p.p_payment_method === 'bank_transfer') {
    throw new Error('MANUAL_PAYMENT_REQUIRES_ONLINE_APPROVAL');
  }

  // If the connection dropped AFTER the initial preflight, its branch-wide
  // stock check cannot justify an offline sale in this pinned warehouse.
  // Check the exact warehouse before any durable outbox insertion.
  if (!allowNegative && !startedOffline) {
    const requested = new Map<string, number>();
    for (const item of p.p_items) {
      requested.set(item.product_id, (requested.get(item.product_id) || 0) + item.quantity);
    }
    for (const [productId, quantity] of requested) {
      let stock;
      try {
        stock = await InventoryRepository.getWarehouseAvailableStock(
          productId, p.p_branch_id, p.p_warehouse_id,
        );
      } catch {
        throw new Error('OFFLINE_WAREHOUSE_STOCK_UNVERIFIED');
      }
      if (stock.status !== 'known') {
        throw new Error('OFFLINE_WAREHOUSE_STOCK_UNVERIFIED: ' + stock.reason);
      }
      if (quantity > stock.quantity) throw new Error('INSUFFICIENT_STOCK');
    }
  }

  // getSession() reads the persisted local Supabase session and therefore works
  // while offline. Never accept a financially relevant outbox row without a
  // durable originating user identity: a later login on the same device must not
  // be able to sync this sale under a different cashier.
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const originatingUserId = sessionData.session?.user?.id || null;
  if (sessionError || !originatingUserId) throw new Error('AUTH_REQUIRED_OFFLINE');
  if (originatingUserId !== expectedOwnerId) throw new Error('OFFLINE_SALE_OWNER_CHANGED');

  const id = `offline_sale_${createOfflineToken()}`;
  const operationKey = p.p_client_operation_key?.trim() || id;
  const queuedSale: OwnedOfflineSaleQueueItem = {
    id,
    client_id: id,
    created_by_user_id: originatingUserId,
    invoice_number: p.p_invoice_number,
    created_at: new Date().toISOString(),
    payload: {
      ...p,
      p_client_operation_key: operationKey,
    } as unknown as Record<string, unknown>,
  };
  const persisted = await enqueueOfflineSaleIdempotent(queuedSale);
  // Same operation key already exists: never re-enqueue or re-project stock.
  if (!persisted.inserted) return persisted.id;

  // The outbox transaction is already durable at this point.
  // Stock projection is separately best-effort: stockProjection.ts subtracts
  // unrecorded outbox lines, including partially written multi-item sales.
  // Never report a failed capture or enqueue a second sale solely because
  // its derived IndexedDB movement failed.
  if (Array.isArray(p.p_items)) {
    for (const [index, item] of p.p_items.entries()) {
      if (!item.product_id) continue;
      try {
        await InventoryRepository.recordLocalMovement({
          id: `queued-sale:${id}:${index}`,
          productId: item.product_id,
          branchId: p.p_branch_id,
          warehouseId: p.p_warehouse_id,
          quantityDelta: -Number(item.quantity || 0),
          reason: 'sale',
          referenceId: id,
          createdAt: new Date().toISOString(),
        });
      } catch {
        // The pending sale remains the source of truth; report only a cache
        // projection warning and let stockProjection reconcile missing lines.
        try { console.warn('POS_OFFLINE_SALE_MOVEMENT_PROJECTION_FAILED'); }
        catch { /* Diagnostics must never invalidate an already queued sale. */ }
      }
    }
  }

  return id;
}

async function resolveSharedBranchShift(p: ProcessSalePayload): Promise<{ payload: ProcessSalePayload | null; error: string | null }> {
  if (p.p_shift_id) return { payload: p, error: null };

  try {
    const { data, error } = await posApi.getActiveShift({ p_branch_id: p.p_branch_id });
    if (error) return { payload: null, error: error.message || 'Could not verify active shift' };

    const result = data as unknown as { open?: boolean; shift?: { id?: string | null } | null } | null;
    const shiftId = result?.open ? result.shift?.id || null : null;
    if (!shiftId) return { payload: null, error: 'SHIFT_REQUIRED' };

    return { payload: { ...p, p_shift_id: shiftId }, error: null };
  } catch (err) {
    return { payload: null, error: err instanceof Error ? err.message : 'Could not verify active shift' };
  }
}

export async function requestManualPaymentApproval(input: {
  branchId: string;
  method: ManualPaymentMethod;
  amount: number;
  reference: string;
  senderName?: string | null;
  note?: string | null;
}): Promise<{ requestId: string | null; status: ManualPaymentApprovalStatus | null; error: string | null }> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { requestId: null, status: null, error: 'Manual transfer confirmation requires an online connection.' };
  }

  try {
    const { data, error } = await posApi.requestManualPaymentApproval({
      p_branch_id: input.branchId,
      p_method: input.method,
      p_amount: Number(input.amount),
      p_reference: input.reference.trim(),
      p_sender_name: input.senderName?.trim() || null,
      p_note: input.note?.trim() || null,
    });
    const result = data as { success?: boolean; request_id?: string; status?: string; error?: string; detail?: string } | null;
    if (error || !result?.success || !result.request_id) {
      return {
        requestId: null,
        status: null,
        error: error?.message || result?.detail || result?.error || 'Could not request payment confirmation.',
      };
    }
    return {
      requestId: result.request_id,
      status: (result.status || 'pending') as ManualPaymentApprovalStatus,
      error: null,
    };
  } catch (err) {
    return { requestId: null, status: null, error: err instanceof Error ? err.message : 'Could not request payment confirmation.' };
  }
}

export async function getManualPaymentApprovalStatus(requestId: string): Promise<{
  status: ManualPaymentApprovalStatus | null;
  error: string | null;
}> {
  try {
    const { data, error } = await posApi.manualPaymentApprovalStatus({ p_request_id: requestId });
    const result = data as { success?: boolean; status?: string; error?: string; detail?: string } | null;
    if (error || !result?.success) {
      return { status: null, error: error?.message || result?.detail || result?.error || 'Could not check payment confirmation.' };
    }
    return { status: (result.status || null) as ManualPaymentApprovalStatus | null, error: null };
  } catch (err) {
    return { status: null, error: err instanceof Error ? err.message : 'Could not check payment confirmation.' };
  }
}

export async function processSaleForOrder(p: ProcessSalePayload, mode: 'online' | 'offline' = 'online', requestedSplit?: readonly SplitTenderInput[], allowShiftlessDirectFactorySale = false): Promise<{ result: ProcessSaleResult | null; error: string | null; localStockBlock?: true }> {
  // Online sales must use the server's branch-specific setting. IndexedDB can
  // contain an older value even after the manager enabled negative stock.
  // Offline capture intentionally falls back to the last cached branch setting.
  const splitPayments = requestedSplit?.map(tender => ({ ...tender }));
  if (splitPayments && (splitPayments.length < 2 || splitPayments.some(tender =>
    !['cash', 'card', 'transfer'].includes(tender.payment_method) || !Number.isFinite(tender.amount) || tender.amount <= 0)
    || splitPayments.reduce((sum, tender) => sum + Math.round(tender.amount * 100), 0) !== Math.round(p.p_total * 100))) {
    return { result: { success: false, error: 'INVALID_SPLIT_ALLOCATION' }, error: 'INVALID_SPLIT_ALLOCATION' };
  }
  if (splitPayments && mode === 'offline') return { result: null, error: 'SPLIT_PAYMENT_REQUIRES_ONLINE' };
  const explicitlyOffline = typeof navigator !== 'undefined' && !navigator.onLine;
  if (mode === 'online' && explicitlyOffline) return { result: { success: false, error: 'CHECK_CONNECTION_BEFORE_SETTLEMENT' }, error: 'CHECK_CONNECTION_BEFORE_SETTLEMENT' };
  if (mode === 'offline' && !explicitlyOffline) return { result: null, error: 'CONNECTION_RESTORED_REOPEN_CHECKOUT' };
  // Capture the owner before reading any cache, not only at durable enqueue.
  const { data: initialSession, error: initialSessionError } = await supabase.auth.getSession();
  const expectedOwnerId = initialSession.session?.user?.id;
  if (initialSessionError || !expectedOwnerId) return { result: null, error: 'AUTH_REQUIRED' };
  let allowNegative = false;
  if (explicitlyOffline) {
    const branchSettings = await SettingsRepository.getBranchSettings(p.p_branch_id, expectedOwnerId);
    const globalSettings = await SettingsRepository.getGlobalSettings(expectedOwnerId);
    allowNegative = branchSettings?.allow_negative_stock ?? globalSettings?.allow_negative_stock ?? false;
  } else {
    const { data: serverAllowsNegative, error: policyError } = await supabase.rpc(
      'pos_branch_negative_stock_policy', { p_branch_id: p.p_branch_id },
    );
    if (policyError) {
      // Don't misreport an unknown policy as "negative stock disabled".
      // Failing closed also prevents a stale offline cache from loosening policy.
      return { result: null, error: `STOCK_POLICY_UNAVAILABLE: ${policyError.message}` };
    }
    allowNegative = serverAllowsNegative === true;
  }
  if (explicitlyOffline && (p.p_payment_method === 'instapay' || p.p_payment_method === 'bank_transfer')) {
    return { result: null, error: 'MANUAL_PAYMENT_REQUIRES_ONLINE_APPROVAL' };
  }
  if (explicitlyOffline && !hasValidOfflineSaleItems(p.p_items)) {
    return { result: null, error: 'OFFLINE_SALE_INVALID_ITEMS' };
  }
  if (explicitlyOffline && !p.p_warehouse_id?.trim()) {
    return { result: null, error: 'WAREHOUSE_REQUIRED_OFFLINE_CAPTURE' };
  }

  if (!allowNegative && Array.isArray(p.p_items) && p.p_items.length > 0) {
    const productQuantities: Record<string, number> = {};
    for (const item of p.p_items) {
      if (!item.product_id) continue;
      productQuantities[item.product_id] = (productQuantities[item.product_id] || 0) + (Number(item.quantity) || 0);
    }
    for (const [productId, requestedQty] of Object.entries(productQuantities)) {
      let available: number;
      if (explicitlyOffline) {
        // Branch totals are NEVER evidence of stock in the pinned warehouse.
        // If the exact warehouse snapshot is not known, refuse offline capture
        // rather than borrowing inventory from another warehouse.
        try {
          const stock = await InventoryRepository.getWarehouseAvailableStock(
            productId, p.p_branch_id, p.p_warehouse_id!,
          );
          if (stock.status !== 'known') {
            return { result: null, error: `OFFLINE_WAREHOUSE_STOCK_UNVERIFIED: ${stock.reason}` };
          }
          available = stock.quantity;
        } catch {
          return { result: null, error: 'OFFLINE_WAREHOUSE_STOCK_UNVERIFIED' };
        }
      } else {
        available = await InventoryRepository.getEffectiveAvailableStock(productId, p.p_branch_id);
      }
      if (requestedQty > available) {
        return {
          result: null,
          error: `INSUFFICIENT_STOCK: Required ${requestedQty}, but only ${available} is available. Negative stock is disabled.`,
          ...(!explicitlyOffline ? { localStockBlock: true as const } : {}),
        };
      }
    }
  }

  const nowOffline = typeof navigator !== 'undefined' && !navigator.onLine;
  if (mode === 'online' && nowOffline) return { result: { success: false, error: 'CHECK_CONNECTION_BEFORE_SETTLEMENT' }, error: 'CHECK_CONNECTION_BEFORE_SETTLEMENT' };
  if (mode === 'offline' && !nowOffline) return { result: null, error: 'CONNECTION_RESTORED_REOPEN_CHECKOUT' };

  if (splitPayments && (p.p_payment_method === 'instapay' || p.p_payment_method === 'bank_transfer')) {
    return { result: null, error: 'SPLIT_MANUAL_PAYMENT_UNSUPPORTED' };
  }

  // Split tender is intentionally online-only. It must never degrade into an
  // offline queue because that could produce partial financial truth.
  if (splitPayments && typeof navigator !== 'undefined' && !navigator.onLine) {
    return { result: null, error: 'Split payment requires an online connection.' };
  }

  // Explicit offline sales are accepted only into the authoritative IndexedDB
  // outbox. They are pending reconciliation, not a server-confirmed payment.
  if (!splitPayments && mode === 'offline') {
    if (p.p_payment_method === 'instapay' || p.p_payment_method === 'bank_transfer') {
      return { result: null, error: 'MANUAL_PAYMENT_REQUIRES_ONLINE_APPROVAL' };
    }
    try {
      const queuedId = await queueOfflineSale(p, allowNegative, explicitlyOffline, expectedOwnerId);
      return {
        result: {
          success: true,
          offline: true,
          pending_sync: true,
          sale_id: queuedId,
          order_id: p.p_order_id || undefined,
        },
        error: null,
      };
    } catch (err) {
      // If the durable local outbox cannot persist the sale, fail closed. A
      // volatile/in-memory success would be indistinguishable from data loss.
      return {
        result: null,
        error: err instanceof Error ? err.message : 'Could not save the offline sale safely.',
      };
    }
  }

  // Shared shifts are branch-level operational state, not cashier-only state.
  // Older callers may omit p_shift_id for non-cashier users, so resolve the
  // authoritative open branch shift before either normal or split settlement.
  let verifiedFactoryDirect = false;
  if (allowShiftlessDirectFactorySale && !p.p_shift_id && !p.p_order_id && !p.p_table_id && p.p_order_type === 'takeaway') {
    // Do not trust a cached client profile or caller flag: recheck authorized
    // branch metadata online before sending a null shift. Server checks again.
    try {
      const { data: runtime, error: runtimeError } = await supabase.rpc('get_branch_business_runtime', { p_branch_id: p.p_branch_id });
      verifiedFactoryDirect = !runtimeError && explicitShiftlessFactoryRuntime(runtime);
    } catch { verifiedFactoryDirect = false; }
    if (!verifiedFactoryDirect) return { result: null, error: 'SHIFT_REQUIRED' };
  }
  const resolvedShift = verifiedFactoryDirect ? { payload: p, error: null } : await resolveSharedBranchShift(p);
  if (!resolvedShift.payload) return { result: null, error: resolvedShift.error || 'SHIFT_REQUIRED' };
  const settlementPayloadBase = resolvedShift.payload;

  const isManualPayment = settlementPayloadBase.p_payment_method === 'instapay'
    || settlementPayloadBase.p_payment_method === 'bank_transfer';

  if (isManualPayment) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return { result: null, error: 'Manual transfer confirmation requires an online connection.' };
    }

    const operationKey = settlementPayloadBase.p_client_operation_key?.trim() || createSaleOperationKey();
    const approval = getPendingManualPaymentApproval(operationKey) || consumeArmedManualPayment();
    if (!approval) {
      return { result: null, error: 'PAYMENT_APPROVAL_REQUIRED' };
    }
    setPendingManualPaymentApproval(operationKey, approval);

    if (
      approval.method !== settlementPayloadBase.p_payment_method
      || Math.abs(Number(approval.amount) - Number(settlementPayloadBase.p_paid_amount || settlementPayloadBase.p_total)) > 0.01
    ) {
      clearPendingManualPaymentApproval(operationKey);
      return { result: null, error: 'PAYMENT_APPROVAL_SCOPE_MISMATCH' };
    }

    try {
      const { p_paid_amount: _paidAmount, ...manualPayload } = settlementPayloadBase;
      void _paidAmount;
      const { data, error } = await posApi.processSaleManualPaymentIdempotent({
        ...manualPayload,
        p_client_operation_key: operationKey,
        p_approval_request_id: approval.requestId,
        p_manual_reference: approval.reference,
        p_payment_method: approval.method,
      });
      const result = data as RpcResult | null;
      if (error || !result?.success) {
        if (!error) clearPendingManualPaymentApproval(operationKey);
        return { result, error: error?.message || result?.detail || result?.error || 'Manual payment sale failed' };
      }
      clearPendingManualPaymentApproval(operationKey);

      // The server transaction is already committed. IndexedDB is a
      // best-effort synced projection, never part of payment confirmation.
      await cacheConfirmedSaleMovements({
        items: p.p_items || [],
        branchId: p.p_branch_id,
        warehouseId: p.p_warehouse_id,
        saleId: (result as { sale_id?: string }).sale_id,
        invoiceNumber: (result as RpcResult).invoice_number || p.p_invoice_number,
        record: (movement) => InventoryRepository.recordLocalMovement(movement),
        onFailure: (count) => console.warn('POS_CONFIRMED_SALE_CACHE_WRITE_FAILED', { count }),
      });

      return {
        result: {
          ...result,
          payments: [{
            payment_method: approval.method,
            amount: Number(approval.amount),
          }],
        },
        error: null,
      };
    } catch (err) {
      return { result: null, error: err instanceof Error ? err.message : 'Network error while processing manual payment sale' };
    }
  }

  const settlementPayload = {
    ...settlementPayloadBase,
    p_client_operation_key: settlementPayloadBase.p_client_operation_key?.trim() || createSaleOperationKey(),
  };

  if (splitPayments) {
    const { p_paid_amount: _paidAmount, p_payment_method: _paymentMethod, ...splitBase } = settlementPayload;
    void _paidAmount;
    void _paymentMethod;
    const splitResult = await processSplitSaleForOrder({ ...splitBase, p_payments: splitPayments });
    return {
      ...splitResult,
      result: splitResult.result?.success
        ? { ...splitResult.result, payments: splitPayments }
        : splitResult.result,
    };
  }

  try {
    const { data, error } = await posApi.processSaleIdempotent(settlementPayload);
    if (!error && (data as { success?: boolean })?.success) {
      // The server transaction is already committed. IndexedDB is a
      // best-effort synced projection, never part of payment confirmation.
      await cacheConfirmedSaleMovements({
        items: p.p_items || [],
        branchId: p.p_branch_id,
        warehouseId: p.p_warehouse_id,
        saleId: (data as { sale_id?: string }).sale_id,
        invoiceNumber: (data as RpcResult).invoice_number || p.p_invoice_number,
        record: (movement) => InventoryRepository.recordLocalMovement(movement),
        onFailure: (count) => console.warn('POS_CONFIRMED_SALE_CACHE_WRITE_FAILED', { count }),
      });

      return {
        result: {
          ...(data as RpcResult),
          payments: [{
            payment_method: settlementPayloadBase.p_payment_method,
            amount: Number(settlementPayloadBase.p_paid_amount || 0),
          }],
        },
        error: null,
      };
    }

    // A server rejection (approval, stock, subscription, validation, etc.) is
    // authoritative and must never be converted into a successful offline sale.
    const result = data as RpcResult | null;
    return { result, error: error?.message || result?.detail || result?.error || 'Sale processing failed' };
  } catch (err) {
    // Do not enqueue after an ambiguous online failure: the server may have
    // committed before the response was lost, which would create a duplicate.
    return { result: null, error: err instanceof Error ? err.message : 'Network error while processing sale' };
  }
}

export async function processSplitSaleForOrder(p: ProcessSplitSalePayload): Promise<{ result: (RpcResult & { split?: boolean; payment_count?: number }) | null; error: string | null }> {
  // Do not queue split tender offline until the offline outbox has a dedicated
  // idempotent split contract. A partial local recreation would be financially unsafe.
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { result: null, error: 'Split payment requires an online connection.' };
  }

  try {
    const payload = {
      ...p,
      p_client_operation_key: p.p_client_operation_key?.trim() || createSaleOperationKey(),
    };
    const { data, error } = await posApi.processSaleSplitIdempotent(payload);
    const result = data as (RpcResult & { split?: boolean; payment_count?: number }) | null;
    if (!error && result?.success) return { result, error: null };

    // A server rejection from process_sale_split is authoritative too; never
    // degrade it into the normal offline queue or a second financial attempt.
    return { result, error: error?.message || result?.detail || result?.error || 'Split sale processing failed' };
  } catch (err) {
    // The server may have committed before the network response disappeared.
    return { result: null, error: err instanceof Error ? err.message : 'Network error while processing split sale' };
  }
}

export async function nextInvoiceNumber(): Promise<string> {
  const makeOffInvoice = () => {
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return `INV-OFF-${dateStr}-${createOfflineToken()}`;
  };

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return makeOffInvoice();
  }

  try {
    const { data, error } = await posApi.nextDocumentNumber({ p_type: 'sale' });
    const number = !error && data?.success ? (data as { number?: string }).number : null;
    if (number) return number;
    return makeOffInvoice();
  } catch {
    return makeOffInvoice();
  }
}

export async function fetchBranchWarehouseId(branchId: string, orderId?: string | null): Promise<string | null> {
  if (!branchId?.trim()) return null;
  try {
    if (orderId) {
      const { data: order, error: orderError } = await supabase
        .from('orders')
        .select('inventory_warehouse_id')
        .eq('id', orderId)
        .eq('branch_id', branchId)
        .maybeSingle();
      if (orderError) return null;
      const orderWarehouseId = String(
        (order as { inventory_warehouse_id?: string | null } | null)?.inventory_warehouse_id || '',
      ).trim();
      // A linked order must use its own inventory warehouse. Do not fall back
      // to a branch default when an order has not pinned/authorized one.
      if (!orderWarehouseId) return null;
      const { data: authorized, error: warehouseError } = await supabase
        .from('warehouses')
        .select('id')
        .eq('id', orderWarehouseId)
        .eq('branch_id', branchId)
        .eq('is_active', true)
        .maybeSingle();
      if (warehouseError || !authorized) return null;
      await saveVerifiedSaleWarehouse(branchId, orderWarehouseId, orderId).catch(() => {
        // A local cache failure must not alter the selected ONLINE warehouse.
        // It will simply prevent a later unverified offline capture.
      });
      return orderWarehouseId;
    }

    const { data, error } = await supabase
      .from('warehouses')
      .select('id,is_default,created_at')
      .eq('branch_id', branchId)
      .eq('is_active', true)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: true })
      .order('id', { ascending: true });
    if (error) return null;
    const rows = (data as { id: string }[] | null) || [];
    const warehouseId = rows[0]?.id || null;
    if (warehouseId) {
      await saveVerifiedSaleWarehouse(branchId, warehouseId, null).catch(() => {
        // Do not guess a default when the offline cache is unavailable.
      });
    }
    return warehouseId;
  } catch {
    return null;
  }
}
