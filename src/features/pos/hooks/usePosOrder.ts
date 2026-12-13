import { useMemo, useState, useCallback, useEffect, useRef } from 'react';
import { supabase } from '@/api';
import * as api from '@/api';
import { userFacingErrorMessage } from '@/lib/userFacingError';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { cartToItems, type ItemPayload } from '../utils/cart';
import { nextInvoiceNumber, processSaleForOrder, fetchBranchWarehouseId, createSaleOperationKey, type ProcessSalePayload } from '../services/payment';
import { getPinnedSaleWarehouse } from '@/core/offline/warehouseBinding';
import { refreshVerifiedWarehouseStock } from '@/core/repositories/warehouseSnapshotRefresh';
import type { OrderSettlementPreview } from '../services/settlementPreview';
import { useScopedSettlementPreview } from './useScopedSettlementPreview';
import { APPROVED_FIXED_THERMAL_WIDTH_MM, buildReceiptFixedTemplate, buildReceiptHtml, buildReceiptThermalText, enqueueAutomaticReceiptPrint, openPrintWindow, printDesktopCashierReceipt, type ReceiptData } from '../utils/printing';
import { enqueueCloudOpenOrderPrint } from '../services/cloudPrint';
import { isCloudPrintConfiguredForBranch } from '../services/printMode';
import { isRunningInElectron } from '../services/localPrintAgent';
import { ORDER_TYPE_KEY } from '../utils/orderTypes';
import { resolveOrderBindingForSave } from '../utils/orderBinding';
import { usePosPermissions } from './usePosPermissions';
import {
  usePosOrder as usePosOrderBase,
  type ActiveShiftInfo,
  type UsePosOrderInput,
} from './usePosOrderBase';

export type { ActiveShiftInfo, UsePosOrderInput } from './usePosOrderBase';

/**
 * POS wrapper for unconditional quantity sell-through.
 *
 * Stock quantity is informational/accounting state, not a saleability gate.
 * Physical raw-material deduction remains server-owned at send_to_kitchen and
 * may take inventory negative according to the established inventory contract.
 * Configuration, branch, permission, shift and order-state checks remain intact.
 */
