import { DeliveryFeeEditor } from './DeliveryFeeEditor';
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  ChefHat,
  Check,
  Clock,
  Loader2,
  Minus,
  Pause,
  Percent,
  Plus,
  ShoppingCart,
  Trash2,
  UtensilsCrossed,
  X,
  Banknote,
} from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { formatFinancialCurrency } from '@/lib/format';
import type { CartItem, Customer, DiningTable, OrderItem, OrderType } from '@/lib/types';
import type { KitchenSendItem } from '../../types';
import { computeSentState } from '../../utils/sentState';
import { cartLineKey, orderItemLineKey } from '../../utils/cart';
import { transferLineIsSaved } from '../../utils/itemTransfer';
import type { PosItemTransferResult } from '../../types';
import { formatClockTime, timeAgo } from '../../utils/timeAgo';
import { deriveCartStage } from '../../utils/orderStage';
import { ORDER_TYPES } from '../../utils/orderTypes';
import { orderTypeLabel } from '../../utils/format';
import { usePosPermissions, type PosPermissions } from '../../hooks/usePosPermissions';
import { OrderTypePill } from './OrderTypePill';
import { OrderStageBadge } from './OrderStageBadge';
import { TransferItemModal } from '../tables/TransferItemModal';
import { TransferItemsModal, type TransferItemLine } from '../tables/TransferItemsModal';
import type { PosBusinessSurface } from '../../businessSurface';

interface CurrentOrderPanelProps {
  surface: PosBusinessSurface;
  cart: CartItem[];
  currency: string;
  subtotal: number;
  discountValue: number;
  discountType: 'amount' | 'percent';
  discountAmount: number;
  taxRate: number;
  taxAmount: number;
  total: number;
  completing: boolean;
  orderLoading: boolean;
  kitchenSending: boolean;
  orderType: OrderType;
  activeOrderNumber: string | null;
  activeOrderId: string | null;
  activeTable: DiningTable | null;
  guestCount: number | null;
  customerId: string;
  customerById: Record<string, Customer>;
  orderNotes: string;
  activeOrderCreatedAt: string | null;
  orderItems: OrderItem[];
  sentOrderItemIds: Set<string>;
  sessionSent: KitchenSendItem[];
  canDiscount?: boolean;
  canDeleteItem?: boolean;
  discountShortcutToken?: number;
  perms?: PosPermissions;
  onSwitchOrderType: (ot: OrderType) => void;
  onGuestCountChange: (n: number | null) => void;
  onDiscountTypeChange: (v: 'amount' | 'percent') => void;
  onDiscountAmountChange: (v: number) => void;
  onUpdateQty: (lineKey: string, delta: number) => void;
  onSetQty: (lineKey: string, qty: number) => void;
  onItemsTransferred?: (result: PosItemTransferResult) => void;
  onRemove: (lineKey: string) => void;
  onClear: () => void;
  clearingOrder?: boolean;
  onSetItemDiscount: (lineKey: string, discount: number) => void;
  onHold: () => void;
  onSendKitchen: () => void;
  onPrint: () => void;
  onPay: () => void;
  onAddItem?: () => void;
  onConfigureItem?: (item: CartItem) => void;
  onOpenCustomerModal?: () => void;
  onOpenTableModal?: () => void;
  onVoidItem?: (item: CartItem, sentQty: number) => void;
}

