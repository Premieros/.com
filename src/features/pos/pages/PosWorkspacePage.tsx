import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ShoppingCart, Printer, Barcode as BarcodeIcon, Grid2X2, ListOrdered, Utensils } from 'lucide-react';
import { useNavigate, useLocation, useParams } from 'react-router-dom';
import { supabase } from '@/api';
import * as api from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useAuth } from '@/context/AuthContext';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { userFacingErrorMessage } from '@/lib/userFacingError';
import { useActiveBranchId } from '@/lib/activeBranch';
import { useOffline } from '@/context/OfflineContext';
import { offlinePosManager } from '../services/offlinePos';
import { Modal } from '@/components/Modal';
import { Logo } from '@/components/Logo';
import { formatCurrency } from '@/lib/format';
import { mergeEffectiveSettings, useSettings } from '@/context/SettingsContext';
import { useBranches } from '@/hooks/useBranches';
import { useToast } from '@/components/Toast';
import { useOperationalGuard, PrerequisiteAlertBanner, PREREQUISITE_STEPS } from '@/core/guard';
import { applyPosCatalogChanges, clearPosCatalogSnapshot, getPosCatalogSnapshot, savePosCatalogSnapshot } from '../services/posCatalogChanges';
import { installPosCatalogRefresh, resolvePosCatalogRefresh } from '../services/posCatalogRefresh';
import type { Product, Customer, Settings, Branch, Category, RpcResult, Order, CartItem, DiningTable } from '@/lib/types';
import { usePosOrder } from '../hooks/usePosOrder';
import { useScopedDiningAreas } from '../hooks/useScopedDiningAreas';
import { useScopedActiveShift, useScopedShiftModalIntent } from '../hooks/useScopedActiveShift';
import { fetchBranchWarehouseId } from '../services/payment';
import { useActiveOrders } from '../hooks/useActiveOrders';
import { usePosPermissions } from '../hooks/usePosPermissions';
import { usePosKeyboard } from '../hooks/usePosKeyboard';
import { cartLineKey, orderItemLineKey } from '../utils/cart';
import { needsKitchenDispatchBeforeSettlement } from '../utils/unsentCheckoutGuard';
import { resolveCartClearAction } from '../utils/clearCartPolicy';
import { OrderStartWizard, type StartStep, type StartOrderOptions } from '../components/start/OrderStartWizard';
import { ProductBrowser } from '../components/catalog/ProductBrowser';
import { ProductConfigModal } from '../components/catalog/ProductConfigModal';
import { CustomerQuickModal } from '../components/customers/CustomerQuickModal';
import { TableSelectModal } from '../components/tables/TableSelectModal';
import { ShiftModal } from '../components/shift/ShiftModal';
import { PosTopBar, type PosPanelId } from '../components/topbar/PosTopBar';
import { ActiveOrdersDrawer, type ActiveCategory } from '../components/orders/ActiveOrdersDrawer';
import { TablesPanel } from '../components/tables/TablesPanel';
import { KitchenPanel } from '../components/kitchen/KitchenPanel';
import { CurrentOrderPanel } from '../components/order/CurrentOrderPanel';
import { PaymentPanel } from '../components/checkout/PaymentPanel';
import { ReceiptSettlementSummary } from '../components/checkout/ReceiptSettlementSummary';
import { PosTablesSidebar } from '../components/tables/PosTablesSidebar';
import { PosOrderHeaderBar } from '../components/order/PosOrderHeaderBar';
import { TransferOrderModal } from '../components/tables/TransferOrderModal';
import { orderOperatorName } from '../utils/operatorName';
import { VoidItemModal } from '../components/order/VoidItemModal';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { resolvePosBusinessSurface } from '../businessSurface';
import { useCan } from '@/lib/permissions';
import { ManualPaymentApprovalsModal } from '../components/checkout/ManualPaymentApprovalsModal';
import { openRawShortagePurchaseWindow } from '@/features/trade/services/rawShortagePurchaseDraft';
import { QrInbox } from '@/features/qr/QrInbox';

const EMPTY_POS_STOCK_MAP: Record<string, number> = {};

interface WorkspaceState {
  tableId?: string | null;
  branchId?: string | null;
  guestCount?: number | null;
  pay?: number | null;
  startStep?: StartStep | null;
}

