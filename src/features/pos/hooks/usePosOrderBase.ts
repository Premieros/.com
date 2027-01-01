import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useReceiptScopeGeneration } from './useReceiptScopeGeneration';
import { supabase } from '@/api';
import * as api from '@/api';
import type { SplitTenderInput } from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/Toast';
import { computePosTotals, computeLineDiscount, type PosPaymentMethod } from '@/lib/posMath';
import { logAudit } from '@/lib/audit';
import { userFacingErrorMessage } from '@/lib/userFacingError';
import type { CartItem, Customer, DiningTable, Order, OrderItem, OrderType, Product, RpcResult, Settings } from '@/lib/types';
import { ORDER_TYPE_KEY } from '../utils/orderTypes';
import { resolveOrderBindingForSave } from '../utils/orderBinding';
import { cartLineKey, cartToItems, orderItemLineKey, orderItemsToCart } from '../utils/cart';
import { applyItemTransferToCart } from '../utils/itemTransfer';
import { customerReceiptWidthMm, printOpenReceiptLocally, buildReceiptFixedTemplate, buildReceiptHtml, buildReceiptThermalText, enqueueAutomaticReceiptPrint, EXPLICIT_PRINT_REQUIRED, printPosKitchenTicket, sendAuthorizedCustomerReceipt, ReceiptPrintApprovalError, type ReceiptData } from '../utils/printing';
import { fetchOrderForWorkspace } from '../services/posOrders';
import { qrError } from '@/features/qr/service';
import { sendOrderToKitchen } from '../services/kitchen';
import { enqueueCloudOpenOrderPrint } from '../services/cloudPrint';
import { receiptPrintFailureMessage, supportsDesktopQueue } from '../services/desktopPrint';
import { isCloudPrintConfiguredForBranch } from '../services/printMode';
import { isRunningInElectron } from '../services/localPrintAgent';
import { portableBridge } from '../services/portablePrint';
import { processSaleForOrder, nextInvoiceNumber, fetchBranchWarehouseId, createSaleOperationKey, type ProcessSalePayload } from '../services/payment';
import { browserCheckoutStorage, checkoutAttemptStorageKey, checkoutRejectionConfirmsNoSale, clearCheckoutAttempt, getOrCreateCheckoutAttempt, hasStoredCheckoutAttempt } from '../services/checkoutAttempt';
import { parseRawShortageAdvice, type RawShortageAdvice } from '@/features/trade/services/rawShortagePurchaseDraft';
import type { KitchenSendItem, KitchenStationDispatchSummary, PosItemTransferResult } from '../types';

export interface ActiveShiftInfo {
  id: string;
  expected: number;
  opened_at: string;
  opening_amount: number;
}

export interface UsePosOrderInput {
  branchId: string;
  branchName: string;
  orderId: string | null;
  customers: Customer[];
  effSettings: Settings | null;
  activeShift: ActiveShiftInfo | null;
  allowShiftlessDirectFactorySale?: boolean;
  products: Product[];
  stockMap: Record<string, number>;
  rawShortageOnly?: Record<string, boolean>;
  onInventoryChanged?: () => void;
  canPrintKitchen?: boolean;
}

interface PersistResult {
  ok: boolean;
  orderId: string | null;
  orderNumber: string | null;
}

const EMPTY_CART: CartItem[] = [];
const EMPTY_KITCHEN_SENT: KitchenSendItem[] = [];

const VALID_PAYMENT_METHODS: PosPaymentMethod[] = ['cash', 'card', 'transfer', 'instapay', 'bank_transfer', 'credit'];