export function usePosOrder(input: UsePosOrderInput) {
  const allowNegative = input.effSettings?.allow_negative_stock === true;
  const rawShortageOnly = useMemo(
    () => Object.fromEntries(input.products.map(product => [product.id, allowNegative])),
    [input.products, allowNegative],
  );
  const base = usePosOrderBase({ ...input, rawShortageOnly });
  const { t, lang } = useLanguage();
  const isAr = lang === 'ar';
  const { show } = useToast();
  const perms = usePosPermissions();
  const [offlineCompleting, setOfflineCompleting] = useState(false);
  const settlementLockRef = useRef(false);
  // Reuse the same financial operation key on an unresolved offline retry.
  // Never mint a fresh key merely because a local IndexedDB response was lost.
  const pendingOfflineOperationKeyRef = useRef<string | null>(null);
  const pendingLinkedCheckoutRef = useRef<{ orderId: string; branchId: string; payload: ProcessSalePayload; preview: OrderSettlementPreview } | null>(null);
  const { preview: settlementPreview, load: loadScopedSettlementPreview, clear: clearSettlementPreview, isCurrent: isCurrentSettlementPreview } = useScopedSettlementPreview(base.activeOrderId, input.branchId);
  const [settlementReceipt, setSettlementReceipt] = useState<ReceiptData | null>(null);
  const [settlementReceiptSaleId, setSettlementReceiptSaleId] = useState<string | null>(null);

  // While connected, verify the branch/order warehouse and refresh only
  // authoritative warehouse-scoped inventory rows. A zero-row result is NOT
  // converted to a positive/zero stock snapshot for unrelated products.
  useEffect(() => {
    const branchId = input.branchId;
    const orderId = base.activeOrderId;
    if (!branchId) return;
    const refresh = () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      void (async () => {
        const warehouseId = await fetchBranchWarehouseId(branchId, orderId);
        if (warehouseId) await refreshVerifiedWarehouseStock(branchId, warehouseId);
      })().catch(() => {
        // A network/RLS/cache error leaves offline availability unverified.
        // It must not be presented as an authoritative zero-stock balance.
      });
    };
    refresh();
    if (typeof window !== 'undefined') window.addEventListener('online', refresh);
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('online', refresh);
    };
  }, [input.branchId, base.activeOrderId]);

  const findCartSource = useCallback((item: ItemPayload) => {
    const wanted = [...(item.modifier_option_ids || [])].sort().join(',');
    return base.cart.find((entry) => {
      if (entry.product.id !== item.product_id) return false;
      const ids = [...(entry.modifier_option_ids || entry.modifiers?.flatMap((m) => m.id ? [m.id] : []) || [])]
        .sort()
        .join(',');
      return ids === wanted && (entry.item_note || '') === (item.notes || '');
    }) || base.cart.find((entry) => entry.product.id === item.product_id);
  }, [base.cart]);

  const settlementItems = useCallback(
    (preview: OrderSettlementPreview): ReceiptData['items'] => preview.items.map((item) => {
      const source = findCartSource(item);
      return {
        name: source
          ? [source.product.name, source.modifiers?.map((m) => m.name).join(' · ')].filter(Boolean).join(' — ')
          : item.product_id,
        qty: Number(item.quantity),
        price: Number(item.unit_price),
        total: Number(item.total),
      };
    }),
    [findCartSource],
  );

  const buildSettlementReceipt = useCallback((
    preview: OrderSettlementPreview,
    invoice: string,
    paid: number,
    payments: Array<{ payment_method: string; amount: number }> = [],
    saleId?: string,
  ): ReceiptData => ({
    invoice,
    saleId,
    branchName: input.branchName,
    items: settlementItems(preview),
    subtotal: preview.subtotal,
    discount: preview.discount_amount,
    tax: preview.tax_amount,
    deliveryFee: preview.delivery_fee_amount,
    total: preview.total,
    paid,
    change: Math.max(paid - preview.total, 0),
    date: new Date().toISOString(),
    customerName: input.customers.find((c) => c.id === base.customerId)?.name || '',
    orderNumber: base.activeOrderNumber || undefined,
    tableName: base.activeTable?.name || undefined,
    orderTypeLabel: t(ORDER_TYPE_KEY[base.orderType]),
    guestCount: base.guestCount || undefined,
    operatorName: null,
    payments: payments.map((payment) => ({
      method: payment.payment_method,
      amount: Number(payment.amount || 0),
    })),
  }), [base.activeOrderNumber, base.activeTable?.name, base.customerId, base.guestCount, base.orderType, settlementItems, input.branchName, input.customers, t]);

  const saveOpenOrderSnapshot = useCallback(async (): Promise<boolean> => {
    if (!base.activeOrderId || !perms.canEditOrder) return true;

    const { data: currentOrder, error: currentOrderError } = await supabase
      .from('orders')
      .select('status')
      .eq('id', base.activeOrderId)
      .eq('branch_id', input.branchId)
      .maybeSingle();

    if (currentOrderError) {
      show(currentOrderError, 'error');
      return false;
    }

    const status = (currentOrder as { status?: 'open' | 'held' } | null)?.status;
    if (status !== 'open' && status !== 'held') {
      show(isAr ? 'الطلب لم يعد مفتوحًا للتحصيل' : 'The order is no longer open for settlement', 'error');
      return false;
    }

    const binding = resolveOrderBindingForSave({
      activeOrderId: base.activeOrderId,
      orderType: base.orderType,
      tableId: base.tableId,
      activeTableId: base.activeTable?.id ?? null,
    });
    const { data, error } = await api.floorPlan.updateOrder({
      p_qr_revision: base.qrRevision.current,
      p_order_id: base.activeOrderId,
      p_order_type: binding.orderType,
      p_table_id: binding.tableId,
      p_customer_id: base.customerId || null,
      p_guest_count: base.guestCount,
      p_notes: base.orderNotes || null,
      p_items: cartToItems(base.cart),
      p_subtotal: base.subtotal,
      p_discount_amount: base.discountValue,
      p_discount_type: base.discountType === 'percent' ? 'percent' : 'amount',
      p_tax_amount: base.taxAmount,
      p_total: base.total,
      p_status: status,
    });

    const result = data as { success?: boolean; error?: string; detail?: string } | null;
    if (error || !result?.success) {
      show(error ?? result ?? (isAr ? 'تعذر حفظ الإضافات قبل التحصيل' : 'Could not save order additions before settlement'), 'error');
      return false;
    }

    return true;
  }, [base, input.branchId, isAr, perms.canEditOrder, show]);

  const loadSettlementPreview = useCallback(async (saveSnapshot: boolean): Promise<OrderSettlementPreview | null> => {
    if (!base.activeOrderId) return null;
    if (saveSnapshot && !(await saveOpenOrderSnapshot())) return null;

    const { preview, error } = await loadScopedSettlementPreview();
    if (!preview && !error) return null; // superseded by a different order/branch
    if (error || !preview?.has_payable_items) {
      show(error === 'SETTLEMENT_PREVIEW_SCOPE_MISMATCH'
        ? (isAr ? 'تغير الطلب أو الفرع أثناء تجهيز الحساب. أعد فتح التحصيل للطلب الحالي.' : 'Order or branch changed while preparing payment. Reopen checkout for the current order.')
        : error === 'DELIVERY_FEE_REQUIRED' ? userFacingErrorMessage(error, lang) : (error || (isAr ? 'لا توجد أصناف مرسلة للمطبخ جاهزة للتحصيل' : 'No sent kitchen items are ready for settlement')), 'error');
      return null;
    }
    return preview;
  }, [base.activeOrderId, isAr, lang, loadScopedSettlementPreview, saveOpenOrderSnapshot, show]);

  const transferOrderToTable = useCallback(async (
    targetOrderId: string,
    _fromTableId: string,
    toTableId: string,
  ): Promise<boolean> => {
    try {
      const { data, error } = await supabase.rpc('transfer_order_to_table', {
        p_order_id: targetOrderId,
        p_target_table_id: toTableId,
      });

      if (error) {
        show(error, 'error');
        return false;
      }

      const result = data as { success?: boolean; error?: string; detail?: string } | null;
      if (!result?.success) {
        const message = result?.error === 'TARGET_TABLE_OCCUPIED'
          ? (isAr ? 'الطاولة المستهدفة عليها طلب نشط بالفعل.' : 'The target table already has an active order.')
          : result ?? (isAr ? 'تعذر تحويل الطلب. راجع الطاولة ثم حاول.' : 'Check the target table and try transferring the order again.');
        show(message, 'error');
        return false;
      }

      if (base.activeOrderId === targetOrderId) base.setTableId(toTableId);
      show(isAr ? 'تم تحويل الطلب إلى الطاولة الجديدة بنجاح' : 'Order transferred successfully', 'success');
      return true;
    } catch (error) {
      show(error instanceof Error ? error.message : (isAr ? 'تعذر تحويل الطلب' : 'Order transfer failed'), 'error');
      return false;
    }
  }, [base.activeOrderId, base.setTableId, isAr, show]);

  const setCheckoutOpen = useCallback((open: boolean) => {
    if (!open) {
      clearSettlementPreview();
      base.setCheckoutOpen(false);
      return;
    }

    if (!base.activeOrderId) {
      base.setCheckoutOpen(true);
      return;
    }

    void (async () => {
      const preview = await loadSettlementPreview(false);
      if (!preview || !isCurrentSettlementPreview(preview)) return;
      base.setPaidAmount(base.paymentMethod === 'credit' ? 0 : preview.total);
      base.setCheckoutOpen(true);
    })();
  }, [base, clearSettlementPreview, isCurrentSettlementPreview, loadSettlementPreview]);

  const completeSale = useCallback(async (): Promise<boolean> => {
    const explicitlyOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    if (settlementLockRef.current || base.mutationLockRef.current) return false;
    if (base.paymentMethod !== 'credit' && base.total > 0 && base.paidAmount <= 0) {
      show(isAr ? 'أدخل مبلغ التحصيل قبل تأكيد البيع.' : 'Enter a payment amount before confirming the sale.', 'error');
      return false;
    }

    if (explicitlyOffline) {
      if (base.cart.length === 0 || base.completing || offlineCompleting) return false;
      if (!input.branchId) {
        show(isAr ? 'اختر الفرع أولاً' : 'Select a branch first', 'error');
        return false;
      }
      if (!input.activeShift?.id) {
        show(isAr ? 'يجب وجود وردية مفتوحة' : 'An open shift is required', 'error');
        return false;
      }

      settlementLockRef.current = true;
      setOfflineCompleting(true);
      try {
        const pinnedWarehouseId = await getPinnedSaleWarehouse(
          input.branchId, base.activeOrderId,
        ).catch(() => null);
        if (!pinnedWarehouseId) {
          show(isAr
            ? 'لا يمكن حفظ البيع دون اتصال: مستودع هذا الفرع أو الطلب غير مثبت من اتصال سابق. اتصل بالشبكة للتحقق من المستودع أولاً.'
            : 'Offline sale blocked: no previously verified warehouse for this branch/order. Connect once to verify the warehouse before retrying.',
          'error');
          return false;
        }
        const invoiceNumber = await nextInvoiceNumber();
        const operationKey = pendingOfflineOperationKeyRef.current || createSaleOperationKey();
        pendingOfflineOperationKeyRef.current = operationKey;
        const paidAmountToUse = base.paymentMethod === 'credit' ? 0 : base.paidAmount;
        const { result, error } = await processSaleForOrder({
          p_client_operation_key: operationKey,
          p_invoice_number: invoiceNumber,
          p_branch_id: input.branchId,
          p_shift_id: input.activeShift.id,
          p_warehouse_id: pinnedWarehouseId,
          p_customer_id: base.customerId || null,
          p_salesperson_id: null,
          p_subtotal: base.subtotal,
          p_discount_amount: base.discountValue,
          p_discount_type: base.discountType === 'percent' ? 'percent' : 'amount',
          p_tax_amount: base.taxAmount,
          p_bonus_amount: 0,
          p_total: base.total,
          p_paid_amount: paidAmountToUse,
          p_payment_method: base.paymentMethod,
          p_status: 'completed',
          p_items: cartToItems(base.cart),
          p_order_type: resolveOrderBindingForSave({ activeOrderId: base.activeOrderId, orderType: base.orderType, tableId: base.tableId, activeTableId: base.activeTable?.id ?? null }).orderType,
          p_table_id: resolveOrderBindingForSave({ activeOrderId: base.activeOrderId, orderType: base.orderType, tableId: base.tableId, activeTableId: base.activeTable?.id ?? null }).tableId,
          p_order_id: base.activeOrderId,
          p_guest_count: base.guestCount,
        });

        if (error || !result?.success || !result.offline || !result.pending_sync) {
          show((result?.error ? result : error) || result || (isAr ? 'تعذر حفظ البيع دون اتصال بأمان' : 'Could not safely queue the offline sale'), 'error');
          return false;
        }

        pendingOfflineOperationKeyRef.current = null;
        base.resetWorkspace();
        show(
          isAr
            ? 'تم حفظ العملية محليًا كمعلّقة للمزامنة. لم يتم تسجيل البيع أو الدفع نهائيًا بعد.'
            : 'Saved locally as pending sync. The sale/payment is not final until the server confirms it.',
          'warning',
        );
        return true;
      } finally {
        settlementLockRef.current = false;
        setOfflineCompleting(false);
      }
    }

    if (!base.activeOrderId) return base.completeSale();
    if (!input.branchId || !input.activeShift?.id) {
      show(isAr ? 'يجب اختيار فرع وفتح وردية قبل التحصيل' : 'Select a branch and open a shift before settlement', 'error');
      return false;
    }

    settlementLockRef.current = true;
    setOfflineCompleting(true);
    try {
      const previousAttempt = pendingLinkedCheckoutRef.current;
      if (previousAttempt && (previousAttempt.orderId !== base.activeOrderId || previousAttempt.branchId !== input.branchId)) {
        show(isAr ? 'عملية تحصيل أخرى لم يتأكد مصيرها بعد. تحقق من الفاتورة أولًا.' : 'An earlier settlement is unresolved. Verify its invoice first.', 'error');
        return false;
      }
      const preview = previousAttempt?.preview || await loadSettlementPreview(false);
      if (!preview || (!previousAttempt && !isCurrentSettlementPreview(preview))) return false;

      const invoiceNumber = previousAttempt?.payload.p_invoice_number || await nextInvoiceNumber();
      if (!previousAttempt && !isCurrentSettlementPreview(preview)) return false;
      const paidAmountToUse = base.paymentMethod === 'credit' ? 0 : base.paidAmount;
      const payload: ProcessSalePayload = previousAttempt?.payload ?? {
        p_client_operation_key: createSaleOperationKey(),
        p_invoice_number: invoiceNumber,
        p_branch_id: input.branchId,
        p_shift_id: input.activeShift.id,
        p_warehouse_id: preview.warehouse_id || null,
        p_customer_id: base.customerId || null,
        p_salesperson_id: null,
        p_subtotal: preview.subtotal,
        p_discount_amount: preview.discount_amount,
        p_discount_type: 'amount',
        p_tax_amount: preview.tax_amount,
        p_bonus_amount: 0,
        p_total: preview.total,
        p_paid_amount: paidAmountToUse,
        p_payment_method: base.paymentMethod,
        p_status: 'completed',
        p_items: preview.items,
        p_order_type: resolveOrderBindingForSave({ activeOrderId: base.activeOrderId, orderType: base.orderType, tableId: base.tableId, activeTableId: base.activeTable?.id ?? null }).orderType,
        p_table_id: resolveOrderBindingForSave({ activeOrderId: base.activeOrderId, orderType: base.orderType, tableId: base.tableId, activeTableId: base.activeTable?.id ?? null }).tableId,
        p_order_id: base.activeOrderId,
        p_guest_count: base.guestCount,
      };
      pendingLinkedCheckoutRef.current = { orderId: base.activeOrderId, branchId: input.branchId, payload, preview };
      const { result, error } = await processSaleForOrder(payload);
      if (result && !result.success) pendingLinkedCheckoutRef.current = null;

      if (error || !result?.success) {
        show((result?.error ? result : error) || result || (isAr ? 'تعذر تحصيل الأصناف المرسلة' : 'Could not settle sent items'), 'error');
        return false;
      }

      pendingLinkedCheckoutRef.current = null;
      const extended = result as typeof result & {
        order_completed?: boolean;
        sale_id?: string;
        payments?: Array<{ payment_method: string; amount: number }>;
      };
      const receipt = buildSettlementReceipt(preview, result.invoice_number || invoiceNumber, paidAmountToUse, extended.payments || [], extended.sale_id);
      setSettlementReceipt(receipt);
      setSettlementReceiptSaleId(extended.sale_id || null);
      clearSettlementPreview();
      base.setCheckoutOpen(false);
      base.setPaidAmount(0);

      // The financial transaction has already committed. Clear the settled
      // workspace before attempting an optional printer side effect so a
      // printer failure cannot leave a paid order looking unpaid.
      if (extended.order_completed) {
        base.resetWorkspace();
        show(t('saleCompleted'), 'success');
      } else {
        show(
          isAr
            ? 'تم تحصيل الأصناف المرسلة فقط. الإضافات غير المرسلة ما زالت على الطلب.'
            : 'Only sent items were settled. Unsent additions remain on the open order.',
          'success',
        );
      }

      if (input.effSettings?.receipt_auto_print) {
        try {
          const queued = await enqueueAutomaticReceiptPrint({
            saleId: extended.sale_id || '',
            branchId: input.branchId,
            receipt,
            settings: input.effSettings,
            lang,
            isAr,
          });
          if (!queued.accepted) {
            show(
              isAr
                ? `تم تحصيل الطلب ولكن تعذر إنشاء أمر طباعة الإيصال: ${queued.error || 'PRINT_QUEUE_FAILED'}`
                : `Order settled, but receipt print job could not be queued: ${queued.error || 'PRINT_QUEUE_FAILED'}`,
              'warning',
            );
          }
        } catch {
          show(
            isAr
              ? 'تم تحصيل الطلب بنجاح، لكن تعذرت الطباعة. يمكنك إعادة طباعة الإيصال دون إعادة التحصيل.'
              : 'Payment succeeded but receipt printing failed. Reprint the receipt without taking payment again.',
            'warning',
          );
        }
      }
      return true;
    } finally {
      settlementLockRef.current = false;
      setOfflineCompleting(false);
    }
  }, [base, buildSettlementReceipt, clearSettlementPreview, input.activeShift?.id, input.branchId, input.effSettings, isAr, isCurrentSettlementPreview, lang, loadSettlementPreview, offlineCompleting, show, t]);

  const printReceipt = useCallback(async () => {
    if (!perms.canPrint) {
      show(isAr ? 'لا توجد صلاحية طباعة الإيصال.' : 'Receipt printing permission is required.', 'error');
      return;
    }
    if (!input.effSettings) return;

    const printDesktop = async (receipt: ReceiptData) => {
      if (!input.effSettings) return;
      const result = await printDesktopCashierReceipt({ receipt, settings: input.effSettings, lang, isAr });
      if (result.accepted) return;
      const error = result.error;
      if (error === 'PRINT_ALREADY_IN_PROGRESS') return;
      if (error === 'PRINT_SENT_RECORD_UNCONFIRMED' || error === 'PRINT_OUTCOME_UNCONFIRMED') {
        show(isAr ? 'راجع الطابعة قبل إعادة الطباعة. لا تكرر التحصيل.' : 'Check the printer before reprinting. Do not take payment again.', 'warning');
      } else if (error === 'CASHIER_PRINTER_NOT_CONFIGURED' || error?.startsWith('PRINTER_NOT_FOUND')) {
        show(isAr ? 'اختر طابعة الكاشير المتصلة من إعدادات الطباعة.' : 'Select the connected cashier printer in print settings.', 'warning');
      } else if (error === 'REPRINT_APPROVAL_PENDING') {
        show(isAr ? 'طلب إعادة الطباعة في انتظار اعتماد المدير.' : 'Reprint is awaiting manager approval.', 'warning');
      } else {
        show(isAr ? 'تعذرت الطباعة المباشرة. راجع صلاحية الطباعة وإعدادات الطابعة.' : 'Direct printing failed. Check print permission and printer settings.', 'warning');
      }
    };
    if (!base.activeOrderId) {
      if (isRunningInElectron()) {
        const receipt = settlementReceipt || base.lastReceipt;
        if (receipt) await printDesktop(receipt);
        return;
      }
      if (settlementReceipt) {
        const html = await buildReceiptHtml(settlementReceipt, input.effSettings, lang, isAr);
        if (!openPrintWindow(html, APPROVED_FIXED_THERMAL_WIDTH_MM)) {
          show(isAr ? 'تعذر فتح نافذة الطباعة. اسمح بالنوافذ المنبثقة.' : 'Print popup blocked. Allow popups.', 'warning');
        }
        return;
      }
      await base.printReceipt();
      return;
    }

    const preview = await loadSettlementPreview(false);
    // An open order must never fall back to a receipt from an earlier
    // completed sale when its current authoritative preview is unavailable.
    if (!preview || !isCurrentSettlementPreview(preview)) return;

    const receipt = buildSettlementReceipt(preview, base.activeOrderNumber || `ORDER-${Date.now()}`, 0);
    receipt.isOpenOrder = true;
    if (isRunningInElectron()) {
      await printDesktop(receipt);
      return;
    }
    if (!isCloudPrintConfiguredForBranch(input.branchId)) {
      const html = await buildReceiptHtml(receipt, input.effSettings, lang, isAr, { authorize: false });
      if (!openPrintWindow(html, APPROVED_FIXED_THERMAL_WIDTH_MM)) {
        show(isAr ? 'تعذر فتح نافذة الطباعة. اسمح بالنوافذ المنبثقة وأعد المحاولة.' : 'Print popup blocked. Allow popups and try again.', 'warning');
      }
      return;
    }
    const text = buildReceiptThermalText(receipt, input.effSettings, lang, isAr);
    const template = buildReceiptFixedTemplate(receipt, input.effSettings, lang, isAr);
    const queued = await enqueueCloudOpenOrderPrint({
      orderId: base.activeOrderId,
      payload: {
        text,
        template,
        paperWidthMm: APPROVED_FIXED_THERMAL_WIDTH_MM,
        copies: 1,
      },
      idempotencyKey: `open-check:${base.activeOrderId}:${Date.now()}`,
    });
    if (!queued.accepted) {
      show(
        isAr
          ? `تعذر إرسال الحساب إلى محطة الكاشير: ${queued.error || 'PRINT_QUEUE_FAILED'}`
          : `Could not queue the open check to the cashier station: ${queued.error || 'PRINT_QUEUE_FAILED'}`,
        'error',
      );
      return;
    }
    show(isAr ? 'تم إرسال الحساب إلى محطة طباعة الكاشير.' : 'Open check queued to the cashier print station.', 'success');
  }, [base, buildSettlementReceipt, input.branchId, input.effSettings, isAr, isCurrentSettlementPreview, lang, loadSettlementPreview, perms.canPrint, settlementReceipt, show]);

  const settlementTotals = base.checkoutOpen && base.activeOrderId && settlementPreview
    ? {
        subtotal: settlementPreview.subtotal,
        discountValue: settlementPreview.discount_amount,
        taxAmount: settlementPreview.tax_amount,
        total: settlementPreview.total,
        change: Math.max(base.paidAmount - settlementPreview.total, 0),
      }
    : {
        subtotal: base.subtotal,
        discountValue: base.discountValue,
        taxAmount: base.taxAmount,
        total: base.total,
        change: base.change,
      };

  return {
    ...base,
    ...settlementTotals,
    deliveryFee: settlementPreview?.delivery_fee_amount ?? 0,
    checkoutItems: base.checkoutOpen && base.activeOrderId && settlementPreview
      ? settlementItems(settlementPreview)
      : undefined,
    completing: base.completing || offlineCompleting,
    checkoutOpen: base.checkoutOpen,
    setCheckoutOpen,
    lastReceipt: settlementReceipt || base.lastReceipt,
    receiptSaleId: settlementReceiptSaleId || base.receiptSaleId,
    closeReceipt: () => {
      setSettlementReceiptSaleId(null);
      base.closeReceipt();
    },
    transferOrderToTable,
    completeSale,
    printReceipt,
  };
}

export type UsePosOrder = ReturnType<typeof usePosOrder>;

void (null as unknown as ActiveShiftInfo | UsePosOrderInput);