export function PosWorkspacePage() {
  const { orderId: orderIdParam } = useParams<{ orderId?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { t, lang } = useLanguage();
  const isAr = lang === 'ar';
  const { user, session } = useAuth();
  const branchFilter = useBranchFilter();
  const [, setActiveBranchId] = useActiveBranchId();
  const { settings: sharedSettings, branchSettingsMap } = useSettings();
  const { branches: sharedBranches } = useBranches();
  const { show } = useToast();
  const perms = usePosPermissions();
  const can = useCan();
  const canReviewManualPayments = can('approvals.review');
  const { runtime } = useOrganizationModules();
  const posSurface = useMemo(() => resolvePosBusinessSurface(runtime), [runtime]);
  const {
    guardPos,
    startGuidance,
  } = useOperationalGuard();

  const initState = useMemo<WorkspaceState>(() => (location.state || {}) as WorkspaceState, [location.state]);
  const { cachePosData, loadCachedPosData } = useOffline();
  const [reloadKey, setReloadKey] = useState(0);
  const clearOrderInFlightRef = useRef(false);
  const [clearingOrder, setClearingOrder] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [offlineSettings, setOfflineSettings] = useState<Settings | null>(null);
  const [offlineBranches, setOfflineBranches] = useState<Branch[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [discountShortcutToken, setDiscountShortcutToken] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [loadWarning, setLoadWarning] = useState('');
  const [panel, setPanel] = useState<PosPanelId>(null);
  const [ordersCategory, setOrdersCategory] = useState<ActiveCategory>('all');
  const [mobileOrderOpen, setMobileOrderOpen] = useState(false);
  const [startStep, setStartStep] = useState<StartStep | null>(initState.startStep ?? null);
  const [preselectedTableId, setPreselectedTableId] = useState<string | null>(initState.tableId || null);

  // Quick Modals State
  const [configProduct, setConfigProduct] = useState<Product | null>(null);
  const [configItem, setConfigItem] = useState<CartItem | null>(null);
  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [tableModalOpen, setTableModalOpen] = useState(false);
  const [saleStarted, setSaleStarted] = useState(false);
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [transferOrder, setTransferOrder] = useState<Order | null>(null);
  const [transferSourceTable, setTransferSourceTable] = useState<DiningTable | null>(null);
  const [voidModalOpen, setVoidModalOpen] = useState(false);
  const [manualPaymentApprovalsOpen, setManualPaymentApprovalsOpen] = useState(false);
  const [voidItem, setVoidItem] = useState<CartItem | null>(null);
  const [voidSentQty, setVoidSentQty] = useState(1);

  const barcodeRef = useRef<HTMLDivElement>(null);
  const focusBarcodeInput = useCallback(() => {
    const inputs = barcodeRef.current?.querySelectorAll<HTMLInputElement>('[data-pos-barcode-input]');
    const visibleInput = Array.from(inputs ?? []).find(input => input.getClientRects().length > 0);
    visibleInput?.focus();
    visibleInput?.select();
  }, []);
  const payConsumed = useRef(false);
  const effectiveBranch = branchFilter || user?.branch_id || '';
  const floorActor = session?.user.id && session.user.id !== user?.id ? null : user?.id;
  const { areas: diningAreas, loading: diningAreasLoading, error: diningAreasError, refresh: refreshDiningAreas } = useScopedDiningAreas(floorActor, effectiveBranch);
  const settings = sharedSettings || offlineSettings;
  const branches = sharedBranches.length > 0 ? sharedBranches : offlineBranches;
  const effSettings: Settings | null = settings ? mergeEffectiveSettings(settings, effectiveBranch ? branchSettingsMap[effectiveBranch] : null) : null;

  const { activeShift, shiftChecked, shiftStatusError, refresh: reloadShift } = useScopedActiveShift(
    floorActor, effectiveBranch, posSurface.requiresShift, session?.access_token ?? null,
  );

  const shiftModalIntent = useScopedShiftModalIntent(floorActor, effectiveBranch, session?.access_token ?? null, activeShift?.id, shiftChecked && perms.canCloseShift);
  const shiftModalOpen = shiftModalIntent.isOpen;
  const verifiedCheckoutShift = shiftChecked && (!posSurface.requiresShift || !!activeShift);

  // POS catalog is intentionally stock-agnostic. Kitchen send is the
  // authoritative inventory deduction point and may drive raw stock negative.
  // Do not preflight product/recipe stock from the workspace.
  const currentBranchName = branches.find((b) => b.id === effectiveBranch)?.name || effectiveBranch;
  const [liveStockMap, setLiveStockMap] = useState<Record<string, number>>(EMPTY_POS_STOCK_MAP);

  const refreshLiveStockMap = useCallback(async () => {
    if (!effectiveBranch) return;
    try {
      // Prefer the authoritative signed, warehouse-scoped stock read.
      // Branch-aggregated IndexedDB entries must never represent warehouse stock.
      const warehouseId = await fetchBranchWarehouseId(effectiveBranch, orderIdParam || null);
      if (!warehouseId) {
        // Never display aggregate branch stock as if it belonged to this
        // warehouse, even while offline. An unknown warehouse is unknown.
        setLiveStockMap({});
        return;
      }
      const live: Record<string, number> = {};
      const manufactured: Record<string, number> = {};
      let online = true;
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabase.from('v_current_stock_position')
          .select('item_type,item_id,quantity')
          .eq('branch_id', effectiveBranch)
          .in('item_type', ['product', 'manufactured'])
          .eq('warehouse_id', warehouseId)
          .range(offset, offset + 999);
        if (error) { online = false; break; }
        const batch = data || [];
        for (const entry of batch) {
          const target = entry.item_type === 'manufactured' ? manufactured : live;
          target[entry.item_id] = (target[entry.item_id] || 0) + Number(entry.quantity || 0);
        }
        if (batch.length < 1000) break;
      }
      if (online && products.length > 0) {
        // A product that consumes manufactured groups can be sold up to the
        // tightest linked group balance, without consuming its raw ingredients twice.
        const links: Array<{ product_id: string; unit_id: string; quantity: number }> = [];
        const productIds = products.map(p => p.id);
        for (let start = 0; start < productIds.length; start += 200) {
          const { data, error } = await supabase.from('product_unit_links')
            .select('product_id,unit_id,quantity').in('product_id', productIds.slice(start, start + 200));
          if (error) { online = false; break; }
          links.push(...(data || []));
        }
        if (online) {
          const limits: Record<string, number> = {};
          for (const link of links) {
            const required = Number(link.quantity);
            if (!(required > 0) || manufactured[link.unit_id] === undefined) continue;
            const possible = Math.max(0, Math.floor(manufactured[link.unit_id] / required));
            limits[link.product_id] = limits[link.product_id] === undefined ? possible : Math.min(limits[link.product_id], possible);
          }
          Object.assign(live, limits);
        }
      }
      if (online) {
        setLiveStockMap(live);
      } else {
        // The server read failed. A branch-wide cache could include another
        // warehouse and must not be displayed as stock for this POS.
        setLiveStockMap({});
      }
    } catch {
      // A transport or permission failure is not proof of warehouse stock.
      setLiveStockMap({});
    }
  }, [effectiveBranch, orderIdParam, products]);

  useEffect(() => {
    void refreshLiveStockMap();
  }, [refreshLiveStockMap, effectiveBranch]);

  const pos = usePosOrder({
    branchId: effectiveBranch,
    branchName: currentBranchName,
    orderId: orderIdParam || null,
    customers,
    effSettings,
    activeShift,
    allowShiftlessDirectFactorySale: posSurface.workflow === 'manufacturing' && !posSurface.requiresShift && runtime.capabilities.has('wholesale_sales'),
    products,
    stockMap: liveStockMap,
    onInventoryChanged: () => { void refreshLiveStockMap(); },
  });
  const canModifyCurrentOrder = !pos.orderLoading && (pos.activeOrderId ? perms.canEditOrder : perms.canCreateOrder);

  useEffect(() => {
    if (pos.receiptSaleId) {
      setMobileOrderOpen(false);
      void refreshLiveStockMap();
    }
  }, [pos.receiptSaleId, refreshLiveStockMap]);

  const live = useActiveOrders(effectiveBranch);

  const [shortagePurchaseOpening, setShortagePurchaseOpening] = useState(false);
  const shortagePurchaseLock = useRef(false);
  const canOpenShortagePurchase = can('purchases.view') && can('purchases.manage');
  const liveShortagePurchase = useRef({ advice: pos.rawShortageAdvice, allowed: canOpenShortagePurchase, hasUnresolved: pos.hasUnresolvedCheckout });
  liveShortagePurchase.current = { advice: pos.rawShortageAdvice, allowed: canOpenShortagePurchase, hasUnresolved: pos.hasUnresolvedCheckout };
  const openShortagePurchase = async () => {
    const advice = liveShortagePurchase.current.advice;
    if (!advice || !liveShortagePurchase.current.allowed || liveShortagePurchase.current.hasUnresolved() || shortagePurchaseLock.current) return;
    shortagePurchaseLock.current = true;
    setShortagePurchaseOpening(true);
    try {
      const accepted = await openRawShortagePurchaseWindow(advice, () =>
        liveShortagePurchase.current.advice === advice && liveShortagePurchase.current.allowed && !liveShortagePurchase.current.hasUnresolved());
      if (accepted) {
        if (liveShortagePurchase.current.advice === advice) pos.clearRawShortageAdvice();
        show(isAr ? 'تم تجهيز مسودة المشتريات. اختر المورد والأسعار ثم احفظها بنفسك؛ السلة لم تتغير.' : 'Purchase draft is ready. Select a supplier and prices, then save it yourself; the cart is unchanged.', 'info');
      } else {
        show(isAr ? 'تعذر فتح مسودة المشتريات. راجع صلاحية المشتريات والفرع أو السماح بالنوافذ، ثم حاول مرة أخرى؛ السلة لم تتغير.' : 'Could not open the purchase draft. Check purchasing access, branch or popup settings and try again; the cart is unchanged.', 'warning');
      }
    } finally {
      shortagePurchaseLock.current = false;
      setShortagePurchaseOpening(false);
    }
  };

  const scannerBlocked = panel || pos.checkoutOpen || mobileOrderOpen || configProduct || configItem || customerModalOpen || tableModalOpen || shiftModalOpen || voidModalOpen || transferModalOpen || manualPaymentApprovalsOpen;
  const barcodeScope = effectiveBranch && !scannerBlocked
    ? `${user?.id || ''}:${effectiveBranch}:${pos.activeOrderId || 'new'}:${pos.orderType}`
    : null;
  useEffect(() => {
    if (!effSettings?.pos_barcode_autofocus || !barcodeScope) return;
    const timer = setTimeout(focusBarcodeInput, 60);
    return () => clearTimeout(timer);
  }, [effSettings?.pos_barcode_autofocus, barcodeScope, focusBarcodeInput]);

  const { orders, tables, counts, ordersByTable, itemsByOrder, kitchenSendsByOrder, sentOrderItemIds, tableById } = live;
  const customerById = useMemo(() => Object.fromEntries(customers.map((c) => [c.id, c])), [customers]);
  const productNames = useMemo(() => Object.fromEntries(products.map((p) => [p.id, isAr ? p.name : p.name_en || p.name])), [products, isAr]);
  const kitchenOrders = useMemo(() => orders.filter((o) => (kitchenSendsByOrder[o.id]?.length || 0) > 0).length, [orders, kitchenSendsByOrder]);
  const activeOrderCreatedAt = useMemo(() => orders.find((o) => o.id === pos.activeOrderId)?.created_at || null, [orders, pos.activeOrderId]);
  const activeOrderOperatorName = useMemo(() => {
    if (!pos.activeOrderId) return user?.full_name || user?.username || user?.email || null;
    const activeOrder = orders.find((order) => order.id === pos.activeOrderId);
    return activeOrder ? orderOperatorName(activeOrder) : null;
  }, [orders, pos.activeOrderId, user]);
  const orderItemsForActive = useMemo(() => (pos.activeOrderId ? itemsByOrder[pos.activeOrderId] || [] : []), [pos.activeOrderId, itemsByOrder]);
  const kitchenSendsForActive = useMemo(() => {
    const realtime = pos.activeOrderId ? kitchenSendsByOrder[pos.activeOrderId] || [] : [];
    if (realtime.length > 0 || !pos.activeOrderId || pos.kitchenSentItems.length === 0) return realtime;

    // A successful send_to_kitchen RPC is already server-confirmed. Keep a
    // session-local fallback until Realtime delivers the same rows so Pay/Print
    // become available immediately after the first successful kitchen send.
    return pos.kitchenSentItems.map((item, index) => ({
      id: item.send_id || `session-send-${index}`,
      branch_id: effectiveBranch,
      order_id: pos.activeOrderId as string,
      order_item_id: item.order_item_id || `session-order-item-${index}`,
      sent_at: new Date().toISOString(),
      sent_by: user?.id || null,
      sent_quantity: Number(item.quantity || 0),
    }));
  }, [pos.activeOrderId, pos.kitchenSentItems, kitchenSendsByOrder, effectiveBranch, user?.id]);

  const hasUnsentItems = useMemo(() => {
    if (pos.cart.length === 0) return false;
    return pos.cart.some((cItem) => {
      const lineKey = cartLineKey(cItem);
      const orderItem = orderItemsForActive.find((oi) => orderItemLineKey(oi) === lineKey);
      if (!orderItem) return true;
      const send = kitchenSendsForActive.find((row) => row.order_item_id === orderItem.id);
      return Number(send?.sent_quantity || 0) < cItem.quantity;
    });
  }, [pos.cart, kitchenSendsForActive, orderItemsForActive]);

  // A cashier-side guard provides immediate feedback. The corresponding
  // transaction-locked server guard is still required before production use.
  const blockUnsentOpenOrder = useCallback((): boolean => {
    if (!needsKitchenDispatchBeforeSettlement(pos.activeOrderId, hasUnsentItems)) return false;
    show(
      isAr
        ? 'أرسل جميع الأصناف للمطبخ أو احذف غير المرسل قبل الدفع أو طباعة الحساب.'
        : 'Send all items to the kitchen or remove unsent items before payment or printing.',
      'error',
    );
    return true;
  }, [pos.activeOrderId, hasUnsentItems, isAr, show]);

  const handlePay = useCallback(() => {
    if (!perms.canPay || !shiftChecked || pos.orderLoading || pos.cart.length === 0) return;
    if (blockUnsentOpenOrder()) return;
    if ((posSurface.customerRequired || effSettings?.customerReceiptLayout === 'a4_invoice') && !pos.customerId) {
      setCustomerModalOpen(true);
      show(
        isAr ? `اختر ${posSurface.customerLabel.ar} قبل إتمام ${posSurface.transactionLabel.ar}.` : `Select a ${posSurface.customerLabel.en} before completing this ${posSurface.transactionLabel.en.toLowerCase()}.`,
        'error',
      );
      return;
    }
    const allowed = guardPos({
      productsCount: products.length,
      activeShiftId: posSurface.requiresShift ? activeShift?.id || null : undefined,
      formData: { cart: pos.cart, orderType: pos.orderType },
    });
    if (!allowed) return;
    pos.setPaymentMethod('cash');
    pos.setPaidAmount(pos.total);
    pos.setCheckoutOpen(true);
    setMobileOrderOpen(true);
  }, [perms.canPay, shiftChecked, pos, guardPos, products.length, activeShift?.id, posSurface, effSettings?.customerReceiptLayout, show, isAr, blockUnsentOpenOrder]);

  // Keyboard Shortcuts Hook
  usePosKeyboard({
    onFocusSearch: () => { if (barcodeScope) focusBarcodeInput(); },
    onHoldOrder: () => {
      if (perms.canHoldOrder && pos.cart.length > 0 && !pos.orderLoading) void pos.holdOrder();
    },
    onTriggerDiscount: () => {
      if (perms.canDiscount && pos.cart.length > 0) {
        setDiscountShortcutToken((value) => value + 1);
        setMobileOrderOpen(true);
      }
    },
    onProceedToPay: handlePay,
    onPrintReceipt: () => {
      if (perms.canPrint && pos.lastReceipt && pos.cart.length === 0) void pos.printReceipt();
    },
    onEscape: () => {
      if (configProduct) setConfigProduct(null);
      else if (configItem) setConfigItem(null);
      else if (customerModalOpen) setCustomerModalOpen(false);
      else if (tableModalOpen) setTableModalOpen(false);
      else if (shiftModalOpen) shiftModalIntent.close();
      else if (panel) setPanel(null);
      else if (pos.checkoutOpen) pos.setCheckoutOpen(false);
      else if (mobileOrderOpen) setMobileOrderOpen(false);
    },
    enabled: !pos.orderLoading,
  });

  const {
    checkoutOpen,
    orderLoading,
    activeOrderId,
    cart,
  } = pos;

  useEffect(() => {
    if (!posSurface.showRestaurantOrderControls || orderIdParam) {
      setStartStep(null);
      return;
    }
    if (initState.tableId) {
      setPreselectedTableId(initState.tableId);
      setStartStep('table');
    } else if (initState.startStep) {
      setPreselectedTableId(null);
      setStartStep(initState.startStep);
    } else setStartStep(null);
  }, [orderIdParam, initState.tableId, initState.startStep, posSurface.showRestaurantOrderControls]);

  useEffect(() => {
    payConsumed.current = false;
  }, [orderIdParam, initState.pay]);

  useEffect(() => {
    if (!perms.canPay || payConsumed.current || !initState.pay || !shiftChecked || checkoutOpen || orderLoading || !activeOrderId || cart.length === 0) return;
    payConsumed.current = true;
    handlePay();
  }, [perms.canPay, initState.pay, shiftChecked, checkoutOpen, orderLoading, activeOrderId, cart.length, handlePay]);

  useEffect(() => {
    let cancelled = false;
    async function loadData() {
      setLoading(true);
      setLoadError('');
      setLoadWarning('');
      try {
        const fixedBranch = effectiveBranch;
        let serverCatalogReceived = false;
        setProducts([]);
        setCategories([]);
        setCustomers([]);
        
        // Hydrate branch-scoped cache immediately, even while online, so resumed orders
        // can render the product catalog without waiting for the network round-trip.
        const cachedCatalog = offlinePosManager.getCatalogCache(fixedBranch || 'default');
        if (cachedCatalog?.products.length && !cancelled) {
          setProducts(cachedCatalog.products);
          setCategories(cachedCatalog.categories);
          setLoading(false);
        }
        const cacheRead = loadCachedPosData(fixedBranch || undefined).then(cachedData => {
          if (!cancelled && !serverCatalogReceived && cachedData.products.length > 0) {
            setProducts(cachedData.products);
            setCategories(cachedData.categories);
            setCustomers(cachedData.customers);
            if (cachedData.settings) setOfflineSettings(cachedData.settings);
            if (cachedData.branches.length > 0) setOfflineBranches(cachedData.branches);
            setLoading(false);
          }
          return cachedData;
        }).catch(() => null);

        // If navigator is offline, the hydrated cache is the terminal source.
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          const cachedData = await cacheRead;
          if (cachedCatalog?.products.length || cachedData?.products.length) { void refreshDiningAreas('name'); return; }
        }

        let cusq = supabase.from('customers').select('*');
        let catq = supabase.from('categories').select('*');
        if (fixedBranch) {
          cusq = cusq.eq('branch_id', fixedBranch);
          catq = catq.eq('branch_id', fixedBranch);
        }
        const loadCatalog = async () => {
          const products: Product[] = [];
          let pageSize = 120;
          while (!cancelled) {
            let query = supabase.from('products').select('*').eq('is_active', true);
            if (fixedBranch) query = query.eq('branch_id', fixedBranch);
            const { data, error } = await query.order('name').order('id')
              .range(products.length, products.length + pageSize - 1);
            if (error) return { data: null, error };
            const page = (data || []) as Product[];
            products.push(...page);
            if (cancelled) break;
            if (!serverCatalogReceived) {
              serverCatalogReceived = true;
              setProducts(products.slice());
              setLoading(false);
            }
            if (page.length < pageSize) break;
            pageSize = 500;
          }
          return { data: products, error: null };
        };
        const known = user?.id && fixedBranch ? getPosCatalogSnapshot(user.id, fixedBranch) : null;
        const readCatalog = async () => {
          const changeResult = user?.id && fixedBranch ? await api.catalog.getPosCatalogChanges({
            p_branch_id: fixedBranch, p_after_revision: known?.revision ?? null,
          }).catch(() => null) : null;
          const delta = typeof changeResult?.data?.revision === 'string' ? changeResult.data : null;
          if (known && delta && !delta.full_snapshot && Array.isArray(delta.changes)) {
            serverCatalogReceived = true;
            const next = applyPosCatalogChanges(known, delta);
            return { products: { data: next.products, error: null }, categories: { data: next.categories, error: null }, revision: next.revision, changed: delta.changes.length > 0 };
          }
          if (cancelled) return null;
          const [products, categories] = await Promise.all([loadCatalog(), catq.order('name')]);
          let revision: string | null = null;
          if (!cancelled && user?.id && fixedBranch && delta && !products.error && !categories.error) {
            // Do not assign a revision to pages fetched while the catalog changed.
            const after = await api.catalog.getPosCatalogChanges({
              p_branch_id: fixedBranch, p_after_revision: delta.revision,
            }).catch(() => null);
            if (after?.data?.revision === delta.revision) revision = delta.revision;
          }
          return { products, categories, revision, changed: true };
        };
        const [catalogRes, cRes, aRes] = await Promise.allSettled([
          readCatalog(),
          cusq.order('name'),
          refreshDiningAreas('name'),
        ]);
        if (cancelled) return;
        const catalogResult = catalogRes.status === 'fulfilled' ? catalogRes.value : null;

        let productLoadError: unknown = null;
        const secondaryErrors: unknown[] = [];
        let loadedProds: Product[] = [];
        let loadedCats: Category[] = [];
        let loadedCusts: Customer[] = [];
        const loadedSettings: Settings | null = sharedSettings;
        const loadedBranches: Branch[] = sharedBranches;

        if (catalogRes.status === 'rejected') productLoadError = catalogRes.reason;
        else if (catalogResult?.products.error) productLoadError = catalogResult.products.error;
        else if (catalogResult) {
          loadedProds = (catalogResult.products.data as Product[]) || [];
          setProducts(loadedProds);
        }

        if (cRes.status === 'rejected') secondaryErrors.push(cRes.reason);
        else if (cRes.value.error) secondaryErrors.push(cRes.value.error);
        else {
          loadedCusts = (cRes.value.data as Customer[]) || [];
          setCustomers(loadedCusts);
        }

        if (catalogResult?.categories.error) secondaryErrors.push(catalogResult.categories.error);
        else if (catalogResult) {
          loadedCats = (catalogResult.categories.data as Category[]) || [];
          setCategories(loadedCats);
        }

        if (aRes.status === 'rejected') secondaryErrors.push(aRes.reason);
        else if (aRes.value.error) secondaryErrors.push(aRes.value.error);

        if (secondaryErrors.length > 0) {
          setLoadWarning(
            isAr
              ? 'تم تحميل نقطة البيع، لكن تعذر تحديث بعض البيانات الثانوية. يمكنك مواصلة العمل، ثم إعادة المحاولة لتحديث البيانات.'
              : 'POS loaded, but some secondary data could not be refreshed. You can continue working and retry to refresh it.',
          );
        }

        if (user?.id && fixedBranch && catalogResult?.revision) {
          savePosCatalogSnapshot(user.id, fixedBranch, {
            revision: catalogResult.revision, products: loadedProds, categories: loadedCats,
          });
        }
        // Replace the offline copy after changes, including removal of the last product.
        if (catalogResult?.changed && !productLoadError && !catalogResult.categories.error) {
          offlinePosManager.saveCatalogCache(fixedBranch || 'default', loadedProds, loadedCats);
          void cachePosData({
            branchId: fixedBranch || 'default',
            products: loadedProds,
            categories: loadedCats,
            customers: loadedCusts,
            settings: loadedSettings,
            branches: loadedBranches,
          });
        }

        // Only a product-catalog failure can block POS after offline fallback.
        // Secondary customer/settings/branch/category failures degrade gracefully.
        if (productLoadError) {
          const offlineData = await loadCachedPosData(fixedBranch || undefined);
          const catalogFallback = offlinePosManager.getCatalogCache(fixedBranch || 'default');
          const fallbackProds = offlineData.products.length > 0 ? offlineData.products : catalogFallback?.products || [];
          const fallbackCats = offlineData.categories.length > 0 ? offlineData.categories : catalogFallback?.categories || [];

          if (cancelled) return;
          if (fallbackProds.length > 0) {
            setProducts(fallbackProds);
            setCategories(fallbackCats);
            if (offlineData.customers.length > 0) setCustomers(offlineData.customers);
            if (offlineData.settings) setOfflineSettings(offlineData.settings);
            if (productLoadError) {
              setLoadWarning(
                isAr
                  ? 'تعذر تحديث كتالوج المنتجات من الخادم، وتم تشغيل آخر نسخة محفوظة بأمان.'
                  : 'The product catalog could not refresh from the server, so the last safe cached version is in use.',
              );
            }
          } else if (productLoadError) {
            setLoadError(userFacingErrorMessage(productLoadError, isAr ? 'ar' : 'en'));
          }
        }
      } catch (err: unknown) {
        // Try offline fallback on exception
        try {
          const offlineData = await loadCachedPosData(effectiveBranch || undefined);
          const catalogFallback = offlinePosManager.getCatalogCache(effectiveBranch || 'default');
          const fallbackProds = offlineData.products.length > 0 ? offlineData.products : catalogFallback?.products || [];
          const fallbackCats = offlineData.categories.length > 0 ? offlineData.categories : catalogFallback?.categories || [];
          if (fallbackProds.length > 0) {
            if (!cancelled) {
              setProducts(fallbackProds);
              setCategories(fallbackCats);
              if (offlineData.customers.length > 0) setCustomers(offlineData.customers);
              if (offlineData.settings) setOfflineSettings(offlineData.settings);
            }
            return;
          }
        } catch {
          // ignore
        }
        if (!cancelled) setLoadError(userFacingErrorMessage(err, isAr ? 'ar' : 'en'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    const initialLoad = loadData();
    const actor = user?.id;
    const branch = effectiveBranch;
    const stopCatalogRefresh = actor && branch ? installPosCatalogRefresh(branch, async force => {
      await initialLoad;
      if (cancelled || !navigator.onLine) return;
      const next = await resolvePosCatalogRefresh({
        previous: getPosCatalogSnapshot(actor, branch),
        forceWhenUnavailable: force,
        async readDelta(revision) {
          if (cancelled) return null;
          const result = await api.catalog.getPosCatalogChanges({ p_branch_id: branch, p_after_revision: revision });
          return !result.error && typeof result.data?.revision === 'string' ? result.data : null;
        },
        async readFull() {
          const products: Product[] = [];
          const pageSize = 500;
          const categoriesRequest = supabase.from('categories').select('*').eq('branch_id', branch).order('name');
          const readProducts = async () => {
            while (!cancelled) {
              const result = await supabase.from('products').select('*').eq('branch_id', branch).eq('is_active', true)
                .order('name').order('id').range(products.length, products.length + pageSize - 1);
              if (result.error) return null;
              const page = (result.data || []) as Product[];
              products.push(...page);
              if (page.length < pageSize) return products;
            }
            return null;
          };
          const [rows, categoriesResult] = await Promise.all([readProducts(), categoriesRequest]);
          return rows && !categoriesResult.error ? { products: rows, categories: (categoriesResult.data || []) as Category[] } : null;
        },
      });
      if (cancelled || !next) return;
      // An already-open order/cart must not be reset to refresh its catalog.
      setProducts(next.products);
      setCategories(next.categories);
      if (next.revision !== null) savePosCatalogSnapshot(actor, branch, { ...next, revision: next.revision });
      else clearPosCatalogSnapshot(actor, branch);
      offlinePosManager.saveCatalogCache(branch, next.products, next.categories);
      await cachePosData({ branchId: branch, products: next.products, categories: next.categories });
    }) : undefined;
    return () => {
      cancelled = true;
      stopCatalogRefresh?.();
    };
  }, [effectiveBranch, user?.id, reloadKey, cachePosData, loadCachedPosData, sharedSettings, sharedBranches, isAr, refreshDiningAreas]);

  useEffect(() => {
    if (!effectiveBranch || !floorActor) return undefined;

    const refreshAreas = () => refreshDiningAreas('sort_then_name');

    const channel = supabase
      .channel(`pos-dining-areas-${effectiveBranch}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'dining_areas', filter: `branch_id=eq.${effectiveBranch}` },
        () => { void refreshAreas(); },
      )
      .subscribe();

    return () => { void supabase.removeChannel(channel); };
  }, [effectiveBranch, floorActor, refreshDiningAreas]);


  const openOrderWorkspace = (orderId: string, opts: { pay?: boolean } = {}) => {
    if (pos.completing || pos.kitchenSending) return;
    if (pos.activeOrderId === orderId) {
      if (opts.pay && perms.canPay) handlePay();
      setPanel(null);
      setMobileOrderOpen(false);
      return;
    }
    // Protect unsaved draft cart when switching orders
    if (!pos.activeOrderId && pos.cart.length > 0) {
      const ok = window.confirm(
        isAr
          ? 'توجد أصناف غير محفوظة في السلة الحالية. الانتقال إلى طلب آخر سيؤدي إلى تفريغ السلة غير المحفوظة. هل تريد المتابعة؟'
          : 'There are unsaved items in your current cart. Switching to another order will discard the unsaved cart. Continue?'
      );
      if (!ok) return;
    }
    setPanel(null);
    navigate(`/pos/${orderId}`, { state: { branchId: effectiveBranch, ...(opts.pay ? { pay: 1 } : {}) } });
  };

  const startOrderAtTable = (tableId: string) => {
    if (live.loading || live.error) return;
    if (pos.completing || pos.kitchenSending) return;
    if (!perms.canCreateOrder) return;
    if (pos.activeOrderId || pos.cart.length > 0) {
      const ok = window.confirm(isAr ? 'سيتم إغلاق الطلب الحالي محلياً وبدء طلب جديد على الطاولة. متابعة؟' : 'The current workspace order will be cleared. Continue?');
      if (!ok) return;
      pos.resetWorkspace();
    }
    setStartStep('table');
    setPreselectedTableId(tableId);
    setPanel(null);
    setMobileOrderOpen(false);
  };

  const handleStartOrder = (opts: StartOrderOptions) => {
    if (opts.orderType === 'dine_in' && (live.loading || live.error)) return;
    if (pos.completing || pos.kitchenSending) return;
    if (!perms.canCreateOrder) return;
    pos.resetWorkspace();
    setSaleStarted(true);
    pos.setOrderType(opts.orderType);
    if (opts.tableId) pos.setTableId(opts.tableId);
    pos.setGuestCount(opts.guestCount ?? null);
    if (opts.customerId) pos.setCustomerId(opts.customerId);
    pos.setOrderNotes(opts.notes || '');
    setStartStep(null);
    setPreselectedTableId(null);
    setPanel(null);
    setMobileOrderOpen(false);
  };

  const handleWizardResume = (order: Order, pay = false) => {
    setStartStep(null);
    setPreselectedTableId(null);
    setPanel(null);
    setMobileOrderOpen(false);
    openOrderWorkspace(order.id, pay ? { pay: true } : {});
  };

  const handleCancelOrder = async (orderId: string): Promise<boolean> => {
    if (clearOrderInFlightRef.current || !perms.canCancelOrder) return false;
    const entered = window.prompt(
      isAr ? 'اكتب سبب إلغاء الطلب (مطلوب):' : 'Enter the cancellation reason (required):',
      '',
    );
    if (entered === null) return false;
    const reason = entered.trim();
    if (reason.length < 3) {
      show(isAr ? 'اكتب سببًا واضحًا للإلغاء (3 أحرف على الأقل).' : 'Enter a clear cancellation reason (at least 3 characters).', 'error');
      return false;
    }
    clearOrderInFlightRef.current = true;
    setClearingOrder(true);
    try {
      const { data, error } = await api.floorPlan.setOrderStatus({
        p_order_id: orderId,
        p_status: 'cancelled',
        p_notes: reason,
      });
      if (error) {
        show(userFacingErrorMessage(error, isAr ? 'ar' : 'en'), 'error');
        return false;
      }
      if (!(data as RpcResult | null)?.success) {
        const response = data as RpcResult | null;
        const message = response?.error === 'SENT_ORDER_CANCEL_REQUIRES_CONTROLLED_VOID'
          ? (isAr
            ? 'يوجد صنف أُرسل للمطبخ. استخدم إلغاء الصنف المرسل (Void) أولًا، ثم ألغِ الطلب لتحرير الطاولة.'
            : 'This order has kitchen-sent items. Void those items through the controlled flow before cancelling the order and releasing the table.')
          : userFacingErrorMessage(response ?? t('error'), isAr ? 'ar' : 'en');
        show(message, 'error');
        return false;
      }
      show(t('cancelOrder'), 'success');
      setPanel(null);
      setReloadKey((value) => value + 1);
      if (pos.activeOrderId === orderId) {
        pos.resetWorkspace();
        if (orderIdParam) navigate('/pos', { replace: true });
      }
      return true;
    } catch (error) {
      show(userFacingErrorMessage(error, isAr ? 'ar' : 'en'), 'error');
      return false;
    } finally {
      clearOrderInFlightRef.current = false;
      setClearingOrder(false);
    }
  };

  const handleClearCart = async () => {
    if (pos.completing || pos.kitchenSending || pos.orderLoading || clearingOrder) return;
    const action = resolveCartClearAction(pos.activeOrderId, perms.canCancelOrder);
    if (action === 'permission-denied') {
      show(isAr ? 'إلغاء الطلب المحفوظ يحتاج صلاحية إلغاء الطلبات.' : 'Cancelling this saved order requires the cancel-order permission.', 'error');
      return;
    }
    if (action === 'clear-local') {
      if (!window.confirm(isAr ? 'تفريغ السلة غير المحفوظة؟' : 'Clear this unsaved cart?')) return;
      // A table selection without a saved order must also be detached locally.
      if (pos.tableId || pos.activeTable) pos.resetWorkspace();
      else pos.clearCart();
      return;
    }
    // Never hide a saved table order by clearing only React state.
    // The audited server RPC updates the order and releases the table.
    await handleCancelOrder(pos.activeOrderId!);
  };

  const handleBranchChange = (v: string) => {
    if (pos.completing || pos.kitchenSending) return;
    if (v !== effectiveBranch && (pos.cart.length > 0 || pos.activeOrderId)) {
      const ok = window.confirm(isAr ? 'تبديل الفرع سيمسح السلة الحالية. متابعة؟' : 'Switching branch will clear the current cart. Continue?');
      if (!ok) return;
    }
    setActiveBranchId(v);
    setSaleStarted(false);
    setMobileOrderOpen(false);
    pos.resetWorkspace();
  };

  if (loading) {
    return (
      <div role="status" aria-label={isAr ? 'جارٍ تحميل شاشة البيع' : 'Loading point of sale'} className="min-h-screen bg-ui-page p-4">
        <div aria-hidden="true" className="mb-4 h-14 rounded-xl border border-ui-border bg-ui-surface" />
        <div aria-hidden="true" className="grid gap-4 motion-safe:animate-pulse lg:grid-cols-[2fr_1fr]">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {Array.from({ length: 6 }, (_, index) => <div key={index} className="h-24 rounded-xl border border-ui-border bg-ui-surface" />)}
          </div>
          <div className="h-48 rounded-xl border border-ui-border bg-ui-surface" />
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="h-screen flex items-center justify-center bg-ui-page">
        <div className="text-center max-w-md px-4">
          <div className="flex justify-center mb-4">
            <Logo variant="mark" size={56} tone="auto" />
          </div>
          <div className="w-16 h-16 rounded-full bg-ui-danger/20 border border-ui-danger/30 flex items-center justify-center mx-auto mb-4">
            <ShoppingCart className="w-8 h-8 text-ui-danger" />
          </div>
          <p className="text-lg font-semibold text-ui-text mb-2">{isAr ? 'خطأ في تحميل البيانات' : 'Error Loading Data'}</p>
          <p className="text-sm text-ui-muted mb-4 whitespace-pre-line">{loadError}</p>
          <button
            onClick={() => setReloadKey((k) => k + 1)}
            className="px-6 py-2.5 rounded-xl bg-ui-primary hover:bg-ui-primary-hover text-ui-primary-fg font-bold transition-colors"
          >
            {isAr ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </div>
      </div>
    );
  }

  // While opening a saved check, do not expose the previous/new cart,
  // checkout, catalog actions or misleading zero totals. An error remains
  // a blocked saved-order workspace until an explicit retry or navigation.
  if (orderIdParam && pos.orderLoading) {
    return (
      <div className="min-h-screen bg-ui-page p-4">
        <div data-testid="pos-top-action-bar" className="rounded-xl border border-ui-border bg-ui-surface p-4">
          {pos.orderLoadError ? (
            <>
              <p role="alert" data-testid="pos-order-load-error" className="font-semibold text-ui-danger">{isAr ? 'تعذر تحميل الطلب المحفوظ. لم يتم فتح طلب جديد.' : 'Could not load the saved order. No new order was opened.'}</p>
              <button type="button" onClick={pos.retryOrderLoad} className="mt-3 rounded-lg bg-ui-primary px-4 py-2 font-bold text-ui-primary-fg">{isAr ? 'إعادة تحميل الطلب' : 'Retry order'}</button>
            </>
          ) : (
            <p role="status" data-testid="pos-order-loading" className="font-semibold text-ui-text">{isAr ? 'جارٍ تحميل الطلب المحفوظ…' : 'Loading saved order…'}</p>
          )}
          <button type="button" onClick={() => navigate('/pos', { replace: true })} className="mt-3 ms-3 rounded-lg border border-ui-border px-4 py-2 text-ui-text">{isAr ? 'العودة للطلبات' : 'Back to orders'}</button>
        </div>
      </div>
    );
  }

  const isCheckout = pos.checkoutOpen;
  const activeTableId = pos.tableId || pos.activeTable?.id || null;
  const showTablesLanding = posSurface.showTables && !saleStarted && !activeTableId
    && !orderIdParam && !pos.activeOrderId && !pos.cart.length && !isCheckout;

  const handleSidebarSelectTable = (table: DiningTable) => {
    if (live.loading || live.error) return;
    const tableOrders = ordersByTable[table.id] || [];
    if (tableOrders.length > 0) {
      const ord = tableOrders[0];
      openOrderWorkspace(ord.id);
    } else {
      if (pos.activeOrderId || pos.cart.length > 0) {
        const ok = window.confirm(
          isAr
            ? `سيتم إغلاق مساحة العمل الحالية وبدء طلب جديد على طاولة (${table.name}). متابعة؟`
            : `Switch to start a new order on Table (${table.name})? Current cart will be cleared.`
        );
        if (!ok) return;
      }
      pos.startTableOrder(table);
      if (orderIdParam) navigate('/pos');
    }
  };

  const handleConfirmVoid = async (lineKey: string, voidQuantity: number, reason: string) => {
    await pos.voidSentItem(lineKey, voidQuantity, reason);
  };

  const rightPanel = isCheckout ? (
    <PaymentPanel
      branchId={effectiveBranch}
      currentBranchName={currentBranchName}
      manualTransferEnabled={effSettings?.manual_transfer_enabled === true}
      instapayHandle={effSettings?.instapay_handle ?? null}
      bankTransferDetails={effSettings?.bank_transfer_details ?? null}
      orderType={pos.orderType}
      activeTable={pos.activeTable}
      activeOrderNumber={pos.activeOrderNumber}
      activeOrderId={pos.activeOrderId}
      guestCount={pos.guestCount}
      onGuestCountChange={pos.setGuestCount}
      customerId={pos.customerId}
      customers={customers}
      onCustomerChange={pos.setCustomerId}
      discountType={pos.discountType}
      discountAmount={pos.discountAmount}
      onDiscountTypeChange={pos.setDiscountType}
      onDiscountAmountChange={pos.setDiscountAmount}
      paymentMethod={pos.paymentMethod}
      onPaymentMethodChange={pos.setPaymentMethod}
      paidAmount={pos.paidAmount}
      onPaidAmountChange={pos.setPaidAmount}
      subtotal={pos.subtotal}
      discountValue={pos.discountValue}
      taxAmount={pos.taxAmount}
      deliveryFee={pos.deliveryFee}
      total={pos.total}
      change={pos.change}
      completing={pos.completing}
      canComplete={perms.canPay && !!effectiveBranch && verifiedCheckoutShift}
      canEditOrder={perms.canEditOrder}
      canDirectDiscount={perms.canDiscount}
      onComplete={(splitPayments) => { if (perms.canPay && effectiveBranch && verifiedCheckoutShift && !blockUnsentOpenOrder()) void pos.completeSale(splitPayments); }}
      onBack={() => { pos.setCheckoutOpen(false); setMobileOrderOpen(true); }}
      currency={pos.effCurrency}
      cart={pos.cart}
      checkoutItems={pos.checkoutItems}
      orderNotes={pos.orderNotes}
    />
  ) : (
    <CurrentOrderPanel
      surface={posSurface}
      cart={pos.cart}
      currency={pos.effCurrency}
      subtotal={pos.subtotal}
      discountValue={pos.discountValue}
      discountType={pos.discountType}
      discountAmount={pos.discountAmount}
      taxRate={effSettings?.tax_enabled ? effSettings.tax_rate || 0 : 0}
      taxAmount={pos.taxAmount}
      total={pos.total}
      completing={pos.completing}
      orderLoading={pos.orderLoading}
      kitchenSending={pos.kitchenSending}
      orderType={pos.orderType}
      activeOrderNumber={pos.activeOrderNumber}
      activeOrderId={pos.activeOrderId}
      activeTable={pos.activeTable}
      guestCount={pos.guestCount}
      customerId={pos.customerId}
      customerById={customerById}
      orderNotes={pos.orderNotes}
      activeOrderCreatedAt={activeOrderCreatedAt}
      orderItems={orderItemsForActive}
      sentOrderItemIds={sentOrderItemIds}
      sessionSent={pos.kitchenSentItems}
      canDiscount={perms.canDiscount}
      canDeleteItem={canModifyCurrentOrder}
      discountShortcutToken={discountShortcutToken}
      onSwitchOrderType={(ot) => void pos.switchOrderType(ot)}
      onGuestCountChange={pos.setGuestCount}
      onDiscountTypeChange={pos.setDiscountType}
      onDiscountAmountChange={pos.setDiscountAmount}
      onUpdateQty={(lineKey, delta) => {
        const last = pos.cart.length === 1 && cartLineKey(pos.cart[0]) === lineKey && pos.cart[0].quantity + delta <= 0;
        if (last && pos.activeOrderId) { void handleClearCart(); return; }
        pos.updateQty(lineKey, delta);
      }}
      onSetQty={pos.setQty}
      onItemsTransferred={(result) => {
        pos.applyItemsTransfer(result);
        if (result.snapshot) live.applyTransferSnapshot(result.snapshot);
      }}
      onRemove={pos.removeFromCart}
      onClear={() => void handleClearCart()}
      onSetItemDiscount={pos.setItemDiscount}
      onHold={() => void pos.holdOrder()}
      onSendKitchen={() => void pos.sendToKitchen()}
      onPrint={() => { if (!blockUnsentOpenOrder()) void pos.printReceipt(); }}
      onPay={handlePay}
      onAddItem={() => {
        setPanel(null);
        setMobileOrderOpen(false);
        requestAnimationFrame(focusBarcodeInput);
      }}
      onConfigureItem={(item) => setConfigItem(item)}
      onOpenCustomerModal={() => setCustomerModalOpen(true)}
      onOpenTableModal={() => setTableModalOpen(true)}
      perms={{
        ...perms,
        canEditOrder: canModifyCurrentOrder,
        canSendKitchen: posSurface.showKitchen && perms.canSendKitchen,
        canViewKitchen: posSurface.showKitchen && perms.canViewKitchen,
        canPrintKitchen: posSurface.showKitchen && perms.canPrintKitchen,
        canTransferOrder: posSurface.showTables && perms.canTransferOrder,
        canSplitOrder: posSurface.showTables && perms.canSplitOrder,
      }}
      clearingOrder={clearingOrder}
      onVoidItem={(item, sentQty) => {
        setVoidItem(item);
        setVoidSentQty(sentQty);
        setVoidModalOpen(true);
      }}
    />
  );

  return (
    <div data-testid="pos-workspace" className="flex h-[100dvh] flex-col overflow-hidden bg-ui-page text-ui-text">
      <PosTopBar
        customerOrders={<QrInbox key={effectiveBranch} branchId={effectiveBranch} lang={lang} header workspaceOrderId={pos.activeOrderId} workspaceTableId={pos.tableId || pos.activeTable?.id} navigationBlocked={pos.cart.length > 0 || pos.orderLoading || pos.checkoutOpen} />}
        surface={posSurface}
        panel={panel}
        onPanel={(p) => {
          setStartStep(null);
          if (p === 'orders') setOrdersCategory('all');
          setPanel(p);
        }}
        counts={{
          activeOrders: counts.active,
          occupiedTables: tables.filter((tb) => tb.status === 'occupied').length,
          kitchenOrders,
          heldOrders: counts.held,
          deliveryOrders: counts.delivery,
          takeawayOrders: counts.takeaway,
        }}
        branchId={effectiveBranch}
        branches={branches}
        canChangeBranch={perms.canChangeBranch}
        onBranchChange={handleBranchChange}
        shiftChecked={shiftChecked}
        activeShift={activeShift}
        onOpenShiftModal={shiftModalIntent.open}
        onNewOrder={() => {
          pos.resetWorkspace();
          pos.setOrderType('takeaway');
          setSaleStarted(false);
          setStartStep(null);
          setPreselectedTableId(null);
          setPanel(null);
          setMobileOrderOpen(false);
          if (orderIdParam) navigate('/pos');
        }}
        onExit={() => navigate('/dashboard')}
        canReviewManualPayments={canReviewManualPayments}
        onReviewManualPayments={() => setManualPaymentApprovalsOpen(true)}
      />

      {shiftStatusError ? (
        <div role="alert" data-testid="pos-shift-status-error" className="flex items-center justify-between gap-2 border-b border-ui-warning/30 bg-ui-warning/10 px-3 py-2 text-xs text-ui-text">
          <span className="min-w-0">{isAr ? 'تعذر التحقق من حالة الوردية. لم يتأكد وجود وردية مفتوحة أو مغلقة.' : 'Could not verify the shift status. No open or closed shift has been confirmed.'}</span>
          <button type="button" onClick={() => void reloadShift()} className="shrink-0 rounded-lg border border-ui-warning/40 bg-ui-surface px-3 py-2 font-semibold">
            {isAr ? 'إعادة التحقق' : 'Retry shift check'}
          </button>
        </div>
      ) : !shiftChecked && (showTablesLanding || isCheckout) ? (
        <p role="status" className="border-b border-ui-border bg-ui-page-alt px-3 py-2 text-xs text-ui-muted">{isAr ? 'جارٍ التحقق من حالة الوردية…' : 'Checking shift status…'}</p>
      ) : null}

      {loadWarning && (
        <div data-testid="pos-load-warning" className="flex items-center justify-between gap-3 border-b border-ui-warning/30 bg-ui-warning/10 px-3 py-2 text-xs font-bold text-ui-text">
          <span className="min-w-0 break-words">{loadWarning}</span>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="shrink-0 rounded-lg border border-ui-warning/40 bg-ui-surface px-2.5 py-1.5 text-[11px] font-black text-ui-text"
          >
            {isAr ? 'تحديث' : 'Retry'}
          </button>
        </div>
      )}

      {pos.rawShortageAdvice && (
        <div data-testid="pos-raw-shortage-advice" role="status" className="flex flex-wrap items-center gap-2 border-b border-ui-warning/30 bg-ui-warning/10 px-3 py-2 text-sm text-ui-text">
          <p className="min-w-0 flex-1">
            {pos.rawShortageAdvice.source === 'before_send'
              ? (isAr ? `لم يُرسل طلب البيع. توجد ${pos.rawShortageAdvice.lines.length} خامات ناقصة حسب رصيد المخزن.` : `No sale was sent. ${pos.rawShortageAdvice.lines.length} raw materials are short in the warehouse.`)
              : (isAr ? `رُفض البيع بسبب نقص ${pos.rawShortageAdvice.lines.length} خامات، ولم تُسجل الفاتورة.` : `The sale was rejected due to ${pos.rawShortageAdvice.lines.length} raw shortages; no invoice was recorded.`)}
            {!canOpenShortagePurchase && (isAr ? ' اطلب من مسؤول المشتريات استكمالها.' : ' Ask the purchasing manager to replenish them.')}
          </p>
          {canOpenShortagePurchase && <button type="button" data-testid="pos-open-shortage-purchase" disabled={shortagePurchaseOpening || pos.completing}
            onClick={() => void openShortagePurchase()} className="rounded-lg bg-ui-primary px-3 py-2 font-semibold text-ui-primary-fg disabled:opacity-50">
            {shortagePurchaseOpening ? (isAr ? 'جارٍ فتح المسودة…' : 'Opening draft…') : (isAr ? 'فتح مسودة مشتريات' : 'Open purchase draft')}
          </button>}
          <button type="button" onClick={pos.clearRawShortageAdvice} className="rounded-lg border border-ui-border px-2 py-2 text-xs">
            {isAr ? 'إغلاق' : 'Dismiss'}
          </button>
        </div>
      )}

      {!showTablesLanding && products.length === 0 && !loading && (
        <div className="p-3 bg-ui-surface border-b border-ui-border">
          <PrerequisiteAlertBanner
            step={PREREQUISITE_STEPS.create_product}
            onAction={() =>
              startGuidance(
                PREREQUISITE_STEPS.create_product,
                'pos_checkout',
                location.pathname,
                { cart: pos.cart, orderType: pos.orderType },
                'شاشة نقطة البيع POS',
                'POS Workspace'
              )
            }
          />
        </div>
      )}

      {posSurface.showTables && diningAreasLoading && effectiveBranch && <p role="status" className="px-3 py-1 text-xs text-ui-muted">{isAr ? 'جارٍ تحميل صالات الفرع…' : 'Loading branch dining areas…'}</p>}
      {posSurface.showTables && !!diningAreasError && <div role="alert" className="flex items-center gap-2 px-3 py-1 text-xs text-ui-danger">
        {isAr ? 'تعذر تحميل صالات الفرع.' : 'Could not load branch dining areas.'}
        <button type="button" className="underline" onClick={() => void refreshDiningAreas('name')}>{isAr ? 'إعادة المحاولة' : 'Retry'}</button>
      </div>}

      {/* Main Split-Screen Workspace */}
      <div data-testid="pos-main-workspace" className="flex min-h-0 flex-1 overflow-hidden">
        {/* Restaurant operations are only mounted for table-service businesses. */}
        {showTablesLanding ? (
        <div data-testid="pos-tables-landing-shell" className="flex h-full min-w-0 flex-1">
          <PosTablesSidebar
            branchId={effectiveBranch}
            snapshotLoading={live.loading}
            snapshotError={live.error}
            onRetrySnapshot={() => void live.refresh()}
            tables={tables}
            areas={diningAreas}
            ordersByTable={ordersByTable}
            itemsByOrder={itemsByOrder}
            kitchenSendsByOrder={kitchenSendsByOrder}
            currency={pos.effCurrency}
            onSelectTable={handleSidebarSelectTable}
            onSelectOrder={(selectedOrder) => openOrderWorkspace(selectedOrder.id)}
            onTransferOrder={(ord, tb) => {
              setTransferOrder(ord);
              setTransferSourceTable(tb);
              setTransferModalOpen(true);
            }}
            orderCounts={{
              dine_in: counts.dineIn,
              takeaway: counts.takeaway, delivery: counts.delivery,
              drive_thru: counts.driveThru,
            }}
            onBrowseOrderType={type => {
              const category = { dine_in: 'tables', takeaway: 'quick', delivery: 'delivery', drive_thru: 'cars' } as const;
              setStartStep(null);
              setOrdersCategory(category[type]);
              setPanel('orders');
            }}
            onStartQuick={perms.canCreateOrder ? () => handleStartOrder({ orderType: 'takeaway' }) : undefined}
            onStartDelivery={perms.canCreateOrder ? () => {
              setStartStep('delivery');
              setPreselectedTableId(null);
              setPanel(null);
              setMobileOrderOpen(false);
            } : undefined}
            onStartDriveThru={perms.canCreateOrder ? () => {
              setStartStep('car');
              setPreselectedTableId(null);
              setPanel(null);
              setMobileOrderOpen(false);
            } : undefined}
            onOpenActiveOrders={() => {
              setStartStep(null);
              setPreselectedTableId(null);
              setOrdersCategory('all');
              setPanel('orders');
              setMobileOrderOpen(false);
            }}
          />
        </div>
        ) : (<>

        {/* Center: business-specific catalog and sale workspace */}
        <div data-testid="pos-catalog-shell" className="flex min-h-0 min-w-0 flex-1 flex-col bg-ui-page">
          {posSurface.showRestaurantOrderControls ? (
          <PosOrderHeaderBar
            branchName={branches.find((branch) => branch.id === effectiveBranch)?.name}
            orderNumber={pos.activeOrderNumber}
            orderId={pos.activeOrderId}
            activeTable={pos.activeTable}
            orderType={pos.orderType}
            itemsCount={pos.cart.reduce((s, it) => s + it.quantity, 0)}
            canPrintReceipt={pos.cart.length > 0 || !!pos.lastReceipt}
            canModifyOrder={canModifyCurrentOrder}
            total={pos.total}
            currency={pos.effCurrency}
            createdAt={activeOrderCreatedAt}
            kitchenSends={kitchenSendsForActive}
            kitchenSending={pos.kitchenSending}
            completing={pos.completing}
            hasUnsentItems={hasUnsentItems}
            kitchenDispatch={pos.kitchenDispatch}
            manualKitchenStations={posSurface.showKitchen ? pos.manualKitchenStations : []}
            onPrintKitchenStation={(station) => void pos.printKitchenTicket(station)}
            customerName={pos.customerId ? customerById[pos.customerId]?.name || null : null}
            operatorName={activeOrderOperatorName}
            onOpenTransferModal={() => {
              if (pos.activeTable && pos.activeOrderId) {
                const currentOrd =
                  orders.find((o) => o.id === pos.activeOrderId) ||
                  ({
                    id: pos.activeOrderId,
                    order_number: pos.activeOrderNumber || '000',
                    table_id: pos.activeTable.id,
                    total: pos.total,
                    created_at: new Date().toISOString(),
                  } as Order);
                setTransferOrder(currentOrd);
                setTransferSourceTable(pos.activeTable);
                setTransferModalOpen(true);
              }
            }}
            onOpenCustomer={() => setCustomerModalOpen(true)}
            onHoldOrder={() => void pos.holdOrder()}
            onSendKitchen={() => void pos.sendToKitchen()}
            onPrint={() => { if (!blockUnsentOpenOrder()) void pos.printReceipt(); }}
            onPay={handlePay}
          />
          ) : (
            <div data-testid="pos-business-sale-header" className="border-b border-ui-border bg-ui-surface px-4 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-black text-ui-accent">{isAr ? posSurface.title.ar : posSurface.title.en}</p>
                  <h1 className="truncate text-lg font-black text-ui-text">{isAr ? posSurface.newSaleLabel.ar : posSurface.newSaleLabel.en}</h1>
                  <p className="mt-0.5 truncate text-[11px] font-bold text-ui-muted">{isAr ? posSurface.subtitle.ar : posSurface.subtitle.en}</p>
                </div>
                {posSurface.customerEmphasis && (
                  <button
                    type="button"
                    data-testid="pos-business-customer-action"
                    onClick={() => setCustomerModalOpen(true)}
                    className="rounded-xl border border-ui-primary/30 bg-ui-primary-soft px-3 py-2 text-xs font-black text-ui-accent"
                  >
                    {pos.customerId
                      ? customerById[pos.customerId]?.name || (isAr ? posSurface.customerLabel.ar : posSurface.customerLabel.en)
                      : (isAr ? `اختر ${posSurface.customerLabel.ar}` : `Select ${posSurface.customerLabel.en}`)}
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="flex-1 min-h-0">
            <ProductBrowser
              branchId={effectiveBranch || null}
              userId={user?.id || null}
              enableStationNavigation={posSurface.workflow === 'restaurant_service' && posSurface.showKitchen}
              products={products}
              stockMap={liveStockMap}
              showAvailableStock={effSettings?.allow_negative_stock === false}
              categories={categories}
              search={search}
              selectedCategory={selectedCategory}
              currency={pos.effCurrency}
              hasBranch={!!effectiveBranch}
              canModifyOrder={canModifyCurrentOrder}
              shiftChecked={shiftChecked}
              shiftStatusError={shiftStatusError}
              shiftOpen={!!activeShift || !posSurface.requiresShift}
              onSearch={setSearch}
              onSelectCategory={setSelectedCategory}
              onAddToCart={pos.addToCart}
              onConfigureProduct={posSurface.showRestaurantOrderControls ? (p) => setConfigProduct(p) : undefined}
              barcodeScope={barcodeScope}
              barcodeCaptureEnabled={effSettings?.pos_barcode_autofocus === true}
              inputRef={barcodeRef}
            />
          </div>
        </div>

        {/* One responsive order panel: desktop sidebar, mobile bottom sheet. */}
        <div
          data-testid="pos-mobile-order-sheet"
          className={`${mobileOrderOpen || isCheckout
            ? 'fixed inset-0 z-[60] flex items-end justify-center bg-black/45 backdrop-blur-[1px]'
            : 'hidden'
          } lg:static lg:z-auto lg:flex lg:w-[380px] lg:flex-shrink-0 lg:items-stretch lg:justify-stretch lg:bg-transparent lg:backdrop-blur-none xl:w-[410px] 2xl:w-[440px]`}
        >
          <button
            type="button"
            className="absolute inset-0 lg:hidden"
            aria-label={isAr ? 'إغلاق الطلب' : 'Close order'}
            onClick={() => {
              if (isCheckout) pos.setCheckoutOpen(false);
              setMobileOrderOpen(false);
            }}
          />
          <section
            data-testid="pos-mobile-order-sheet-panel"
            className="relative flex h-full max-h-[100dvh] w-full sm:h-[min(94dvh,820px)] sm:max-h-[94dvh] flex-col overflow-hidden rounded-t-3xl border-t border-ui-border bg-ui-surface shadow-2xl lg:h-full lg:max-h-none lg:rounded-none lg:border-s lg:border-t-0 lg:shadow-ui-md"
          >
            <div className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-ui-border bg-ui-surface/95 px-3 backdrop-blur lg:hidden">
              <button
                data-testid="pos-mobile-order-close"
                type="button"
                onClick={() => {
                  if (isCheckout) pos.setCheckoutOpen(false);
                  setMobileOrderOpen(false);
                }}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-ui-border bg-ui-page-alt text-ui-text"
                aria-label={isAr ? 'رجوع للمنتجات' : 'Back to products'}
              >
                <Grid2X2 className="h-5 w-5" />
              </button>
              <div className="min-w-0 flex-1 text-center">
                <p className="truncate text-sm font-black text-ui-text">
                  {isCheckout ? (isAr ? 'الدفع' : 'Checkout') : (isAr ? posSurface.currentSaleLabel.ar : posSurface.currentSaleLabel.en)}
                </p>
                <p className="truncate text-[11px] font-bold text-ui-muted">
                  {pos.activeOrderNumber ? `#${pos.activeOrderNumber}` : (isAr ? posSurface.newSaleLabel.ar : posSurface.newSaleLabel.en)}
                  {' · '}
                  {pos.cart.reduce((sum, item) => sum + item.quantity, 0)} {isAr ? posSurface.itemLabel.ar : posSurface.itemLabel.en}
                </p>
              </div>
              <span className="max-w-[34vw] truncate text-sm font-black text-ui-accent">
                {formatCurrency(pos.total, pos.effCurrency, lang)}
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden pb-[env(safe-area-inset-bottom)] lg:pb-0">
              {rightPanel}
            </div>
          </section>
        </div>
        </>)}
      </div>

      {!showTablesLanding && <nav
        data-testid="pos-mobile-command-dock"
        className={`z-40 grid shrink-0 ${posSurface.showRestaurantOrderControls ? 'grid-cols-4' : 'grid-cols-2'} border-t border-ui-border bg-ui-surface/95 px-1 pt-1 pb-[env(safe-area-inset-bottom)] shadow-[0_-10px_30px_rgba(0,0,0,0.10)] backdrop-blur-xl lg:hidden`}
        aria-label={isAr ? 'تحكم شاشة البيع' : 'POS mobile controls'}
      >
        <button
          data-testid="pos-mobile-nav-catalog"
          type="button"
          onClick={() => {
            pos.setCheckoutOpen(false);
            setMobileOrderOpen(false);
            setPanel(null);
            window.setTimeout(focusBarcodeInput, 30);
          }}
          className="flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-center text-[11px] leading-tight font-black text-ui-muted active:bg-ui-page-alt"
        >
          <Grid2X2 className="h-5 w-5" />
          <span>{isAr ? posSurface.catalogLabel.ar : posSurface.catalogLabel.en}</span>
        </button>

        <button
          data-testid="pos-mobile-nav-order"
          type="button"
          onClick={() => setMobileOrderOpen(true)}
          disabled={!posSurface.showTables && !pos.activeOrderId && pos.cart.length === 0}
          className="relative flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-center text-[11px] leading-tight font-black text-ui-muted active:bg-ui-page-alt disabled:opacity-40"
        >
          <ShoppingCart className="h-5 w-5" />
          <span>{isCheckout ? (isAr ? 'الدفع' : 'Pay') : (isAr ? posSurface.currentSaleLabel.ar : posSurface.currentSaleLabel.en)}</span>
          {pos.cart.length > 0 && (
            <span className="absolute end-[22%] top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-ui-primary px-1 text-[9px] text-ui-primary-fg">
              {pos.cart.reduce((sum, item) => sum + item.quantity, 0)}
            </span>
          )}
        </button>

        {posSurface.showActiveOrders && (
        <button
          data-testid="pos-mobile-nav-orders"
          type="button"
          onClick={() => {
            setMobileOrderOpen(false);
            setStartStep(null);
            setOrdersCategory('all');
            setPanel('orders');
          }}
          className="relative flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-center text-[11px] leading-tight font-black text-ui-muted active:bg-ui-page-alt"
        >
          <ListOrdered className="h-5 w-5" />
          <span>{isAr ? 'الطلبات' : 'Orders'}</span>
          {counts.active > 0 && (
            <span className="absolute end-[22%] top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-ui-danger px-1 text-[9px] text-ui-danger-fg">
              {counts.active}
            </span>
          )}
        </button>
        )}

        {posSurface.showTables && (
        <button
          data-testid="pos-mobile-nav-tables"
          type="button"
          onClick={() => {
            setMobileOrderOpen(false);
            setStartStep(null);
            setPanel('tables');
          }}
          className="flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-center text-[11px] leading-tight font-black text-ui-muted active:bg-ui-page-alt"
        >
          <Utensils className="h-5 w-5" />
          <span>{isAr ? 'الطاولات' : 'Tables'}</span>
        </button>
        )}
      </nav>}

      {posSurface.showActiveOrders && (
      <ActiveOrdersDrawer
        open={panel === 'orders'}
        onClose={() => setPanel(null)}
        initialCategory={ordersCategory}
        orders={orders}
        itemsByOrder={itemsByOrder}
        kitchenSendsByOrder={kitchenSendsByOrder}
        tableById={tableById}
        customerById={customerById}
        currency={pos.effCurrency}
        onResume={(o) => openOrderWorkspace(o.id)}
        onPay={(o) => openOrderWorkspace(o.id, { pay: true })}
        onCancel={(o) => void handleCancelOrder(o.id)}
      />
      )}

      {posSurface.showTables && (
      <TablesPanel
        open={panel === 'tables'}
        onClose={() => setPanel(null)}
        tables={tables}
        areas={diningAreas}
        ordersByTable={ordersByTable}
        currency={pos.effCurrency}
        onResume={(o) => openOrderWorkspace(o.id)}
        onPay={(o) => openOrderWorkspace(o.id, { pay: true })}
        onStart={(tb) => startOrderAtTable(tb.id)}
      />
      )}

      {posSurface.showKitchen && (
      <KitchenPanel
        open={panel === 'kitchen'}
        onClose={() => setPanel(null)}
        orders={orders}
        itemsByOrder={itemsByOrder}
        kitchenSendsByOrder={kitchenSendsByOrder}
        tableById={tableById}
        productNames={productNames}
      />
      )}

      {posSurface.showRestaurantOrderControls && startStep && (
        <OrderStartWizard
          step={startStep}
          tables={tables}
          ordersByTable={ordersByTable}
          itemsByOrder={itemsByOrder}
          kitchenSendsByOrder={kitchenSendsByOrder}
          customers={customers}
          preselectedTableId={preselectedTableId}
          currency={pos.effCurrency}
          onStepChange={setStartStep}
          onBack={() => setStartStep(null)}
          onStart={handleStartOrder}
          onResume={handleWizardResume}
          onActiveOrders={() => {
            setStartStep(null);
            setPreselectedTableId(null);
            setOrdersCategory('all');
            setPanel('orders');
          }}
        />
      )}

      {/* Product Config Modal */}
      {(configProduct || configItem) && (
        <ProductConfigModal
          isOpen={!!(configProduct || configItem)}
          onClose={() => {
            setConfigProduct(null);
            setConfigItem(null);
          }}
          product={configProduct || configItem?.product || null}
          initialItem={configItem}
          currency={pos.effCurrency}
          onConfirm={(item) => {
            if (configItem) {
              const originalLineKey = cartLineKey(configItem);
              const matchingOrderItem = orderItemsForActive.find((row) => orderItemLineKey(row) === originalLineKey);
              const matchingSend = matchingOrderItem
                ? kitchenSendsForActive.find((row) => row.order_item_id === matchingOrderItem.id)
                : null;
              const sentQty = Number(matchingSend?.sent_quantity || 0);
              const identityChanged = cartLineKey(item) !== originalLineKey;

              if (sentQty > 0 && (identityChanged || item.quantity < sentQty)) {
                show(
                  isAr
                    ? 'هذا الصنف أُرسل للمطبخ بالفعل. لتقليل الكمية أو تغيير الملاحظة/الإضافات استخدم زر إلغاء الصنف (Void) أولًا، ثم أضف التعديل المطلوب.'
                    : 'This item was already sent to kitchen. To reduce quantity or change notes/modifiers, void the sent item first, then add the required change.',
                  'error',
                );
                return;
              }

              pos.replaceCartLine(originalLineKey, item);
            } else {
              pos.addToCart(
                item.product,
                item.quantity,
                item.modifiers || [],
                item.discount_amount,
                item.modifier_option_ids || [],
                item.unit_price,
                item.item_note,
              );
            }
            setConfigProduct(null);
            setConfigItem(null);
          }}
          canDiscount={perms.canDiscount}
        />
      )}

      {/* Customer Quick Modal */}
      <CustomerQuickModal
        isOpen={customerModalOpen}
        onClose={() => setCustomerModalOpen(false)}
        customers={customers}
        selectedCustomerId={pos.customerId}
        onSelectCustomer={(c) => pos.setCustomerId(c.id)}
        onCustomerCreated={(c) => {
          setCustomers((prev) => [c, ...prev]);
          pos.setCustomerId(c.id);
        }}
        branchId={effectiveBranch}
      />

      {/* Table Select Modal */}
      {posSurface.showTables && (
      <TableSelectModal
        isOpen={tableModalOpen}
        onClose={() => setTableModalOpen(false)}
        tables={tables}
        areas={diningAreas}
        selectedTableId={pos.activeTable?.id || null}
        onSelectTable={(table) => pos.setTableId(table.id)}
      />
      )}

      {canReviewManualPayments && (
        <ManualPaymentApprovalsModal
          open={manualPaymentApprovalsOpen}
          branchId={effectiveBranch}
          currency={pos.effCurrency}
          onClose={() => setManualPaymentApprovalsOpen(false)}
        />
      )}

      {/* Transfer Order Modal */}
      {posSurface.showTables && (
      <TransferOrderModal
        open={transferModalOpen}
        onClose={() => {
          setTransferModalOpen(false);
          setTransferOrder(null);
          setTransferSourceTable(null);
        }}
        order={transferOrder}
        sourceTable={transferSourceTable}
        tables={tables}
        areas={diningAreas}
        ordersByTable={ordersByTable}
        onOrderChanged={(changedOrderId) => {
          // A merged source order has closed; a moved order now belongs to
          // another table. Do not let the cashier pay or edit a stale cart.
          if (pos.activeOrderId === changedOrderId) {
            pos.resetWorkspace();
            setMobileOrderOpen(false);
          }
          setReloadKey((value) => value + 1);
        }}
        onOperatorTransferred={() => setReloadKey((value) => value + 1)}
      />
      )}

      {/* Void Sent Item Modal */}
      <VoidItemModal
        open={voidModalOpen}
        onClose={() => {
          setVoidModalOpen(false);
          setVoidItem(null);
        }}
        item={voidItem}
        sentQty={voidSentQty}
        canDirectVoid={perms.canVoidSentItem}
        onConfirmVoid={handleConfirmVoid}
      />

      {/* Shift Modal */}
      <ShiftModal
        isOpen={shiftModalOpen}
        onClose={shiftModalIntent.close}
        branchId={effectiveBranch}
        activeShift={activeShift}
        currency={pos.effCurrency}
        onShiftClosed={() => {
          reloadShift();
        }}
      />

      {/* Receipt Modal */}
      <Modal open={!!pos.receiptSaleId} onClose={pos.closeReceipt} title={isAr ? 'الفاتورة' : 'Invoice'} size="sm">
        {pos.lastReceipt && (
          <div className="space-y-4">
            <div className="text-center">
              <div className="w-16 h-16 rounded-full bg-ui-success/15 ring-2 ring-ui-border-strong flex items-center justify-center mx-auto mb-3">
                <BarcodeIcon className="w-8 h-8 text-ui-success" />
              </div>
              <p className="text-base font-semibold text-ui-text">{isAr ? 'تم تسجيل الفاتورة' : 'Invoice recorded'}</p>
              <p className="text-sm text-ui-muted mt-1">{pos.lastReceipt.invoice}</p>
            </div>
            <ReceiptSettlementSummary receipt={pos.lastReceipt} currency={pos.effCurrency} lang={lang} />
            {perms.canPrint && (
              <button
                data-testid="pos-receipt-print"
                onClick={() => { if (!blockUnsentOpenOrder()) void pos.printReceipt(); }}
                className="w-full inline-flex items-center justify-center gap-2 py-3 rounded-xl bg-ui-primary hover:bg-ui-primary-hover text-ui-primary-fg font-bold transition-colors"
              >
                <Printer className="w-5 h-5" /> {effSettings?.customerReceiptLayout === 'a4_invoice' ? (isAr ? 'طباعة فاتورة A4' : 'Print A4 invoice') : t('printReceipt')}
              </button>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