export function usePosOrder(input: UsePosOrderInput) {
  const { branchId, branchName, orderId, customers, effSettings, activeShift, allowShiftlessDirectFactorySale = false, stockMap, rawShortageOnly = {}, onInventoryChanged } = input;
  const { t, lang } = useLanguage();
  const isAr = lang === 'ar';
  const { user, session } = useAuth();
  const { show } = useToast();
  const canPrintKitchen = input.canPrintKitchen === true;
  const showKitchenPrintError = useCallback((error?: string) => {
    if (error === EXPLICIT_PRINT_REQUIRED) {
      show(isAr
        ? 'الطلب اتبعت للمطبخ. لا توجد طباعة مباشرة لهذا الجهاز.'
        : 'The order was sent to the kitchen. Direct printing is unavailable on this device.', 'info');
      return;
    }
    const detail = error === 'KITCHEN_STATION_ASSIGNMENT_REQUIRED'
      ? (isAr ? 'أرسل أصناف التحضير للمطبخ أولًا بعد تحديد المحطة.' : 'Assign the station and send prep items to the kitchen first.')
      : error === 'BROWSER_PRINT_BLOCKED'
        ? (isAr ? 'اسمح للنوافذ المنبثقة من المتصفح ثم اضغط طباعة المحطة مرة أخرى.' : 'Allow popups in your browser, then select the station again.')
      : error === 'NATIVE_PRINT_UPGRADE_REQUIRED'
        ? (isAr ? 'حدّث برنامج ويندوز لدعم الطباعة المباشرة.' : 'Update the Windows app to use silent printing.')
        : (error || (isAr ? 'الطابعة غير متاحة.' : 'Printer unavailable.'));
    show(isAr ? `لم تتأكد طباعة المطبخ: ${detail}` : `Kitchen printing not confirmed: ${detail}`, 'warning');
  }, [isAr, show]);

  const [cart, setCart] = useState<CartItem[]>(EMPTY_CART);
  const [customerId, setCustomerId] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const paymentTouched = useRef(false);
  const defaultPayment = VALID_PAYMENT_METHODS.includes(effSettings?.pos_default_payment_method as PosPaymentMethod)
    ? (effSettings?.pos_default_payment_method as PosPaymentMethod)
    : 'cash';
  const [paymentMethod, setPaymentMethod] = useState<PosPaymentMethod>(defaultPayment);
  const setPaymentMethodSafe = useCallback((m: PosPaymentMethod) => {
    paymentTouched.current = true;
    setPaymentMethod(m);
  }, []);
  const [discountAmount, setDiscountAmount] = useState(0);
  const [discountType, setDiscountType] = useState<'amount' | 'percent'>('amount');
  const [paidAmount, setPaidAmount] = useState(0);

  const [orderType, setOrderType] = useState<OrderType>('takeaway');
  const [tableId, setTableId] = useState<string | null>(null);
  const [guestCount, setGuestCount] = useState<number | null>(null);
  const [activeOrderId, setActiveOrderId] = useState<string | null>(orderId);
  const transferScopeRef = useRef({ orderId: activeOrderId, branchId });
  transferScopeRef.current = { orderId: activeOrderId, branchId };
  const [activeOrderNumber, setActiveOrderNumber] = useState<string | null>(null);
  const [activeTable, setActiveTable] = useState<DiningTable | null>(null);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [completing, setCompleting] = useState(false);
  // Synchronous lock: React state alone does not block same-tick double submits.
  const mutationLockRef = useRef(false);
  const qrRevision = useRef(0);
  const pendingCheckoutRef = useRef<{ fingerprint: string; payload: ProcessSalePayload } | null>(null);
  const hasUnresolvedCheckout = useCallback(() =>
    Boolean(pendingCheckoutRef.current) || hasStoredCheckoutAttempt(
      browserCheckoutStorage(), checkoutAttemptStorageKey(user?.id || 'unknown-user', branchId),
    ), [branchId, user?.id]);

  const [shortageState, setShortageState] = useState<{ advice: RawShortageAdvice; cartKey: string; generation: number } | null>(null);
  const shortageRevision = useRef(0);
  const shortageScopeKey = JSON.stringify([user?.id, branchId, activeOrderId]);
  const currentCartKey = JSON.stringify(cartToItems(cart));
  const shortageScope = useRef({ scopeKey: shortageScopeKey, generation: 0, cartKey: currentCartKey });
  if (shortageScope.current.scopeKey !== shortageScopeKey) {
    shortageScope.current = { scopeKey: shortageScopeKey, generation: shortageScope.current.generation + 1, cartKey: currentCartKey };
  } else {
    shortageScope.current.cartKey = currentCartKey;
  }
  const rawShortageAdvice = shortageState?.generation === shortageScope.current.generation
    && shortageState.cartKey === currentCartKey && !activeOrderId && !hasUnresolvedCheckout()
    ? shortageState.advice : null;
  const clearRawShortageAdvice = useCallback(() => { ++shortageRevision.current; setShortageState(null); }, []);
  const requestRawShortagePreview = useCallback(async (
    proposed: CartItem[], expectedCartKey: string, knownWarehouse?: string | null,
  ) => {
    // This is only called after an existing local guard blocks the action.
    // No sale is sent; never interfere with an unresolved financial attempt.
    const revision = ++shortageRevision.current;
    setShortageState(null);
    if (!user?.id || !branchId || activeOrderId || !proposed.length || hasUnresolvedCheckout()
      || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    const generation = shortageScope.current.generation;
    const unchanged = () => revision === shortageRevision.current
      && generation === shortageScope.current.generation
      && shortageScope.current.cartKey === expectedCartKey
      && !hasUnresolvedCheckout();
    try {
      const warehouseId = knownWarehouse || await fetchBranchWarehouseId(branchId, null);
      if (!warehouseId || !unchanged()) return;
      const { data, error } = await api.pos.previewStrictDirectRawShortage({
        p_branch_id: branchId, p_warehouse_id: warehouseId, p_items: cartToItems(proposed),
      });
      if (error || !unchanged()) return;
      const advice = parseRawShortageAdvice(data, { ownerId: user.id, branchId, warehouseId, source: 'before_send' });
      if (advice) setShortageState({ advice, cartKey: expectedCartKey, generation });
    } catch {
      // Existing local guard/message stays authoritative; no guessed or partial advice.
    }
  }, [user?.id, branchId, activeOrderId, hasUnresolvedCheckout]);

  // A saved order is unavailable until its exact route/branch/actor read
  // succeeds. A failed read is not an empty order, nor is it editable.
  const [orderReadRetry, setOrderReadRetry] = useState(0);
  const orderReadKey = JSON.stringify([user?.id || '', user?.is_active, session?.user.id || '', branchId, orderId, orderReadRetry]);
  const orderReadScope = useRef({ key: orderReadKey, generation: 0 });
  if (orderReadScope.current.key !== orderReadKey) {
    orderReadScope.current = { key: orderReadKey, generation: orderReadScope.current.generation + 1 };
  }
  const orderReadGeneration = orderReadScope.current.generation;
  const [orderReadResult, setOrderReadResult] = useState<{ generation: number; error: string | null } | null>(null);
  const orderReadCurrent = orderReadResult?.generation === orderReadGeneration;
  const orderLoadError = orderId && orderReadCurrent ? orderReadResult?.error || null : null;
  const orderLoading = !!orderId && (!orderReadCurrent || !!orderLoadError);
  const retryOrderLoad = () => { if (orderLoadError) setOrderReadRetry(v => v + 1); };
  const orderNotice = useRef({ t, show, isAr });
  orderNotice.current = { t, show, isAr };
  const [kitchenSending, setKitchenSending] = useState(false);
  const [lastKitchenDispatch, setKitchenDispatch] = useState<{
    branchId: string;
    orderId: string;
    summary: KitchenStationDispatchSummary | null;
    sent: KitchenSendItem[];
  } | null>(null);
  const scopedKitchenSnapshot = lastKitchenDispatch && lastKitchenDispatch.branchId === branchId && lastKitchenDispatch.orderId === activeOrderId
    ? lastKitchenDispatch : null;
  const kitchenDispatch = scopedKitchenSnapshot?.summary ?? null;
  const kitchenSentItems = scopedKitchenSnapshot?.sent ?? EMPTY_KITCHEN_SENT;
  const manualKitchenPrintLock = useRef(false);
  const manualKitchenRequested = useRef<{scope:string;stations:Set<string>}>({scope:'',stations:new Set()});
  const manualKitchenStations = !isRunningInElectron() && !portableBridge() && canPrintKitchen && kitchenDispatch && !kitchenDispatch.outcome_unconfirmed
    ? kitchenDispatch.stations.filter(station => station.state === 'failed' && station.detail === EXPLICIT_PRINT_REQUIRED && kitchenSentItems.some(item => item.station_code === station.station_code && station.station_code.toLowerCase() !== 'cashier')).map(station => station.station_code)
    : [];
  const receiptScope = useReceiptScopeGeneration(branchId, user?.id, session?.user.id, user?.is_active !== false);
  const receiptGeneration = receiptScope.current.generation;
  const [directReceiptState, setDirectReceiptState] = useState<{
    receipt: ReceiptData;
    saleId: string | null;
    generation: number;
  } | null>(null);
  const visibleDirectReceipt = directReceiptState?.generation === receiptGeneration ? directReceiptState : null;
  const lastReceipt = visibleDirectReceipt?.receipt || null;
  const receiptSaleId = visibleDirectReceipt?.saleId || null;
  useEffect(() => {
    if (directReceiptState && !visibleDirectReceipt) {
      setDirectReceiptState(current => current === directReceiptState ? null : current);
    }
  }, [directReceiptState, visibleDirectReceipt]);

  const effCurrency = effSettings?.currency || 'EGP';

  const showReceiptPrintError = useCallback((error: unknown) => {
    if (error instanceof ReceiptPrintApprovalError && error.code === 'REPRINT_APPROVAL_PENDING') {
      show(
        isAr
          ? 'طلب إعادة الطباعة أُرسل للمدير أو ما زال قيد المراجعة. بعد الموافقة اضغط طباعة مرة أخرى.'
          : 'The reprint request was sent to the manager or is still pending. After approval, press Print again.',
        'success',
      );
      return;
    }
    show(
      error instanceof Error ? error.message : (isAr ? 'تعذر طباعة الإيصال' : 'Could not print the receipt'),
      'error',
    );
  }, [isAr, show]);

  useEffect(() => {
    if (paymentTouched.current) return;
    const dm = effSettings?.pos_default_payment_method as PosPaymentMethod;
    if (VALID_PAYMENT_METHODS.includes(dm)) setPaymentMethod(dm);
  }, [effSettings?.pos_default_payment_method]);

  useEffect(() => {
    setOrderReadResult(null);
    setActiveOrderId(null);
    setActiveOrderNumber(null);
    qrRevision.current = 0;
    setActiveTable(null);
    setCart(EMPTY_CART);
    setCustomerId('');
    setDiscountAmount(0);
    setTableId(null);
    setGuestCount(null);
    setOrderType('takeaway');
    setOrderNotes('');
    setCheckoutOpen(false);
    if (!orderId || !branchId || !user?.id || user.is_active === false || (session?.user.id && session.user.id !== user.id)) return;
    let cancelled = false;
    const generation = orderReadGeneration;
    const current = () => !cancelled && orderReadScope.current.generation === generation;
    fetchOrderForWorkspace(orderId, branchId)
      .then(({ order, items, products: orderProducts, table }) => {
        if (!current()) return;
        if (!order || order.id !== orderId || order.branch_id !== branchId) throw new Error('ORDER_NOT_FOUND');
        if (order.status !== 'open' && order.status !== 'held') throw new Error('ORDER_NOT_OPEN');
        if (order.table_id && (!table || table.id !== order.table_id || table.branch_id !== branchId)) {
          throw new Error('ORDER_TABLE_UNAVAILABLE');
        }
        const effectiveItems = items.filter(item => Number(item.quantity || 0) > 0);
        if (items.some(item => item.order_id !== orderId) || orderProducts.some(product => product.branch_id !== branchId) ||
          effectiveItems.some(item => !orderProducts.some(product => product.id === item.product_id))) {
          throw new Error('ORDER_ITEMS_UNAVAILABLE');
        }
        const cartItems = orderItemsToCart(items, orderProducts);
        setOrderType(order.order_type as OrderType);
        qrRevision.current = Number(order.qr_revision || 0);
        setTableId(order.table_id);
        setActiveTable(table);
        setCustomerId(order.customer_id || '');
        setDiscountType('amount');
        setDiscountAmount(Number(order.discount_amount || 0));
        setActiveOrderId(order.id);
        setActiveOrderNumber(order.order_number);
        setGuestCount(order.guest_count);
        setOrderNotes(order.notes || '');
        if (order.table_id && effectiveItems.length) {
          supabase.from('dining_tables').select('status').eq('id', order.table_id).eq('branch_id', branchId).maybeSingle().then(({ data: tbl }) => {
            if (current() && tbl && (tbl as { status: string }).status === 'vacant') {
              api.floorPlan.setTableStatus({ p_table_id: order.table_id as string, p_status: 'occupied' }).catch(() => {});
            }
          });
        }
        setCart(cartItems);
        setOrderReadResult({ generation, error: null });
        orderNotice.current.show(orderNotice.current.t('orderResumed'), 'success');
      })
      .catch((error: unknown) => {
        if (!current()) return;
        // Keep the route explicitly blocked and let an intentional retry read
        // the same saved order. Never translate an error into a new sale.
        setOrderReadResult({ generation, error: error instanceof Error ? error.message : 'ORDER_LOAD_FAILED' });
      });
    return () => { cancelled = true; };
  }, [orderId, branchId, user?.id, user?.is_active, session?.user.id, orderReadGeneration]);

  useEffect(() => {
    if (!tableId) { setActiveTable(null); return; }
    let cancelled = false;
    const generation = orderReadGeneration;
    supabase.from('dining_tables').select('*').eq('id', tableId).eq('branch_id', branchId).maybeSingle().then(({ data }) => {
      const table = data as DiningTable | null;
      if (!cancelled && orderReadScope.current.generation === generation && table?.branch_id === branchId && table.id === tableId) setActiveTable(table);
    });
    return () => { cancelled = true; };
  }, [tableId, branchId, orderReadGeneration]);

  const getStock = useCallback((productId: string) => stockMap[productId] || 0, [stockMap]);
  const isNegativeEligible = useCallback((productId: string) => rawShortageOnly[productId] === true, [rawShortageOnly]);

  const addToCart = useCallback((
    product: Product,
    quantity = 1,
    modifiers: NonNullable<CartItem['modifiers']> = [],
    discount = 0,
    modifierOptionIds: string[] = [],
    unitPrice?: number,
    itemNote?: string,
  ) => {
    if (orderLoading || orderReadScope.current.generation !== orderReadGeneration) return;
    const stock = getStock(product.id);
    const totalProductQty = cart
      .filter((i) => i.product.id === product.id)
      .reduce((sum, i) => sum + i.quantity, 0);
    const incoming: CartItem = {
      product,
      unit_name: 'piece',
      quantity,
      unit_price: unitPrice ?? product.sale_price,
      discount_amount: discount,
      bonus_quantity: 0,
      modifier_option_ids: modifierOptionIds,
      modifiers,
      item_note: itemNote,
    };
    const incomingKey = cartLineKey(incoming);
    if (!isNegativeEligible(product.id) && totalProductQty + quantity > stock) {
      show(`${product.name}: ${t('insufficientStock')} (${stock})`, 'error');
      const proposed = cart.some((item) => cartLineKey(item) === incomingKey)
        ? cart.map((item) => cartLineKey(item) === incomingKey ? { ...item, quantity: item.quantity + quantity } : item)
        : [...cart, incoming];
      void requestRawShortagePreview(proposed, currentCartKey);
      return;
    }

    setCart((prev) => {
      // Separate barcode scans can complete together after modifier loading.
      // Recheck against queued cart changes before applying this increment.
      const currentProductQty = prev
        .filter((line) => line.product.id === product.id)
        .reduce((sum, line) => sum + line.quantity, 0);
      if (!isNegativeEligible(product.id) && currentProductQty + quantity > stock) return prev;
      const existing = prev.find((i) => cartLineKey(i) === incomingKey);
      if (existing) {
        return prev.map((i) => cartLineKey(i) === incomingKey ? { ...i, quantity: i.quantity + quantity } : i);
      }
      return [...prev, incoming];
    });
  }, [getStock, isNegativeEligible, cart, show, t, requestRawShortagePreview, currentCartKey, orderLoading, orderReadGeneration]);

  const updateQty = useCallback((lineKey: string, delta: number) => {
    const target = cart.find((i) => cartLineKey(i) === lineKey);
    if (!target) return;
    const stock = getStock(target.product.id);
    if (delta > 0) {
      const totalProductQty = cart
        .filter((i) => i.product.id === target.product.id)
        .reduce((sum, i) => sum + i.quantity, 0);
      if (!isNegativeEligible(target.product.id) && totalProductQty + delta > stock) {
        show(`${t('insufficientStock')} (${stock})`, 'error');
        const proposed = cart.map((item) => cartLineKey(item) === lineKey ? { ...item, quantity: item.quantity + delta } : item);
        void requestRawShortagePreview(proposed, currentCartKey);
        return;
      }
    }
    setCart((prev) => prev
      .map((i) => cartLineKey(i) === lineKey ? { ...i, quantity: Math.max(0, i.quantity + delta) } : i)
      .filter((i) => i.quantity > 0));
  }, [getStock, isNegativeEligible, cart, show, t, requestRawShortagePreview, currentCartKey]);

  const setQty = useCallback((lineKey: string, qty: number) => {
    const target = cart.find((i) => cartLineKey(i) === lineKey);
    if (!target) return;
    const stock = getStock(target.product.id);
    const otherQty = cart
      .filter((i) => i.product.id === target.product.id && cartLineKey(i) !== lineKey)
      .reduce((sum, i) => sum + i.quantity, 0);
    const maxForLine = isNegativeEligible(target.product.id)
      ? Number.MAX_SAFE_INTEGER
      : Math.max(0, stock - otherQty);
    if (qty > maxForLine) {
      show(`${t('insufficientStock')} (${stock})`, 'error');
      const proposed = cart.map((item) => cartLineKey(item) === lineKey ? { ...item, quantity: qty } : item);
      const clamped = cart.map((item) => cartLineKey(item) === lineKey ? { ...item, quantity: maxForLine } : item)
        .filter((item) => item.quantity > 0);
      void requestRawShortagePreview(proposed, JSON.stringify(cartToItems(clamped)));
      qty = maxForLine;
    }
    setCart((prev) => prev
      .map((i) => cartLineKey(i) === lineKey ? { ...i, quantity: Math.max(0, qty) } : i)
      .filter((i) => i.quantity > 0));
  }, [cart, getStock, isNegativeEligible, show, t, requestRawShortagePreview]);

  const removeFromCart = useCallback((lineKey: string) => setCart((prev) => prev.filter((i) => cartLineKey(i) !== lineKey)), []);
  const clearCart = useCallback(() => setCart(EMPTY_CART), []);

  const setItemDiscount = useCallback((lineKey: string, discount: number) => {
    const item = cart.find((i) => cartLineKey(i) === lineKey);
    if (!item) return;
    const lineTotal = item.quantity * item.unit_price;
    const d = computeLineDiscount(lineTotal, discount || 0);
    setCart((prev) => prev.map((i) => cartLineKey(i) === lineKey ? { ...i, discount_amount: d } : i));
  }, [cart]);

  const replaceCartLine = useCallback((lineKey: string, nextItem: CartItem) => {
    const stock = getStock(nextItem.product.id);
    const otherQty = cart
      .filter((i) => i.product.id === nextItem.product.id && cartLineKey(i) !== lineKey)
      .reduce((sum, i) => sum + i.quantity, 0);
    if (!isNegativeEligible(nextItem.product.id) && otherQty + nextItem.quantity > stock) {
      show(`${nextItem.product.name}: ${t('insufficientStock')} (${stock})`, 'error');
      const withoutOld = cart.filter((item) => cartLineKey(item) !== lineKey);
      const key = cartLineKey(nextItem);
      const proposed = withoutOld.some((item) => cartLineKey(item) === key)
        ? withoutOld.map((item) => cartLineKey(item) === key
          ? { ...item, quantity: item.quantity + nextItem.quantity, discount_amount: item.discount_amount + nextItem.discount_amount } : item)
        : [...withoutOld, nextItem];
      void requestRawShortagePreview(proposed, currentCartKey);
      return false;
    }
    setCart((prev) => {
      const withoutOld = prev.filter((i) => cartLineKey(i) !== lineKey);
      const nextKey = cartLineKey(nextItem);
      const existing = withoutOld.find((i) => cartLineKey(i) === nextKey);
      if (existing) {
        return withoutOld.map((i) => cartLineKey(i) === nextKey
          ? { ...i, quantity: i.quantity + nextItem.quantity, discount_amount: i.discount_amount + nextItem.discount_amount }
          : i);
      }
      return [...withoutOld, nextItem];
    });
    return true;
  }, [cart, getStock, isNegativeEligible, show, t, requestRawShortagePreview, currentCartKey]);

  const taxRate = effSettings?.tax_enabled ? (effSettings?.tax_rate || 0) : 0;
  const totals = useMemo(
    () => computePosTotals({
      items: cart,
      discountType,
      discountAmount,
      taxRate,
      taxEnabled: !!effSettings?.tax_enabled,
      paidAmount,
      paymentMethod,
    }),
    [cart, discountType, discountAmount, taxRate, effSettings?.tax_enabled, paidAmount, paymentMethod]
  );
  const { subtotal, discountValue, taxAmount, total, change } = totals;

  const switchOrderType = useCallback(async (ot: OrderType) => {
    if (ot === orderType) return;
    if (activeOrderNumber) {
      show(isAr ? `لا يمكن تغيير نوع طلب نشط (${activeOrderNumber})` : `Cannot change order type of active order (${activeOrderNumber})`, 'error');
      return;
    }
    if (ot === 'dine_in' && !tableId && !activeTable) {
      show(isAr ? 'اختر طاولة أولاً لطلب داخل الصالة' : 'Select a table first for dine-in orders', 'error');
      return;
    }
    if (activeTable && ot !== 'dine_in') {
      const ok = window.confirm(isAr
        ? `التبديل إلى ${t(ORDER_TYPE_KEY[ot])} سيفصل الطاولة ${activeTable.name} ويحررها. متابعة؟`
        : `Switching to ${t(ORDER_TYPE_KEY[ot])} will detach and free table ${activeTable.name}. Continue?`);
      if (!ok) return;
      const res = await api.floorPlan.setTableStatus({ p_table_id: tableId || activeTable.id, p_status: 'vacant' });
      if (res.error || !(res.data as RpcResult | null)?.success) {
        const r = res.data as RpcResult | null;
        show(r?.detail || r?.error || res.error?.message || t('error'), 'error');
        return;
      }
      setTableId(null);
      setActiveTable(null);
    }
    setOrderType(ot);
  }, [orderType, activeOrderNumber, tableId, activeTable, show, t, isAr]);

  const performDetach = useCallback(async () => {
    if (activeOrderId) {
      const res = await api.floorPlan.detachOrder({ p_order_id: activeOrderId });
      if (res.error || !(res.data as RpcResult | null)?.success) {
        const r = res.data as RpcResult | null;
        show(r?.detail || r?.error || res.error?.message || t('error'), 'error');
        return;
      }
    } else if (tableId) {
      const res = await api.floorPlan.setTableStatus({ p_table_id: tableId, p_status: 'vacant' });
      if (res.error || !(res.data as RpcResult | null)?.success) {
        const r = res.data as RpcResult | null;
        show(r?.detail || r?.error || res.error?.message || t('error'), 'error');
        return;
      }
    }
    setActiveOrderId(null);
    setActiveOrderNumber(null);
    setTableId(null);
    setActiveTable(null);
    setGuestCount(null);
  }, [activeOrderId, tableId, show, t]);

  const detachTable = useCallback(async () => {
    if (!activeTable) return;
    const ok = window.confirm(isAr
      ? `فصل الطلب عن الطاولة ${activeTable.name}؟ سيتم تحرير الطاولة.`
      : `Detach order from table ${activeTable.name}? The table will be freed.`);
    if (!ok) return;
    await performDetach();
  }, [activeTable, isAr, performDetach]);

  const detachOrder = useCallback(async () => {
    const ok = window.confirm(isAr ? 'فصل الطلب الحالي؟' : 'Detach the current order?');
    if (!ok) return;
    await performDetach();
  }, [isAr, performDetach]);

  const resumeTableOrder = useCallback((order: Order, items: OrderItem[], orderProducts: Product[], table: DiningTable) => {
    qrRevision.current = Number(order.qr_revision || 0);
    setActiveOrderId(order.id);
    setActiveOrderNumber(order.order_number);
    setOrderType(order.order_type as OrderType);
    setTableId(table.id);
    setActiveTable(table);
    setGuestCount(order.guest_count || null);
    setOrderNotes(order.notes || '');
    setCustomerId(order.customer_id || '');
    const cartItems = orderItemsToCart(items, orderProducts);
    setCart(cartItems);
  }, []);

  const applyItemsTransfer = useCallback((result: PosItemTransferResult): boolean => {
    const scope = transferScopeRef.current;
    const snapshot = result.snapshot;
    const source = snapshot?.orders.find((order) => order.id === result.source_order_id);
    if (!result.success || !snapshot || !source || scope.orderId !== source.id || scope.branchId !== source.branch_id) return false;
    setCart((current) => applyItemTransferToCart(current, result));
    const sourceTable = snapshot.tables.find((table) => table.id === source.table_id);
    if (sourceTable) setActiveTable(sourceTable);
    setDiscountAmount(Number(source.discount_amount || 0));
    setDiscountType('amount');
    setPaidAmount(0);
    setCheckoutOpen(false);
    // Authoritative kitchen send rows must replace any old session-only deltas.
    setKitchenDispatch(null);
    if (source.status !== 'open' && source.status !== 'held') {
      setActiveOrderId(null);
      setActiveOrderNumber(null);
    }
    return true;
  }, [setCart]);

  const startTableOrder = useCallback((table: DiningTable, guests = 2) => {
    setCart(EMPTY_CART);
    setActiveOrderId(null);
    setActiveOrderNumber(null);
    setOrderType('dine_in');
    setTableId(table.id);
    setActiveTable(table);
    setGuestCount(guests || table.capacity || 2);
    setOrderNotes('');
    setDiscountAmount(0);
    setPaidAmount(0);
  }, []);

  const transferOrderItemToTable = useCallback(async (lineKey: string, targetTableId: string): Promise<boolean> => {
    if (!activeOrderId || !activeTable) return false;
    const item = cart.find((entry) => cartLineKey(entry) === lineKey);
    if (!item) return false;

    try {
      const { data: orderRows, error: orderRowsError } = await supabase
        .from('order_items')
        .select('id,product_id,modifier_option_ids,notes')
        .eq('order_id', activeOrderId)
        .eq('product_id', item.product.id);
      if (orderRowsError) {
        show(orderRowsError.message, 'error');
        return false;
      }

      const matches = ((orderRows || []) as Pick<OrderItem, 'id' | 'product_id' | 'modifier_option_ids' | 'notes'>[])
        .filter((row) => orderItemLineKey(row) === lineKey);
      if (matches.length !== 1) {
        show(
          isAr
            ? 'تعذر تحديد سطر الصنف بدقة. حدّث الطلب وحاول مرة أخرى.'
            : 'Could not identify the exact order line. Refresh and try again.',
          'error',
        );
        return false;
      }

      const { data, error } = await api.pos.transferOrderItemToTable({
        p_order_id: activeOrderId,
        p_order_item_id: matches[0].id,
        p_target_table_id: targetTableId,
      });
      if (error) {
        show(error.message, 'error');
        return false;
      }

      const result = data as (RpcResult & { source_order_empty?: boolean }) | null;
      if (!result?.success) {
        const message = result?.error === 'ITEM_ALREADY_SENT'
          ? (isAr ? 'لا يمكن نقل صنف تم إرساله للمطبخ.' : 'A line already sent to kitchen cannot be moved.')
          : result?.detail || result?.error || t('error');
        show(message, 'error');
        return false;
      }

      setCart((prev) => prev.filter((entry) => cartLineKey(entry) !== lineKey));
      if (result.source_order_empty) {
        setActiveOrderId(null);
        setActiveOrderNumber(null);
        setTableId(null);
        setActiveTable(null);
        setGuestCount(null);
      }

      show(
        isAr ? `تم نقل ${item.product.name} إلى الطاولة الأخرى` : `${item.product.name} moved to the other table`,
        'success',
      );
      return true;
    } catch (err) {
      show(err instanceof Error ? err.message : (isAr ? 'تعذر نقل الصنف' : 'Could not move item'), 'error');
      return false;
    }
  }, [activeOrderId, activeTable, cart, isAr, show, t]);

  const voidSentItem = useCallback(async (lineKey: string, voidQuantity: number, reason: string): Promise<boolean> => {
    if (!activeOrderId) return false;
    try {
      const item = cart.find((i) => cartLineKey(i) === lineKey);
      if (!item) return false;
      const productId = item.product.id;

      const { data: orderRows, error: orderRowsError } = await supabase
        .from('order_items')
        .select('id,product_id,modifier_option_ids,notes')
        .eq('order_id', activeOrderId)
        .eq('product_id', productId);
      if (orderRowsError) {
        show(orderRowsError.message, 'error');
        return false;
      }
      const matchingOrderItems = ((orderRows || []) as Pick<OrderItem, 'id' | 'product_id' | 'modifier_option_ids' | 'notes'>[])
        .filter((orderItem) => orderItemLineKey(orderItem) === lineKey);
      if (matchingOrderItems.length !== 1) {
        show(
          isAr
            ? 'تعذر تحديد سطر الطلب المرسل بدقة. حدّث الطلب وحاول مرة أخرى.'
            : 'Could not identify the exact sent order line. Refresh the order and try again.',
          'error'
        );
        return false;
      }
      const orderItemId = matchingOrderItems[0].id;

      const { data, error } = await supabase.rpc('cancel_sent_order_item_exact', {
        p_order_id: activeOrderId,
        p_order_item_id: orderItemId,
        p_quantity: voidQuantity,
        p_reason: reason,
      });

      if (error) {
        show(error.message, 'error');
        return false;
      }

      const result = (data ?? {}) as RpcResult & {
        remaining_quantity?: number;
        voided_quantity?: number;
        inventory_changed?: boolean;
        request_id?: string;
        status?: string;
        action?: string;
      };

      if (!result.success) {
        if (result.error === 'MANAGER_APPROVAL_REQUIRED') {
          show(
            isAr
              ? 'تم إرسال طلب إلغاء الصنف للمدير. بعد الموافقة أعد تنفيذ الإلغاء.'
              : 'Manager approval request sent. Retry the void after approval.',
            'success'
          );
          return false;
        }
        show(result.detail || result.error || (isAr ? 'تعذر إلغاء الصنف' : 'Failed to void item'), 'error');
        return false;
      }

      const remaining = Number(result.remaining_quantity ?? Math.max(0, item.quantity - voidQuantity));
      setCart((prev) =>
        remaining <= 0
          ? prev.filter((i) => cartLineKey(i) !== lineKey)
          : prev.map((i) => cartLineKey(i) === lineKey ? { ...i, quantity: remaining } : i)
      );

      // A void changes the authoritative send lines; invalidate their original printable delta.
      setKitchenDispatch(previous => previous?.branchId === branchId && previous.orderId === activeOrderId
        ? { ...previous, summary: null, sent: previous.sent.map(i => i.order_item_id !== orderItemId ? i
          : { ...i, quantity: Math.max(0, Number(i.quantity || 0) - voidQuantity) }).filter(i => Number(i.quantity || 0) > 0) }
        : previous);

      const cancelNote = `[إلغاء مطبخ: ${voidQuantity} × ${item.product.name} - السبب: ${reason}]`;
      setOrderNotes((prev) => (prev ? `${prev}\n${cancelNote}` : cancelNote));

      if (result.inventory_changed) onInventoryChanged?.();

      show(
        isAr
          ? `تم إلغاء الصنف (${item.product.name}) وإرجاع كميته المخصومة للمخزون`
          : `Item voided and its deducted quantity was restored to inventory`,
        'success'
      );
      return true;
    } catch (err) {
      show(err instanceof Error ? err.message : 'Failed to void item', 'error');
      return false;
    }
  }, [activeOrderId, branchId, cart, isAr, onInventoryChanged, show]);

  const persistCart = useCallback(async (status: 'open' | 'held'): Promise<PersistResult> => {
    if (!branchId) { show(t('selectBranchFirst'), 'error'); return { ok: false, orderId: null, orderNumber: null }; }
    const itemRows = cartToItems(cart);
    const binding = resolveOrderBindingForSave({
      activeOrderId,
      orderType,
      tableId,
      activeTableId: activeTable?.id ?? null,
    });

    if (activeOrderId) {
      const { data, error } = await api.floorPlan.updateOrder({
        p_qr_revision: qrRevision.current,
        p_order_id: activeOrderId,
        p_order_type: binding.orderType,
        p_table_id: binding.tableId,
        p_customer_id: customerId || null,
        p_guest_count: guestCount,
        p_notes: orderNotes || null,
        p_items: itemRows,
        p_subtotal: subtotal,
        p_discount_amount: discountValue,
        p_discount_type: discountType === 'percent' ? 'percent' : 'amount',
        p_tax_amount: taxAmount,
        p_total: total,
        p_status: status,
      });
      if (error) { show(error.message.includes('QR_') ? qrError(error) : error.message, 'error'); return { ok: false, orderId: null, orderNumber: null }; }
      const r = data as RpcResult | null;
      if (!r?.success) { show(r?.detail || r?.error || t('error'), 'error'); return { ok: false, orderId: null, orderNumber: null }; }
      return { ok: true, orderId: activeOrderId, orderNumber: activeOrderNumber };
    }

    qrRevision.current = 0;
    const { data, error } = await api.floorPlan.createOrder({
      p_branch_id: branchId,
      p_order_type: binding.orderType,
      p_table_id: binding.tableId,
      p_customer_id: customerId || null,
      p_guest_count: guestCount,
      p_notes: orderNotes || null,
      p_items: itemRows,
      p_subtotal: subtotal,
      p_discount_amount: discountValue,
      p_discount_type: discountType === 'percent' ? 'percent' : 'amount',
      p_tax_amount: taxAmount,
      p_total: total,
      p_cashier_id: user?.id || null,
    });
    if (error) { show(error.message, 'error'); return { ok: false, orderId: null, orderNumber: null }; }
    const r = data as RpcResult | null;
    if (!r?.success) { show(r?.detail || r?.error || t('error'), 'error'); return { ok: false, orderId: null, orderNumber: null }; }
    return { ok: true, orderId: r.order_id || null, orderNumber: (r as RpcResult & { order_number?: string }).order_number || null };
  }, [branchId, activeOrderId, activeOrderNumber, orderType, tableId, activeTable?.id, customerId, guestCount, orderNotes, cart, subtotal, discountValue, discountType, taxAmount, total, user?.id, show, t]);

  const holdOrder = useCallback(async (): Promise<boolean> => {
    if (mutationLockRef.current || cart.length === 0 || completing || orderLoading) return false;
    if (!branchId) { show(t('selectBranchFirst'), 'error'); return false; }
    if (orderType === 'dine_in' && !tableId) {
      show(isAr ? 'اختر طاولة لطلب داخل الصالة' : 'Select a table for dine-in orders', 'error');
      return false;
    }
    mutationLockRef.current = true;
    setCompleting(true);
    try {
      if (activeOrderId) {
        const { ok } = await persistCart('held');
        if (!ok) return false;
      } else {
        const { ok, orderId: newId, orderNumber: newNum } = await persistCart('open');
        if (!ok) return false;
        if (newId) {
          const heldRes = await api.floorPlan.setOrderStatus({ p_order_id: newId, p_status: 'held' });
          setActiveOrderId(newId);
          setActiveOrderNumber(newNum);
          if (heldRes.error || !(heldRes.data as RpcResult | null)?.success) {
            show(t('orderHeld') + ': ' + (heldRes.error?.message || (heldRes.data as RpcResult | null)?.detail || (heldRes.data as RpcResult | null)?.error || ''), 'error');
            return false;
          }
        }
      }
      show(t('orderHeld'), 'success');
      return true;
    } finally {
      mutationLockRef.current = false;
      setCompleting(false);
    }
  }, [cart.length, completing, orderLoading, branchId, orderType, tableId, activeOrderId, persistCart, show, t, isAr]);

  const sendToKitchen = useCallback(async (): Promise<boolean> => {
    if (mutationLockRef.current || cart.length === 0 || completing || orderLoading || kitchenSending) return false;
    if (!branchId) { show(t('selectBranchFirst'), 'error'); return false; }
    if (orderType === 'dine_in' && !tableId) {
      show(isAr ? 'اختر طاولة لطلب داخل الصالة' : 'Select a table for dine-in orders', 'error');
      return false;
    }
    mutationLockRef.current = true;
    setKitchenSending(true);
    try {
      const { ok, orderId: targetOrderId, orderNumber: targetOrderNumber } = await persistCart('open');
      if (!ok || !targetOrderId) return false;
      if (transferScopeRef.current.branchId !== branchId || transferScopeRef.current.orderId !== activeOrderId) return false;

      // The save and kitchen send are separate requests. Keep the confirmed
      // order even if the send times out, so a retry cannot create another one.
      setActiveOrderId(targetOrderId);
      if (targetOrderNumber) setActiveOrderNumber(targetOrderNumber);

      const res = await sendOrderToKitchen({
        p_order_id: targetOrderId, p_sent_by: null, p_branch_id: branchId,
        branchName: branchName === branchId ? undefined : branchName,
        kitchenDesign: effSettings ? { width: effSettings.kitchenReceiptWidthOverride, heading: effSettings.kitchenReceiptHeading } : undefined,
      });
      if (!res.success) {
        if (res.error === 'ORDER_OPERATOR_REQUIRED') {
          show(
            isAr
              ? 'الطلب مسجل على مستخدم آخر. انقل مسؤولية الطلب إلى المستخدم الصحيح ثم أعد الإرسال للمطبخ.'
              : 'This order belongs to another operator. Transfer the order to the correct user, then send it to the kitchen again.',
            'error',
          );
        } else if (res.error === 'PERMISSION_DENIED' && (res.permission === 'pos.send_kitchen' || res.detail?.includes('pos.send_kitchen'))) {
          show(isAr ? 'لا توجد صلاحية إرسال للمطبخ لهذا المستخدم.' : 'This user does not have Send to Kitchen permission.', 'error', 'PERMISSION_DENIED');
        } else {
          show(userFacingErrorMessage({ error: res.error, detail: res.detail, permission: res.permission }, isAr ? 'ar' : 'en'), 'error', res.error);
        }
        return false;
      }
      const sentCount = res.items_sent_count || 0;
      if (sentCount > 0) {
        // Keep the confirmed delta and its dispatch result in the same branch/order snapshot.
        // A zero-new-items replay must not erase the previous printable delta.
        setKitchenDispatch({ branchId, orderId: targetOrderId, summary: res.dispatch ?? null, sent: res.sent || [] });
      }
      if (sentCount > 0) {
        onInventoryChanged?.();
        const dispatchStatus = res.dispatch?.status;
        if (res.dispatch?.outcome_unconfirmed) {
          show(isAr
            ? 'تم تسجيل إرسال المطبخ، لكن نتيجة الطباعة غير مؤكدة. راجع شاشة المطبخ والطابعة قبل إعادة الطباعة.'
            : 'Kitchen send was recorded, but printing is unconfirmed. Check the kitchen screen and printer before reprinting.', 'warning');
        } else if (res.dispatch?.stations.some((station) => station.detail === 'NATIVE_PRINT_UPGRADE_REQUIRED')) {
          showKitchenPrintError('NATIVE_PRINT_UPGRADE_REQUIRED');
        } else if (res.dispatch?.stations.length && !res.dispatch.missing_station_items
            && res.dispatch.stations.every((station) => station.detail === EXPLICIT_PRINT_REQUIRED)) {
          showKitchenPrintError(EXPLICIT_PRINT_REQUIRED);
        } else if (dispatchStatus === 'failed' || dispatchStatus === 'partial') {
          const failedStations = res.dispatch?.failed_stations?.join('، ') || (isAr ? 'محطة غير محددة' : 'Unknown station');
          const missing = Number(res.dispatch?.missing_station_items || 0);
          const suffix = missing > 0
            ? (isAr ? ` — ${missing} صنف بلا محطة` : ` — ${missing} item(s) without station`)
            : '';
          show(
            isAr
              ? `تم تسجيل إرسال المطبخ، لكن توجيه المحطات غير مكتمل: ${failedStations}${suffix}`
              : `Kitchen send was recorded, but station dispatch is incomplete: ${failedStations}${suffix}`,
            'warning',
          );
        } else {
          show(`${t('sendToKitchen')} (${sentCount})`, 'success');
        }
        if (effSettings && !res.dispatch) {
          try {
            const printed = await printPosKitchenTicket({
            branchName: branchName === branchId ? undefined : branchName,
            orderNumber: targetOrderNumber || activeOrderNumber,
            tableName: activeTable?.name || null,
            orderTypeLabel: t(ORDER_TYPE_KEY[orderType]),
            guestCount,
            orderNote: orderNotes || null,
            items: (res.sent || []).map((i) => ({ name: i.product_name || '—', qty: Number(i.quantity), unit_name: i.unit_name, note: i.notes || null })),
            s: effSettings,
            isAr,
          }, res.sent, { allowBrowserPreview: false });
            if (!printed.success) showKitchenPrintError(printed.error);
          } catch {
            showKitchenPrintError(isAr ? 'راجع الطابعة قبل التكرار.' : 'Check the printer before reprinting.');
          }
        }
      } else {
        show(
          isAr
            ? 'لم يُرسل أي صنف جديد في هذه المحاولة. لو التذكرة لم تظهر، راجع شاشة المطبخ والطابعة.'
            : 'No new items were sent on this attempt. If the ticket is missing, check the kitchen screen and printer.',
          'info',
        );
      }
      return true;
    } finally {
      mutationLockRef.current = false;
      setKitchenSending(false);
    }
  }, [cart.length, completing, orderLoading, kitchenSending, branchId, branchName, orderType, tableId, activeOrderId, activeOrderNumber, persistCart, effSettings, activeTable, guestCount, orderNotes, t, isAr, onInventoryChanged, show, showKitchenPrintError]);

  const printKitchenTicket = useCallback(async (stationCode: string) => {
    if (!effSettings || !branchId || !activeOrderId || !canPrintKitchen || manualKitchenPrintLock.current || mutationLockRef.current || orderLoading || kitchenSending || completing) return;
    if (isRunningInElectron() || portableBridge() || !kitchenDispatch || kitchenDispatch.outcome_unconfirmed ||
        !kitchenDispatch.stations.some(station => station.station_code === stationCode && station.state === 'failed' && station.detail === EXPLICIT_PRINT_REQUIRED)) return;
    const requestScope = JSON.stringify([branchId, activeOrderId, kitchenSentItems.map(item => [item.send_id, item.order_item_id, item.quantity])]);
    if (manualKitchenRequested.current.scope !== requestScope) manualKitchenRequested.current = {scope:requestScope,stations:new Set()};
    if (manualKitchenRequested.current.stations.has(stationCode)) return;
    manualKitchenPrintLock.current = true;
    try {
      const printed = await printPosKitchenTicket({
        branchName: branchName === branchId ? undefined : branchName, orderNumber: activeOrderNumber,
        tableName: activeTable?.name || null,
        orderTypeLabel: t(ORDER_TYPE_KEY[orderType]),
        guestCount, orderNote: orderNotes || null,
        items: [], s: effSettings, isAr,
      }, kitchenSentItems, { stationCode });
      if (!printed.success) { showKitchenPrintError(printed.error); return; }
      manualKitchenRequested.current.stations.add(stationCode);
      setKitchenDispatch(previous => {
        if (!previous?.summary || previous !== lastKitchenDispatch) return previous;
        const stations = previous.summary.stations.map(station => station.station_code === stationCode
          ? { ...station, state: 'browser_requested' as const, detail: undefined } : station);
        const failed_stations = stations.filter(station => station.state === 'failed').map(station => station.station_code);
        return { ...previous, summary: { ...previous.summary, stations, failed_stations,
          status: failed_stations.length || previous.summary.missing_station_items ? 'partial' : 'complete' } };
      });
      show(isAr ? 'تم فتح الطباعة لهذه المحطة. اختر الطابعة وتحقق من خروج الورقة.' : 'Printing opened for this station. Choose the printer and verify the paper.', 'info');
    } catch {
      // A thrown popup/document error can occur after submission; do not offer another copy.
      manualKitchenRequested.current.stations.add(stationCode);
      setKitchenDispatch(previous => previous?.summary && previous === lastKitchenDispatch
        ? { ...previous, summary: { ...previous.summary, outcome_unconfirmed: true } } : previous);
      showKitchenPrintError(isAr ? 'نتيجة الطباعة غير مؤكدة. راجع الطابعة قبل التكرار.' : 'Print outcome is unknown. Check the printer before reprinting.');
    } finally { manualKitchenPrintLock.current = false; }
  }, [effSettings, branchId, branchName, activeOrderId, canPrintKitchen, orderLoading, kitchenSending, completing, kitchenDispatch, lastKitchenDispatch, kitchenSentItems,
    activeOrderNumber, activeTable, orderType, guestCount, orderNotes, t, isAr, show, showKitchenPrintError]);

  const completeSale = useCallback(async (splitPayments?: readonly SplitTenderInput[]): Promise<boolean> => {
    if (orderLoading || mutationLockRef.current || cart.length === 0 || completing) return false;
    clearRawShortageAdvice();
    if (!branchId) { show(t('selectBranchFirst'), 'error'); return false; }
    const factoryDirect = allowShiftlessDirectFactorySale && !activeOrderId && !tableId && orderType === 'takeaway';
    if (!activeShift && !factoryDirect) { show(t('shiftRequired'), 'error'); return false; }
    if (effSettings?.customerReceiptLayout === 'a4_invoice' && !customerId && !hasUnresolvedCheckout()) {
      show(isAr ? 'اختر اسم العميل قبل حفظ الفاتورة.' : 'Choose a customer before saving the invoice.', 'error');
      return false;
    }
    if (paymentMethod !== 'credit' && total > 0 && paidAmount <= 0) {
      show(isAr ? 'أدخل مبلغ التحصيل قبل تأكيد البيع.' : 'Enter a payment amount before confirming the sale.', 'error');
      return false;
    }
    if (paymentMethod === 'credit') {
      const creditCustomer = customers.find((customer) =>
        customer.id === customerId
        && customer.branch_id === branchId
        && customer.customer_type === 'employee'
      );
      if (!creditCustomer) {
        show(
          isAr
            ? 'الدفع الآجل مسموح للموظفين فقط. اختر حساب عميل مصنف كموظف.'
            : 'Credit payment is allowed for employees only. Select a customer classified as Employee.',
          'error',
        );
        return false;
      }
    }
    if (orderType === 'dine_in' && !tableId) {
      show(isAr ? 'اختر طاولة لطلب داخل الصالة' : 'Select a table for dine-in orders', 'error');
      return false;
    }
    mutationLockRef.current = true;
    setCompleting(true);
    try {
      // A linked order has already crossed the authoritative kitchen boundary.
      // The server verifies that every delta was sent and reuses those effects.
      // Only a direct, unpersisted sale still needs the pre-deduction client check.
      if (!activeOrderId) {
        for (const item of cart) {
          const stock = getStock(item.product.id);
          if (!isNegativeEligible(item.product.id) && stock < item.quantity) {
            show(`${item.product.name}: ${t('insufficientStock')} (${stock})`, 'error');
            if (!splitPayments && paymentMethod !== 'instapay' && paymentMethod !== 'bank_transfer') {
              await requestRawShortagePreview(cart, currentCartKey);
            }
            return false;
          }
        }
      }

      // Retain the exact financial attempt after an ambiguous transport failure.
      // A retry must reuse its invoice, operation key, warehouse and item snapshot.
      const fingerprint = JSON.stringify({
        branchId, shiftId: activeShift?.id || null, activeOrderId, cart: cartToItems(cart),
        customerId, orderType, tableId, guestCount, paymentMethod,
        subtotal, discountValue, discountType, taxAmount, total, paidAmount, splitPayments,
      });
      if (pendingCheckoutRef.current && pendingCheckoutRef.current.fingerprint !== fingerprint) {
        show(isAr
          ? 'هناك عملية دفع سابقة غير مؤكدة. تحقق من الفاتورة قبل تغيير محتوى الطلب.'
          : 'A previous payment attempt is unresolved. Verify its invoice before changing the order.', 'error');
        return false;
      }
      const previousAttempt = pendingCheckoutRef.current;
      const attemptStorage = browserCheckoutStorage();
      const attemptStorageKey = checkoutAttemptStorageKey(user?.id || 'unknown-user', branchId);
      const retrying = !!previousAttempt || hasStoredCheckoutAttempt(attemptStorage, attemptStorageKey);
      const warehouseId = previousAttempt?.payload.p_warehouse_id ?? await fetchBranchWarehouseId(branchId, activeOrderId);
      const invoiceNumber = previousAttempt?.payload.p_invoice_number ?? await nextInvoiceNumber();
      const itemsPayload = cartToItems(cart);
      const paidAmountToUse = paymentMethod === 'credit' ? 0 : paidAmount;
      const binding = resolveOrderBindingForSave({
        activeOrderId,
        orderType,
        tableId,
        activeTableId: activeTable?.id ?? null,
      });

      let operationKey: string;
      try {
        operationKey = getOrCreateCheckoutAttempt(
          attemptStorage,
          attemptStorageKey,
          fingerprint,
          createSaleOperationKey,
        ).operationKey;
      } catch (error) {
        show(error instanceof Error && error.message === 'POS_PENDING_ATTEMPT_UNRESOLVED'
          ? (isAr ? 'هناك عملية بيع سابقة لم يتأكد حفظها. راجع الفواتير قبل تغيير الطلب أو إعادة المحاولة.' : 'A previous sale attempt is unresolved. Check invoices before changing the order or retrying.')
          : (isAr ? 'تعذر استعادة محاولة البيع السابقة بأمان. راجع الفواتير قبل المتابعة.' : 'The previous sale attempt could not be restored safely. Check invoices before continuing.'), 'error');
        return false;
      }

      const payload: ProcessSalePayload = previousAttempt?.payload ?? {
        p_client_operation_key: operationKey,
        p_invoice_number: invoiceNumber,
        p_branch_id: branchId,
        p_shift_id: activeShift?.id || null,
        p_warehouse_id: warehouseId,
        p_customer_id: customerId || null,
        p_salesperson_id: null,
        p_subtotal: subtotal,
        p_discount_amount: discountValue,
        p_discount_type: discountType === 'percent' ? 'percent' : 'amount',
        p_tax_amount: taxAmount,
        p_bonus_amount: 0,
        p_total: total,
        p_paid_amount: paidAmountToUse,
        p_payment_method: paymentMethod,
        p_status: 'completed',
        p_items: itemsPayload,
        p_order_type: binding.orderType,
        p_table_id: binding.tableId,
        p_order_id: activeOrderId,
        p_guest_count: guestCount,
      };
      pendingCheckoutRef.current = { fingerprint, payload };
      const attemptedGeneration = shortageScope.current.generation;
      const { result, error: saleError, localStockBlock } = await processSaleForOrder(payload, 'online', splitPayments, factoryDirect);
      if (result && !result.success && !retrying && checkoutRejectionConfirmsNoSale(result.error)) {
        pendingCheckoutRef.current = null;
        clearCheckoutAttempt(attemptStorage, attemptStorageKey, fingerprint, operationKey);
        if (!activeOrderId && !splitPayments && paymentMethod !== 'instapay' && paymentMethod !== 'bank_transfer' && user?.id && payload.p_warehouse_id
          && attemptedGeneration === shortageScope.current.generation
          && shortageScope.current.cartKey === currentCartKey && !hasUnresolvedCheckout()) {
          const advice = parseRawShortageAdvice(result, { ownerId: user.id, branchId, warehouseId: payload.p_warehouse_id,
            source: 'checkout_refusal', operationKey });
          if (advice) setShortageState({ advice, cartKey: currentCartKey, generation: attemptedGeneration });
        }
      }
      // Explicit local stock block is emitted only before sending the server sale.
      // Discard a new, never-sent marker, but NEVER discard a prior unresolved attempt.
      if (localStockBlock && !retrying && !activeOrderId && !splitPayments
        && paymentMethod !== 'instapay' && paymentMethod !== 'bank_transfer'
        && attemptedGeneration === shortageScope.current.generation && shortageScope.current.cartKey === currentCartKey) {
        pendingCheckoutRef.current = null;
        clearCheckoutAttempt(attemptStorage, attemptStorageKey, fingerprint, operationKey);
        if (!hasUnresolvedCheckout()) await requestRawShortagePreview(cart, currentCartKey, payload.p_warehouse_id);
      }
      if (saleError) {
        show(saleError === 'CHECK_CONNECTION_BEFORE_SETTLEMENT'
          ? (isAr ? 'الاتصال انقطع قبل إرسال محاولة التحصيل. راجع الفاتورة قبل التكرار.' : 'Connection was lost before this attempt was sent. Check the invoice before retrying.')
          : saleError, 'error');
        return false;
      }
      if (!result?.success) { show(result?.detail || result?.error || t('error'), 'error', result?.error); return false; }
      pendingCheckoutRef.current = null;
      clearCheckoutAttempt(attemptStorage, attemptStorageKey, fingerprint, operationKey);
      const saleId = result.sale_id || '';

      const confirmedInvoiceNumber = result.invoice_number || invoiceNumber;
      void logAudit('create', 'sales', saleId, { invoice: confirmedInvoiceNumber, total });

      const receiptPayload: ReceiptData = {
        invoice: confirmedInvoiceNumber,
        saleId,
        branchName,
        items: cart.map((i) => ({ name: [i.product.name, i.modifiers?.map((m) => m.name).join(' · ')].filter(Boolean).join(' — '), qty: i.quantity, price: i.unit_price, total: i.quantity * i.unit_price - i.discount_amount })),
        subtotal, discount: discountValue, tax: taxAmount, total,
        paid: paidAmountToUse, change, date: new Date().toISOString(),
        customerName: customers.find((c) => c.id === customerId)?.name || '',
        orderNumber: activeOrderNumber || undefined,
        tableName: activeTable?.name || undefined,
        orderTypeLabel: t(ORDER_TYPE_KEY[orderType]),
        guestCount: guestCount || undefined,
        operatorName: user?.full_name || user?.username || user?.email || null,
        payments: (result.payments || []).map((payment) => ({
          method: payment.payment_method,
          amount: Number(payment.amount || 0),
        })),
      };
      setDirectReceiptState({ receipt: receiptPayload, saleId, generation: receiptGeneration });
      setCheckoutOpen(false);
      setCart(EMPTY_CART);
      setDiscountAmount(0);
      setPaidAmount(0);
      setCustomerId('');
      setOrderNotes('');
      setActiveOrderId(null);
      setActiveOrderNumber(null);
      setTableId(null);
      setActiveTable(null);
      setGuestCount(null);
      show(t('saleCompleted'), 'success');

      if (effSettings?.receipt_auto_print) {
        try {
          const queued = await enqueueAutomaticReceiptPrint({
            saleId,
            branchId: branchId,
            receipt: receiptPayload,
            settings: effSettings,
            lang,
            isAr,
          });
          if (queued.error === EXPLICIT_PRINT_REQUIRED) {
            show(isAr ? 'تم البيع. للطباعة، اضغط «طباعة الإيصال».' : 'Sale completed. Use Print Receipt to print.', 'info');
          } else if (!queued.accepted) {
            show(
              isAr
                ? `تم البيع بنجاح ولكن تعذر إنشاء أمر طباعة الإيصال: ${queued.error || 'PRINT_QUEUE_FAILED'}`
                : `Sale completed, but receipt print job could not be queued: ${queued.error || 'PRINT_QUEUE_FAILED'}`,
              'error',
            );
          }
        } catch (error) {
          showReceiptPrintError(error);
        }
      }
      return true;
    } finally {
      mutationLockRef.current = false;
      setCompleting(false);
    }
  }, [orderLoading, cart, completing, branchId, branchName, activeShift, allowShiftlessDirectFactorySale, orderType, tableId, getStock, isNegativeEligible, paymentMethod, total, paidAmount, customerId, subtotal, discountValue, discountType, taxAmount, change, activeOrderId, activeOrderNumber, guestCount, customers, activeTable, effSettings, lang, isAr, show, showReceiptPrintError, t, user, hasUnresolvedCheckout, clearRawShortageAdvice, requestRawShortagePreview, currentCartKey, receiptGeneration]);

  const printReceipt = useCallback(async () => {
    if (orderLoading || mutationLockRef.current) {
      show(isAr ? 'يجب اكتمال تحميل الطلب قبل طباعة الحساب.' : 'Wait for the order to finish loading before printing.', 'error');
      return;
    }
    if (!effSettings) return;
    if (effSettings.customerReceiptLayout === 'a4_invoice' && cart.length > 0) {
      show(isAr ? 'أتم حفظ الفاتورة قبل طباعتها.' : 'Complete the invoice before printing.', 'warning');
      return;
    }
    try {
      if (cart.length > 0) {
        const persisted = await persistCart('open');
        if (!persisted.ok || !persisted.orderId) {
          show(isAr ? 'تعذر حفظ الطلب قبل الطباعة.' : 'Could not save the order before printing.', 'error');
          return;
        }

        const openOrderReceipt: ReceiptData = {
          invoice: persisted.orderNumber || activeOrderNumber || `ORDER-${Date.now()}`,
          branchName,
          items: cart.map((i) => ({
            name: [i.product.name, i.modifiers?.map((m) => m.name).join(' · ')].filter(Boolean).join(' — '),
            qty: i.quantity,
            price: i.unit_price,
            total: i.quantity * i.unit_price - i.discount_amount,
          })),
          subtotal,
          discount: discountValue,
          tax: taxAmount,
          total,
          paid: 0,
          change: 0,
          date: new Date().toISOString(),
          customerName: customers.find((c) => c.id === customerId)?.name || '',
          orderNumber: persisted.orderNumber || activeOrderNumber || undefined,
          tableName: activeTable?.name || undefined,
          orderTypeLabel: t(ORDER_TYPE_KEY[orderType]),
          guestCount: guestCount || undefined,
          operatorName: user?.full_name || user?.username || user?.email || null,
          isOpenOrder: true,
        };
        if (supportsDesktopQueue() || !isCloudPrintConfiguredForBranch(branchId)) {
          const result = await printOpenReceiptLocally(openOrderReceipt, effSettings, lang, isAr, { branchId: branchId || '', orderId: activeOrderId || '' });
          if (!result.success) {
            show(receiptPrintFailureMessage(result.error, isAr), 'warning');
          }
          return;
        }
        const text = buildReceiptThermalText(openOrderReceipt, effSettings, lang, isAr);
        const template = buildReceiptFixedTemplate(openOrderReceipt, effSettings, lang, isAr);
        const queued = await enqueueCloudOpenOrderPrint({
          orderId: persisted.orderId,
          payload: {
            text,
            template,
            paperWidthMm: template.paperWidthMm,
            copies: 1,
          },
          idempotencyKey: `open-check:${persisted.orderId}:${Date.now()}`,
        });
        if (!queued.accepted) {
          show(
            isAr
              ? `تعذر إرسال الطباعة إلى محطة الكاشير: ${queued.error || 'PRINT_QUEUE_FAILED'}`
              : `Could not queue printing to the cashier station: ${queued.error || 'PRINT_QUEUE_FAILED'}`,
            'error',
          );
          return;
        }
        show(isAr ? 'تم إرسال الحساب إلى محطة طباعة الكاشير.' : 'Open check queued to the cashier print station.', 'success');
        return;
      }
      if (!lastReceipt) return;
      const html = await buildReceiptHtml(lastReceipt, effSettings, lang, isAr);
      if (receiptScope.current.generation !== receiptGeneration) return;
      const result = await sendAuthorizedCustomerReceipt(html, customerReceiptWidthMm(effSettings));
      if (!result.success) show(receiptPrintFailureMessage(result.error, isAr), 'warning');
    } catch (error) {
      showReceiptPrintError(error);
    }
  }, [cart, lastReceipt, effSettings, activeOrderNumber, branchId, branchName, subtotal, discountValue, taxAmount, total, customers, customerId, activeTable, orderType, guestCount, user, t, lang, isAr, showReceiptPrintError, persistCart, show, orderLoading, receiptGeneration, receiptScope]);

  const closeReceipt = useCallback(() => {
    setDirectReceiptState(current => current?.generation === receiptGeneration ? { ...current, saleId: null } : current);
  }, [receiptGeneration]);

  const resetWorkspace = useCallback(() => {
    qrRevision.current = 0;
    setCart(EMPTY_CART);
    setCustomerId('');
    setOrderNotes('');
    setDiscountAmount(0);
    setPaidAmount(0);
    setOrderType('takeaway');
    setTableId(null);
    setGuestCount(null);
    setActiveOrderId(null);
    setActiveOrderNumber(null);
    setActiveTable(null);
    setCheckoutOpen(false);
    setKitchenDispatch(null);
  }, []);

  return {
    cart: orderLoading ? EMPTY_CART : cart,
    customerId, setCustomerId,
    orderNotes, setOrderNotes,
    paymentMethod, setPaymentMethod: setPaymentMethodSafe,
    discountAmount, setDiscountAmount,
    discountType, setDiscountType,
    paidAmount, setPaidAmount,
    orderType, setOrderType,
    tableId, setTableId,
    guestCount, setGuestCount,
    activeOrderId: orderLoading ? null : activeOrderId,
    activeOrderNumber: orderLoading ? null : activeOrderNumber,
    activeTable: orderLoading ? null : activeTable,
    checkoutOpen, setCheckoutOpen,
    completing, orderLoading, orderLoadError, retryOrderLoad, kitchenSending, kitchenSentItems, kitchenDispatch, manualKitchenStations,
    mutationLockRef, hasUnresolvedCheckout, rawShortageAdvice, clearRawShortageAdvice,
    qrRevision,
    lastReceipt, receiptSaleId, closeReceipt,
    subtotal, discountValue, taxAmount, total, change,
    effCurrency,
    addToCart, updateQty, setQty, removeFromCart, clearCart, setItemDiscount, replaceCartLine,
    switchOrderType, holdOrder, sendToKitchen, printKitchenTicket, completeSale, printReceipt,
    detachTable, detachOrder, resetWorkspace,
    resumeTableOrder, startTableOrder, transferOrderItemToTable, applyItemsTransfer, voidSentItem,
  };
}

export type UsePosOrder = ReturnType<typeof usePosOrder>;