export function CurrentOrderPanel({
  surface,
  cart,
  currency,
  subtotal,
  discountValue,
  discountType,
  discountAmount,
  taxRate,
  taxAmount,
  total,
  completing,
  orderLoading,
  kitchenSending,
  orderType,
  activeOrderNumber,
  activeOrderId,
  activeTable,
  guestCount,
  orderNotes,
  activeOrderCreatedAt,
  orderItems,
  sentOrderItemIds,
  sessionSent,
  canDiscount = true,
  canDeleteItem = true,
  discountShortcutToken = 0,
  perms: permissionOverride,
  onSwitchOrderType,
  onGuestCountChange,
  onDiscountTypeChange,
  onDiscountAmountChange,
  onUpdateQty,
  onItemsTransferred,
  onRemove,
  onClear,
  clearingOrder = false,
  onHold,
  onSendKitchen,
  onPay,
  onAddItem,
  onConfigureItem,
  onOpenTableModal,
  onVoidItem,
}: CurrentOrderPanelProps) {
  const { t, lang } = useLanguage();
  const isAr = lang === 'ar';
  const resolvedPermissions = usePosPermissions();
  const perms = permissionOverride ?? resolvedPermissions;
  const [showDiscount, setShowDiscount] = useState(false);

  useEffect(() => {
    if (discountShortcutToken > 0 && canDiscount && cart.length > 0) {
      setShowDiscount(true);
    }
  }, [discountShortcutToken, canDiscount, cart.length]);

  const [splitItem, setSplitItem] = useState<CartItem | null>(null);
  const [selectedLineKeys, setSelectedLineKeys] = useState<Set<string>>(() => new Set());
  const [transferItemsOpen, setTransferItemsOpen] = useState(false);

  const sentState = computeSentState(cart, orderItems, sentOrderItemIds, sessionSent);
  const ago = activeOrderCreatedAt ? timeAgo(activeOrderCreatedAt) : null;
  const stage = deriveCartStage(cart, sentState, false);
  const empty = cart.length === 0;

  const selectedItems = useMemo(
    () => cart.filter((item) => selectedLineKeys.has(cartLineKey(item))),
    [cart, selectedLineKeys],
  );
  const selectedItem = selectedItems.length === 1 ? selectedItems[0] : null;
  const selectedSent = selectedItem ? sentState[cartLineKey(selectedItem)] : null;
  const selectedMatches = selectedItem
    ? orderItems.filter((row) => selectedItem.order_item_id ? row.id === selectedItem.order_item_id : orderItemLineKey(row) === cartLineKey(selectedItem))
    : [];
  const selectedCanSplit = perms.canSplitOrder && !!activeOrderId && !!selectedItem && (selectedSent?.sentQty || 0) === 0 && selectedMatches.length === 1;
  const selectedSentQty = selectedSent?.sentQty || 0;
  const selectedCanRemoveOrVoid =
    !!selectedItem &&
    (selectedSentQty > 0
      ? !!activeOrderId && !!onVoidItem
      : (canDeleteItem && (!activeOrderId || cart.length !== 1 || perms.canCancelOrder)));
  const selectedTransferLines = useMemo<TransferItemLine[]>(() => selectedItems.flatMap((item) => {
    const lineKey = cartLineKey(item);
    const matches = orderItems.filter((row) => item.order_item_id ? row.id === item.order_item_id : orderItemLineKey(row) === lineKey);
    if (matches.length !== 1 || !transferLineIsSaved(item, matches[0])) return [];
    return [{ item, orderItemId: matches[0].id, saved: matches[0] }];
  }), [selectedItems, orderItems]);
  const selectedCanTransfer =
    perms.canTransferOrder && !!onItemsTransferred &&
    orderType === 'dine_in' &&
    !!activeOrderId &&
    !!activeTable &&
    selectedItems.length > 0 &&
    selectedTransferLines.length === selectedItems.length;

  const splitLineKey = splitItem ? cartLineKey(splitItem) : null;
  const splitOrderItemMatches = splitItem ? orderItems.filter((row) => splitItem.order_item_id ? row.id === splitItem.order_item_id : orderItemLineKey(row) === splitLineKey) : [];
  const splitOrderItemId = splitOrderItemMatches.length === 1 ? splitOrderItemMatches[0].id : null;

  const applyCompletedSplit = (quantity: number) => {
    if (!splitItem) return;
    const lineKey = cartLineKey(splitItem);
    if (quantity >= splitItem.quantity) onRemove(lineKey);
    else onUpdateQty(lineKey, -quantity);
    setSplitItem(null);
    setSelectedLineKeys(new Set());
  };

  const handleSelectedVoid = () => {
    if (!selectedItem) return;
    const lineKey = cartLineKey(selectedItem);
    const sentQty = selectedSent?.sentQty || 0;

    if (sentQty > 0) {
      if (!activeOrderId || !onVoidItem) return;
      onVoidItem(selectedItem, sentQty);
    } else {
      if (!canDeleteItem) return;
      if (activeOrderId && cart.length === 1) onClear();
      else onRemove(lineKey);
    }

    setSelectedLineKeys(new Set());
  };
  const handleCompletedMultiTransfer = (result: PosItemTransferResult) => {
    onItemsTransferred?.(result);
    setSelectedLineKeys(new Set());
    setTransferItemsOpen(false);
  };

  const toggleSelectedLine = (lineKey: string) => {
    setSelectedLineKeys((current) => {
      const next = new Set(current);
      if (next.has(lineKey)) next.delete(lineKey);
      else next.add(lineKey);
      return next;
    });
  };


  return (
    <div data-testid="pos-current-order-panel" className="flex h-full min-h-0 flex-col bg-ui-surface text-ui-text">
      <div className="shrink-0 border-b border-ui-border px-3 py-2.5">
        <div className="flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-ui-primary-soft">
            <ShoppingCart className="h-4 w-4 text-ui-accent" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="truncate text-sm font-black text-ui-text">{activeOrderNumber ? `#${activeOrderNumber}` : (isAr ? surface.currentSaleLabel.ar : surface.currentSaleLabel.en)}</p>
              {surface.showRestaurantOrderControls && <OrderStageBadge stage={stage} />}
            </div>
            <p className="text-[11px] font-bold text-ui-muted">{cart.length} {isAr ? 'صنف' : 'items'}</p>
            {(!empty || activeOrderId) && (
              <button type="button" data-testid="pos-clear-cart"
                onClick={onClear} disabled={clearingOrder || (activeOrderId ? !perms.canCancelOrder : !perms.canEditOrder)}
                title={activeOrderId
                  ? (isAr ? 'يلغي الطلب المحفوظ بعد إدخال السبب ويحرر الطاولة عند النجاح' : 'Cancels the saved order with a reason; releases the table on success')
                  : (isAr ? 'تفريغ السلة غير المحفوظة' : 'Clear the unsaved cart')}
                className="mt-1 inline-flex items-center gap-1 rounded-lg border border-ui-danger/30 px-2 py-1 text-[10px] font-bold text-ui-danger disabled:cursor-not-allowed disabled:opacity-40">
                <Trash2 className="h-3 w-3" />
                {clearingOrder ? (isAr ? 'جارٍ الإلغاء…' : 'Cancelling…')
                  : activeOrderId ? (isAr ? 'إلغاء الطلب وتحرير الطاولة' : 'Cancel order and release table')
                  : (isAr ? 'تفريغ السلة' : 'Clear cart')}
              </button>
            )}
            {activeOrderId && (
              <button
                type="button"
                data-testid="pos-new-order-btn"
                onClick={onClear}
                className="mt-1 inline-flex items-center gap-1 rounded-lg border border-ui-primary/40 bg-ui-primary-soft px-2.5 py-1 text-[10px] font-black text-ui-accent hover:bg-ui-primary hover:text-ui-primary-fg transition"
              >
                <Plus className="h-3 w-3" />
                {isAr ? '+ طلب جديد' : '+ New Order'}
              </button>
            )}
          </div>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {surface.showRestaurantOrderControls && (activeOrderNumber ? (
            <OrderTypePill type={orderType} />
          ) : (
            <div className="grid w-full grid-cols-2 gap-1 rounded-xl bg-ui-page-alt p-1 sm:w-auto sm:grid-cols-4">
              {ORDER_TYPES.map((type) => (
                <button
                  key={type}
                  type="button"
                  data-testid={`pos-switch-type-${type}`}
                  aria-pressed={type === orderType}
                  onClick={() => onSwitchOrderType(type)}
                  disabled={!perms.canEditOrder}
                  className={`min-h-10 rounded-lg px-2 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${type === orderType ? 'bg-ui-primary text-ui-primary-fg' : 'text-ui-muted hover:text-ui-text'}`}
                >
                  {orderTypeLabel(t, type)}
                </button>
              ))}
            </div>
          ))}

          {surface.showRestaurantOrderControls && orderType === 'dine_in' && (
            <button type="button" disabled={!perms.canEditOrder} onClick={onOpenTableModal} className="flex min-h-10 items-center gap-1.5 rounded-lg bg-ui-page-alt px-2 text-xs font-semibold text-ui-muted transition-colors hover:text-ui-text disabled:cursor-not-allowed disabled:opacity-40">
              <UtensilsCrossed className="h-3 w-3 text-ui-success" />
              <span className="max-w-[100px] truncate">{activeTable?.name || (isAr ? 'اختر طاولة' : 'Select table')}</span>
            </button>
          )}

          {surface.showRestaurantOrderControls && orderType === 'dine_in' && (
            <label className="flex items-center gap-1 text-[10px] font-bold text-ui-muted">
              {isAr ? 'أفراد' : 'Guests'}
              <input type="number" min={1} disabled={!perms.canEditOrder} value={guestCount || ''} onChange={(event) => onGuestCountChange(parseInt(event.target.value) || null)} className="w-12 rounded-lg border border-ui-border bg-ui-surface-raised px-1.5 py-1 text-center text-xs font-black text-ui-text outline-none focus:border-ui-primary disabled:cursor-not-allowed disabled:opacity-40" />
            </label>
          )}

          {canDiscount && !empty && (
            <button
              data-testid="pos-action-discount"
              type="button"
              onClick={() => setShowDiscount((value) => !value)}
              aria-expanded={showDiscount}
              className={`flex min-h-10 items-center gap-1.5 rounded-lg border px-2 text-xs font-semibold transition-colors ${showDiscount ? 'border-ui-primary bg-ui-primary text-ui-primary-fg' : 'border-ui-border bg-ui-page-alt text-ui-text'}`}
            >
              <Percent className="h-3 w-3" />
              <span>{isAr ? 'خصم' : 'Discount'}</span>
            </button>
          )}

          {activeOrderCreatedAt && (
            <span className="ms-auto flex items-center gap-1 text-[10px] font-bold text-ui-subtle">
              <Clock className="h-3 w-3" />
              {formatClockTime(activeOrderCreatedAt, lang)}
              {ago && <span className="hidden 2xl:inline">· {ago.n != null ? `${ago.n} ${t(ago.key)}` : t(ago.key)}</span>}
            </span>
          )}
        </div>

        {perms.canTransferOrder && orderType === 'dine_in' && !!activeOrderId && !!activeTable && cart.some((item) =>
          !!item.order_item_id && orderItems.some((saved) =>
            saved.id === item.order_item_id && transferLineIsSaved(item, saved))) && (
          <button
            type="button"
            data-testid="pos-select-all-saved-transfer-lines"
            onClick={() => setSelectedLineKeys(new Set(cart.filter((item) =>
              !!item.order_item_id && orderItems.some((saved) =>
                saved.id === item.order_item_id && transferLineIsSaved(item, saved))
            ).map(cartLineKey)))}
            className="mt-2 rounded-lg border border-ui-border bg-ui-page-alt px-3 py-2 text-[11px] font-bold text-ui-text"
          >
            {isAr ? 'تحديد كل الأصناف المحفوظة للنقل أو دمج الطاولات' : 'Select all saved items for transfer or table merge'}
          </button>
        )}

        {selectedItems.length > 0 && (
          <div className="mt-2 flex items-center gap-2 rounded-xl border border-ui-primary/30 bg-ui-primary-soft p-2">
            <div className="min-w-0 flex-1">
              <p className="text-[10px] font-bold text-ui-muted">{isAr ? 'الأصناف المحددة' : 'Selected items'}</p>
              <p className="truncate text-xs font-black text-ui-text">
                {selectedItems.length === 1
                  ? `${selectedItems[0].product.name} × ${selectedItems[0].quantity}`
                  : (isAr ? `${selectedItems.length} أصناف محددة` : `${selectedItems.length} items selected`)}
              </p>
            </div>
            {perms.canTransferOrder && orderType === 'dine_in' && (
              <button
                type="button"
                data-testid="pos-selected-transfer-items"
                disabled={!selectedCanTransfer}
                onClick={() => setTransferItemsOpen(true)}
                className="flex h-9 items-center gap-1 rounded-lg border border-ui-primary/30 bg-ui-surface px-2.5 text-[10px] font-black text-ui-accent disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ArrowRightLeft className="h-3.5 w-3.5" /> {isAr ? 'نقل' : 'Move'}
              </button>
            )}
            {perms.canSplitOrder && selectedItems.length === 1 && selectedItem && (
              <button
                type="button"
                data-testid={`pos-selected-split-${selectedItem.product.id}`}
                disabled={!selectedCanSplit}
                title={selectedCanSplit ? undefined : !activeOrderId
                  ? (isAr ? 'علّق الطلب أولًا لحفظه.' : 'Hold the order to save it first.')
                  : (isAr ? 'يمكن فصل الصنف المحفوظ قبل إرساله للمطبخ.' : 'Only a saved item that has not been sent to the kitchen can be split here.')}
                onClick={() => setSplitItem(selectedItem)}
                className="flex h-9 items-center gap-1 rounded-lg border border-ui-primary/30 bg-ui-surface px-2.5 text-[10px] font-black text-ui-accent disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ArrowRightLeft className="h-3.5 w-3.5" /> {isAr ? 'فصل الصنف' : 'Split item'}
              </button>
            )}
            {selectedCanRemoveOrVoid && selectedItems.length === 1 && selectedItem && (
              <button
                type="button"
                data-testid={`pos-selected-void-${selectedItem.product.id}`}
                onClick={handleSelectedVoid}
                className="flex h-9 items-center gap-1 rounded-lg border border-ui-danger/30 bg-ui-surface px-2.5 text-[10px] font-black text-ui-danger"
              >
                <Trash2 className="h-3.5 w-3.5" /> {
                  selectedSentQty > 0
                    ? (perms.canVoidSentItem ? 'Void' : (isAr ? 'طلب إلغاء' : 'Request Void'))
                    : (isAr ? 'حذف' : 'Remove')
                }
              </button>
            )}
            <button type="button" onClick={() => setSelectedLineKeys(new Set())} className="flex h-9 w-9 items-center justify-center rounded-lg text-ui-subtle hover:bg-ui-surface">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {showDiscount && !empty && (
          <div data-testid="pos-discount-editor" className="mt-2 rounded-xl border border-ui-border bg-ui-page-alt p-2">
            <div className="flex gap-2">
              <button data-testid="pos-discount-percent" type="button" onClick={() => onDiscountTypeChange('percent')} className={`flex-1 rounded-lg p-2 text-xs font-black ${discountType === 'percent' ? 'bg-ui-primary text-ui-primary-fg' : 'bg-ui-surface text-ui-muted'}`}>%</button>
              <button data-testid="pos-discount-amount" type="button" onClick={() => onDiscountTypeChange('amount')} className={`flex-1 rounded-lg p-2 text-xs font-black ${discountType === 'amount' ? 'bg-ui-primary text-ui-primary-fg' : 'bg-ui-surface text-ui-muted'}`}>{currency}</button>
              <input data-testid="pos-discount-input" aria-label={isAr ? 'قيمة الخصم' : 'Discount value'} type="number" min={0} value={discountAmount || ''} onChange={(event) => onDiscountAmountChange(Math.min(discountType === 'percent' ? 100 : Math.max(0, subtotal), Math.max(0, parseFloat(event.target.value) || 0)))} className="w-24 rounded-lg border border-ui-border bg-ui-surface p-2 text-center text-xs font-black text-ui-text" />
            </div>
          </div>
        )}

        {orderNotes && <p className="mt-2 truncate rounded-lg bg-ui-page-alt px-2 py-1 text-[10px] font-bold text-ui-subtle">{orderNotes}</p>}
      </div>

      <div className={`min-h-0 flex-1 overflow-y-auto ${empty ? 'p-3' : 'p-2.5'}`}>
        {orderLoading ? (
          <div role="status" className="flex items-center justify-center gap-2 rounded-2xl bg-ui-page-alt/60 px-4 py-5 text-sm font-bold text-ui-muted">
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            {isAr ? 'جارٍ تحميل أصناف الطلب…' : 'Loading order items…'}
          </div>
        ) : empty ? (
          <div data-testid="pos-empty-cart-state" className="rounded-2xl border border-dashed border-ui-border bg-ui-page-alt/60 px-4 py-5 text-center text-ui-subtle">
            <div className="mx-auto mb-2 flex h-11 w-11 items-center justify-center rounded-xl bg-ui-surface"><ShoppingCart className="h-5 w-5 opacity-40" /></div>
            <p className="text-sm font-black text-ui-text">{t('emptyCart')}</p>
            <p className="mt-1 text-[10px] font-bold">{isAr ? `اختر ${surface.itemLabel.ar} لبدء ${surface.transactionLabel.ar}` : `Choose a ${surface.itemLabel.en} to start the ${surface.transactionLabel.en.toLowerCase()}`}</p>
            {onAddItem && perms.canEditOrder && (
              <button
                type="button"
                data-testid="pos-empty-cart-add-item"
                onClick={onAddItem}
                className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-ui-primary px-3 py-2 text-[11px] font-black text-ui-primary-fg shadow-ui-xs transition hover:bg-ui-primary-hover active:scale-95"
              >
                <Plus className="h-3.5 w-3.5" />
                {isAr ? `إضافة ${surface.itemLabel.ar}` : `Add ${surface.itemLabel.en}`}
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            {cart.map((item) => {
              const lineKey = cartLineKey(item);
              const sent = sentState[lineKey] || { sentQty: 0, newQty: item.quantity, sent: false, partial: false };
              const selected = selectedLineKeys.has(lineKey);
              const requiresVoid = sent.sentQty > 0 && item.quantity <= sent.sentQty;
              const canDecreaseQuantity = requiresVoid
                ? !!activeOrderId && !!onVoidItem
                : perms.canEditOrder;
              return (
                <div
                  key={lineKey}
                  data-testid={`pos-cart-line-${item.product.id}`}
                  className={`rounded-2xl border p-2.5 transition ${selected ? 'border-ui-primary bg-ui-primary-soft shadow-ui-sm' : 'border-ui-border bg-ui-page-alt hover:border-ui-border-strong'}`}
                >
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => toggleSelectedLine(lineKey)}
                      aria-pressed={selected}
                      className="min-w-0 flex-1 text-start"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${selected ? 'border-ui-primary bg-ui-primary text-ui-primary-fg' : 'border-ui-border bg-ui-surface'}`}>
                          {selected && <Check className="h-3 w-3" />}
                        </span>
                        <p className="truncate text-xs font-black text-ui-text">{item.product.name}</p>
                        {sent.sent && <Check className="h-3 w-3 shrink-0 text-ui-success" />}
                      </div>
                      {item.modifiers?.length ? <p className="mt-0.5 truncate ps-5 text-[10px] font-bold text-ui-muted">{item.modifiers.map((modifier) => modifier.name).join(' · ')}</p> : null}
                      {item.item_note ? <p className="mt-0.5 truncate ps-5 text-[10px] font-bold text-ui-muted">📝 {item.item_note}</p> : null}
                    </button>
                    {perms.canEditOrder && (
                      <button
                        type="button"
                        onClick={() => onConfigureItem?.(item)}
                        disabled={sent.sentQty > 0}
                        title={sent.sentQty > 0
                          ? (isAr ? 'الصنف مُرسل للمطبخ؛ استخدم Void للتقليل أو التغيير' : 'Sent item: use Void to reduce or change it')
                          : undefined}
                        className="shrink-0 rounded-lg border border-ui-border px-2 py-1 text-[10px] font-bold text-ui-muted hover:border-ui-primary hover:bg-ui-surface hover:text-ui-text disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {sent.sentQty > 0 ? (isAr ? 'مرسل' : 'Sent') : (isAr ? 'تعديل' : 'Edit')}
                      </button>
                    )}
                    <span className="shrink-0 text-xs font-black text-ui-accent">{formatFinancialCurrency(item.quantity * item.unit_price - (item.discount_amount || 0), currency, lang)}</span>
                  </div>

                  <div className="mt-2 flex items-center gap-1.5 border-t border-ui-border/70 pt-2">
                    <button
                      data-testid={`pos-cart-qty-decrease-${item.product.id}`}
                      aria-label={isAr ? `تقليل كمية ${item.product.name}` : `Decrease quantity ${item.product.name}`}
                      disabled={!canDecreaseQuantity}
                      onClick={() => requiresVoid && onVoidItem ? onVoidItem(item, sent.sentQty) : onUpdateQty(lineKey, -1)}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-ui-border bg-ui-surface text-ui-text disabled:cursor-not-allowed disabled:opacity-40"
                    ><Minus className="h-3.5 w-3.5" /></button>
                    <span data-testid={`pos-cart-qty-${item.product.id}`} className="w-7 text-center text-xs font-black text-ui-text">{item.quantity}</span>
                    <button data-testid={`pos-cart-qty-increase-${item.product.id}`} aria-label={isAr ? `زيادة كمية ${item.product.name}` : `Increase quantity ${item.product.name}`} disabled={!perms.canEditOrder} onClick={() => onUpdateQty(lineKey, 1)} className="flex h-7 w-7 items-center justify-center rounded-lg bg-ui-primary text-ui-primary-fg disabled:cursor-not-allowed disabled:opacity-40"><Plus className="h-3.5 w-3.5" /></button>
                    {surface.showRestaurantOrderControls && (
                      <span className="ms-auto text-[10px] font-bold text-ui-muted">
                        {sent.sentQty > 0 ? (isAr ? `مرسل ${sent.sentQty}` : `Sent ${sent.sentQty}`) : (isAr ? 'غير مرسل' : 'Unsent')}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {!orderLoading && !empty && (
        <div className="shrink-0 border-t border-ui-border p-3">
          {orderType === 'delivery' && activeOrderId && <DeliveryFeeEditor key={activeOrderId} orderId={activeOrderId} currency={currency} canEdit={perms.canEditOrder} itemsTotal={total} />}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl border border-ui-border bg-ui-page-alt p-2"><p className="text-[10px] font-bold text-ui-muted">{t('subtotal')}</p><p className="mt-0.5 truncate text-xs font-black text-ui-text">{formatFinancialCurrency(subtotal, currency, lang)}</p></div>
            <div className="rounded-xl bg-ui-page-alt p-2"><p className="text-[9px] font-bold text-ui-subtle">{t('discount')}</p><p data-testid="pos-discount-value" className="mt-0.5 truncate text-xs font-black text-ui-text">{formatFinancialCurrency(discountValue, currency, lang)}</p></div>
            <div className="rounded-xl border border-ui-border bg-ui-page-alt p-2"><p className="text-[10px] font-bold text-ui-muted">{lang === 'ar' ? 'الضريبة' : 'Tax'} ({Number(taxRate).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', {maximumFractionDigits:2})}%)</p><p data-testid="pos-tax-value" className="mt-0.5 truncate text-xs font-black text-ui-text">{formatFinancialCurrency(taxAmount, currency, lang)}</p></div>
            <div className="rounded-xl border border-ui-primary/30 bg-ui-primary-soft p-2"><p className="text-[10px] font-bold text-ui-muted">{t('total')}</p><p data-testid="pos-total-value" className="mt-0.5 truncate text-sm font-black text-ui-accent">{formatFinancialCurrency(total, currency, lang)}</p></div>
          </div>
          {(() => {
            const panelHasSent = sentOrderItemIds.size > 0 || sessionSent.length > 0 || Object.values(sentState).some((entry) => entry.sentQty > 0);
            const panelHasUnsent = Object.values(sentState).some((entry) => entry.newQty > 0);
            const panelBusy = kitchenSending || completing;
            const showSend = surface.showRestaurantOrderControls && perms.canSendKitchen;
            const showHold = surface.showRestaurantOrderControls && perms.canHoldOrder;
            const showPay = perms.canPay && (!surface.showRestaurantOrderControls || panelHasSent);
            if (!showSend && !showHold && !showPay) return null;
            return (
              <div className={`mt-2.5 flex flex-wrap items-center gap-1.5 ${surface.showRestaurantOrderControls ? 'lg:hidden' : ''}`} data-testid="pos-panel-quick-actions">
                {showHold && (
                  <button
                    type="button"
                    data-testid="pos-panel-hold"
                    onClick={onHold}
                    disabled={completing}
                    className="flex min-h-10 flex-1 items-center justify-center gap-1 rounded-xl border border-ui-border bg-ui-page-alt px-3 text-xs font-black text-ui-text transition hover:bg-ui-surface disabled:opacity-40"
                  >
                    <Pause className="h-3.5 w-3.5 text-amber-600" />
                    <span>{isAr ? 'تعليق' : 'Hold'}</span>
                  </button>
                )}
                {showSend && (
                  <button
                    type="button"
                    data-testid="pos-panel-send-kitchen"
                    onClick={onSendKitchen}
                    disabled={panelBusy}
                    className="flex min-h-10 flex-[1.4] items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-3 text-xs font-black text-white shadow-ui-xs transition hover:bg-amber-600 disabled:opacity-50"
                  >
                    <ChefHat className="h-3.5 w-3.5" />
                    <span>{kitchenSending ? (isAr ? 'جارٍ الإرسال...' : 'Sending...') : panelHasSent ? (panelHasUnsent ? (isAr ? 'إرسال التعديلات' : 'Send changes') : (isAr ? 'إعادة الإرسال' : 'Retry send')) : (isAr ? 'إرسال للمطبخ' : 'Send to Kitchen')}</span>
                  </button>
                )}
                {showPay && (
                  <button
                    type="button"
                    data-testid="pos-panel-pay"
                    onClick={onPay}
                    disabled={completing}
                    className="flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-black text-white shadow-ui-xs transition hover:bg-emerald-700 disabled:opacity-40"
                  >
                    <Banknote className="h-3.5 w-3.5" />
                    <span>{isAr ? 'دفع' : 'Pay'}</span>
                  </button>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {perms.canSplitOrder && (
        <TransferItemModal
          open={!!splitItem}
          onClose={() => setSplitItem(null)}
          item={splitItem}
          orderId={activeOrderId}
          orderItemId={splitOrderItemId}
          sourceTable={activeTable}
          currency={currency}
          savedLine={splitOrderItemMatches.length === 1 ? splitOrderItemMatches[0] : undefined}
          onCompleted={applyCompletedSplit}
        />
      )}
      {perms.canTransferOrder && (
        <TransferItemsModal
          open={transferItemsOpen}
          onClose={() => setTransferItemsOpen(false)}
          lines={selectedTransferLines}
          orderId={activeOrderId}
          sourceTable={activeTable}
          onCompleted={handleCompletedMultiTransfer}
        />
      )}

    </div>
  );
}
