import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Banknote, CreditCard, Smartphone, FileText, Tag, UtensilsCrossed, Users, CheckCircle2, Car, Bike, SplitSquareHorizontal, Landmark, RefreshCw, Loader2, Clock3 } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { Button } from '@/components/Button';
import { formatFinancialCurrency } from '@/lib/format';
import type { PosPaymentMethod } from '@/lib/posMath';
import type { CartItem, Customer, DiningTable, OrderType } from '@/lib/types';
import type { SplitTenderInput } from '@/api';
import {
  armSplitTender,
  clearArmedSplitTender,
  armManualPaymentApproval,
  clearArmedManualPaymentApproval,
  requestManualPaymentApproval,
  getManualPaymentApprovalStatus,
  type ManualPaymentApprovalStatus,
  type ManualPaymentMethod,
} from '../../services/payment';
import { orderTypeLabel } from '../../utils/format';
import { parseCarNotes, parseDeliveryNotes } from '../../utils/orderLabels';
import { CashierDiscountApprovalCard } from './CashierDiscountApprovalCard';
import { cartToItems } from '../../utils/cart';
import type { ReceiptData } from '../../utils/printing';

interface PaymentPanelProps {
  branchId: string;
  currentBranchName: string;
  manualTransferEnabled?: boolean;
  instapayHandle?: string | null;
  bankTransferDetails?: string | null;
  orderType: OrderType;
  activeTable: DiningTable | null;
  activeOrderNumber: string | null;
  activeOrderId?: string | null;
  guestCount: number | null;
  onGuestCountChange: (n: number | null) => void;
  customerId: string;
  customers: Customer[];
  onCustomerChange: (id: string) => void;
  discountType: 'amount' | 'percent';
  discountAmount: number;
  onDiscountTypeChange: (v: 'amount' | 'percent') => void;
  onDiscountAmountChange: (v: number) => void;
  paymentMethod: PosPaymentMethod;
  onPaymentMethodChange: (m: PosPaymentMethod) => void;
  paidAmount: number;
  onPaidAmountChange: (v: number) => void;
  subtotal: number;
  discountValue: number;
  taxAmount: number;
  deliveryFee?: number;
  total: number;
  change: number;
  completing: boolean;
  canComplete: boolean;
  canEditOrder?: boolean;
  canDirectDiscount?: boolean;
  onComplete: () => void;
  onBack: () => void;
  currency: string;
  cart: CartItem[];
  checkoutItems?: Array<ReceiptData['items'][number] & { discount?: number }>;
  orderNotes: string;
}

const METHODS: PosPaymentMethod[] = ['cash', 'card', 'instapay', 'bank_transfer', 'credit'];
const SPLIT_METHODS: SplitTenderInput['payment_method'][] = ['cash', 'card', 'transfer'];
const ICONS: Record<PosPaymentMethod, React.ReactNode> = {
  cash: <Banknote className="h-6 w-6" />,
  card: <CreditCard className="h-6 w-6" />,
  transfer: <Smartphone className="h-6 w-6" />,
  instapay: <Smartphone className="h-6 w-6" />,
  bank_transfer: <Landmark className="h-6 w-6" />,
  credit: <FileText className="h-6 w-6" />,
};

export function PaymentPanel(p: PaymentPanelProps) {
  const { t, lang } = useLanguage();
  const isAr = lang === 'ar';
  const round = Math.ceil((p.total || 0) / 50) * 50;
  const quick = [50, 100, 200, 500];
  const selectedCustomer = p.customerId ? p.customers.find((c) => c.id === p.customerId) || null : null;
  const customerName = selectedCustomer?.name || '';
  const creditAllowed = selectedCustomer?.customer_type === 'employee';
  const paymentMethod = p.paymentMethod;
  const onPaymentMethodChange = p.onPaymentMethodChange;
  const plate = p.orderType === 'drive_thru' ? parseCarNotes(p.orderNotes).plate : '';
  const deliveryPhone = p.orderType === 'delivery' && !customerName ? parseDeliveryNotes(p.orderNotes).phone : '';
  const [splitMode, setSplitMode] = useState(false);
  const [splitAmounts, setSplitAmounts] = useState<Record<SplitTenderInput['payment_method'], number>>({ cash: 0, card: 0, transfer: 0 });
  const armedRef = useRef(false);
  const sawCompletingRef = useRef(false);

  const isManualMethod = paymentMethod === 'instapay' || paymentMethod === 'bank_transfer';
  const manualMethod = isManualMethod ? paymentMethod as ManualPaymentMethod : null;
  const manualDestination = paymentMethod === 'instapay' ? p.instapayHandle : paymentMethod === 'bank_transfer' ? p.bankTransferDetails : null;
  const manualConfigured = Boolean(p.manualTransferEnabled && manualDestination);
  const [manualReference, setManualReference] = useState('');
  const [manualSender, setManualSender] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [manualApprovalId, setManualApprovalId] = useState<string | null>(null);
  const [manualApprovalStatus, setManualApprovalStatus] = useState<ManualPaymentApprovalStatus | null>(null);
  const [manualApprovalError, setManualApprovalError] = useState('');
  const [manualRequesting, setManualRequesting] = useState(false);

  const splitPayments = useMemo<SplitTenderInput[]>(() => SPLIT_METHODS
    .map((payment_method) => ({ payment_method, amount: Number(splitAmounts[payment_method] || 0) }))
    .filter((entry) => entry.amount > 0), [splitAmounts]);
  const splitPaidCents = splitPayments.reduce((sum, entry) => sum + Math.round(entry.amount * 100), 0);
  const totalCents = Math.round(p.total * 100);
  const splitRemaining = Math.max(0, totalCents - splitPaidCents) / 100;
  const splitOver = Math.max(0, splitPaidCents - totalCents) / 100;
  const splitValid = splitPayments.length >= 2 && splitPaidCents === totalCents;
  const entered = splitMode ? splitPaidCents / 100 : Math.max(0, p.paidAmount);
  const remaining = splitMode ? splitRemaining : Math.max(0, totalCents - Math.round(entered * 100)) / 100;
  const showAllocation = splitMode || (!isManualMethod && paymentMethod !== 'credit');
  const billItems: NonNullable<PaymentPanelProps['checkoutItems']> = p.checkoutItems ?? p.cart.map((item) => ({
    name: item.product.name,
    qty: item.quantity,
    price: item.unit_price,
    discount: item.discount_amount || 0,
    total: item.quantity * item.unit_price - (item.discount_amount || 0),
  }));

  useEffect(() => {
    if (p.completing) sawCompletingRef.current = true;
    if (!p.completing && sawCompletingRef.current && armedRef.current) {
      clearArmedSplitTender();
      armedRef.current = false;
      sawCompletingRef.current = false;
    }
  }, [p.completing]);

  useEffect(() => () => {
    clearArmedSplitTender();
    clearArmedManualPaymentApproval();
  }, []);

  useEffect(() => {
    clearArmedManualPaymentApproval();
    setManualApprovalId(null);
    setManualApprovalStatus(null);
    setManualApprovalError('');
  }, [p.branchId, paymentMethod, p.total]);

  useEffect(() => {
    if (!manualApprovalId || manualApprovalStatus !== 'pending') return;
    let cancelled = false;

    const check = async () => {
      const result = await getManualPaymentApprovalStatus(manualApprovalId);
      if (cancelled) return;
      if (result.error) {
        setManualApprovalError(result.error);
        return;
      }
      if (result.status) {
        setManualApprovalStatus(result.status);
        setManualApprovalError('');
      }
    };

    const timer = window.setInterval(() => { void check(); }, 3_000);
    void check();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [manualApprovalId, manualApprovalStatus]);

  useEffect(() => {
    if (paymentMethod === 'credit' && !creditAllowed) {
      onPaymentMethodChange('cash');
    }
  }, [creditAllowed, paymentMethod, onPaymentMethodChange]);

  const toggleSplit = () => {
    clearArmedSplitTender();
    armedRef.current = false;
    sawCompletingRef.current = false;
    const next = !splitMode;
    setSplitMode(next);
    if (next) {
      p.onPaymentMethodChange('cash');
      p.onPaidAmountChange(p.total);
      setSplitAmounts({ cash: 0, card: 0, transfer: 0 });
    }
  };

  const setSplitAmount = (method: SplitTenderInput['payment_method'], value: number) => {
    setSplitAmounts((prev) => ({ ...prev, [method]: Math.max(0, Number.isFinite(value) ? Math.round(value * 100) / 100 : 0) }));
  };

  const fillRemaining = (method: SplitTenderInput['payment_method']) => {
    const other = SPLIT_METHODS
      .filter((entry) => entry !== method)
      .reduce((sum, entry) => sum + Number(splitAmounts[entry] || 0), 0);
    setSplitAmount(method, Math.max(0, Number((p.total - other).toFixed(2))));
  };

  const requestManualApproval = async () => {
    if (!manualMethod || !manualConfigured || manualRequesting) return;
    const reference = manualReference.trim();
    if (reference.length < 3) {
      setManualApprovalError(isAr ? 'أدخل رقم أو مرجع التحويل أولًا.' : 'Enter the transfer reference first.');
      return;
    }

    p.onPaidAmountChange(p.total);
    setManualRequesting(true);
    setManualApprovalError('');
    const result = await requestManualPaymentApproval({
      branchId: p.branchId,
      method: manualMethod,
      amount: p.total,
      reference,
      senderName: manualSender,
      note: manualNote,
    });
    setManualRequesting(false);

    if (result.error || !result.requestId) {
      setManualApprovalError(result.error || (isAr ? 'تعذر إرسال طلب التأكيد.' : 'Could not request confirmation.'));
      return;
    }

    setManualApprovalId(result.requestId);
    setManualApprovalStatus(result.status || 'pending');
  };

  const refreshManualApproval = async () => {
    if (!manualApprovalId) return;
    const result = await getManualPaymentApprovalStatus(manualApprovalId);
    if (result.error) setManualApprovalError(result.error);
    else {
      setManualApprovalStatus(result.status);
      setManualApprovalError('');
    }
  };

  const complete = () => {
    if (!splitMode && p.paymentMethod === 'credit' && !creditAllowed) {
      return;
    }
    if (!splitMode && isManualMethod) {
      if (
        !manualMethod
        || !manualConfigured
        || !manualApprovalId
        || manualApprovalStatus !== 'approved'
        || manualReference.trim().length < 3
      ) {
        return;
      }
      armManualPaymentApproval({
        requestId: manualApprovalId,
        method: manualMethod,
        amount: p.total,
        reference: manualReference.trim(),
      });
      p.onPaidAmountChange(p.total);
    }
    if (splitMode) {
      if (!splitValid) return;
      armSplitTender(splitPayments);
      armedRef.current = true;
      window.setTimeout(() => {
        if (armedRef.current && !sawCompletingRef.current) {
          clearArmedSplitTender();
          armedRef.current = false;
        }
      }, 15_500);
    } else {
      clearArmedSplitTender();
      if (!isManualMethod) clearArmedManualPaymentApproval();
    }
    p.onComplete();
  };

  const back = () => {
    clearArmedSplitTender();
    clearArmedManualPaymentApproval();
    armedRef.current = false;
    p.onBack();
  };

  return (
    <div data-testid="pos-payment-panel" className="flex h-full min-h-0 flex-col bg-ui-page">
      <div className="flex items-center justify-between border-b border-ui-border bg-ui-surface px-4 py-4">
        <button type="button" aria-label={isAr ? 'العودة للطلب' : 'Back to order'} onClick={back} className="flex h-11 w-11 items-center justify-center rounded-xl hover:bg-ui-page-alt">
          <ArrowLeft className={`h-5 w-5 ${isAr ? '' : 'rotate-180'}`} />
        </button>
        <div className="text-center">
          <p className="text-xs font-bold text-ui-subtle">{t('payOrder')}</p>
          <p className="text-lg font-black text-ui-text">{p.activeOrderNumber ? `#${p.activeOrderNumber}` : ''}</p>
        </div>
        <div className="w-11" />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-2xl space-y-4">
          <div className="rounded-3xl border border-ui-border bg-ui-surface p-5 shadow-ui-sm">
            <div className="flex flex-wrap items-center gap-3 text-sm font-black text-ui-text">
              <Tag className="h-5 w-5 text-ui-accent" />
              {p.currentBranchName}
              <span className="rounded-xl bg-ui-page-alt px-3 py-1.5">{orderTypeLabel(t, p.orderType)}</span>
              {p.activeTable && (
                <span className="flex items-center gap-1 rounded-xl bg-ui-success/10 px-3 py-1.5 text-ui-success">
                  <UtensilsCrossed className="h-4 w-4" />
                  {p.activeTable.name}
                </span>
              )}
              {plate && (
                <span className="flex items-center gap-1 rounded-xl bg-ui-info/10 px-3 py-1.5 text-ui-info">
                  <Car className="h-4 w-4" />
                  {plate}
                </span>
              )}
              {deliveryPhone && (
                <span className="flex items-center gap-1 rounded-xl bg-ui-info/10 px-3 py-1.5 text-ui-info">
                  <Bike className="h-4 w-4" />
                  {deliveryPhone}
                </span>
              )}
              {customerName && (
                <span className="flex items-center gap-1 rounded-xl bg-ui-page-alt px-3 py-1.5 text-ui-accent">
                  <Users className="h-4 w-4" />
                  {customerName}
                </span>
              )}
            </div>
            {p.orderType === 'dine_in' && (
              <label className="mt-4 flex items-center gap-2 text-xs font-bold text-ui-muted">
                <Users className="h-4 w-4" />
                {isAr ? 'عدد الأشخاص' : 'Guests'}
                <input
                  type="number"
                  min={1}
                  disabled={p.canEditOrder === false}
                  value={p.guestCount || ''}
                  onChange={(e) => p.onGuestCountChange(parseInt(e.target.value) || null)}
                  className="w-20 rounded-xl border border-ui-border bg-ui-surface-raised px-3 py-2 text-center text-ui-text"
                />
              </label>
            )}
          </div>

          <div data-testid="pos-payment-receipt" className="rounded-3xl border border-ui-border bg-ui-surface p-5 shadow-ui-sm">
            <p className="mb-1 text-xs font-black text-ui-muted">{isAr ? 'الفاتورة' : 'Receipt'}</p>
            {billItems.length === 0 ? (
              <p className="py-6 text-center text-sm text-ui-muted">{t('emptyCart')}</p>
            ) : (
              <ul className="divide-y divide-ui-border/60">
                {billItems.map((item, index) => (
                  <li key={index} className="flex items-start gap-2 py-2">
                    <span className="pt-0.5 text-xs font-black text-ui-subtle">{item.qty}×</span>
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-xs font-bold text-ui-text">{item.name}</p>
                      <p className="text-[10px] text-ui-subtle">
                        {formatFinancialCurrency(item.price, p.currency, lang)}
                        {!!item.discount && <span className="text-ui-danger"> {' '}−{formatFinancialCurrency(item.discount, p.currency, lang)}</span>}
                      </p>
                    </div>
                    <span className="pt-0.5 text-xs font-black">{formatFinancialCurrency(item.total, p.currency, lang)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div data-testid="pos-payment-totals" className="rounded-3xl border border-ui-border bg-ui-surface p-5 shadow-ui-sm">
            <div className="space-y-2 text-sm">
              <div className="flex items-center justify-between"><span className="text-ui-muted">{t('subtotal')}</span><span className="font-bold">{formatFinancialCurrency(p.subtotal, p.currency, lang)}</span></div>
              {p.discountValue > 0 && <div className="flex items-center justify-between"><span className="text-ui-muted">{t('discount')}</span><span className="font-bold text-ui-danger">−{formatFinancialCurrency(p.discountValue, p.currency, lang)}</span></div>}
              {p.taxAmount > 0 && <div className="flex items-center justify-between"><span className="text-ui-muted">{t('tax')}</span><span className="font-bold">{formatFinancialCurrency(p.taxAmount, p.currency, lang)}</span></div>}
              {!!p.deliveryFee && <div className="flex items-center justify-between"><span>{isAr ? 'رسوم التوصيل' : 'Delivery fee'}</span><span className="font-bold">{formatFinancialCurrency(p.deliveryFee, p.currency, lang)}</span></div>}
              <div className="flex items-center justify-between border-t border-ui-border pt-2 text-base"><span className="font-black">{t('total')}</span><span className="font-black text-ui-accent">{formatFinancialCurrency(p.total, p.currency, lang)}</span></div>
            </div>
          </div>

          {p.canEditOrder !== false && <CashierDiscountApprovalCard
            subtotal={p.subtotal}
            branchId={p.branchId}
            orderId={p.activeOrderId}
            cart={cartToItems(p.cart)}
            currentType={p.discountType}
            ar={isAr}
            canDirectDiscount={p.canDirectDiscount === true}
            onApproved={(type, amount) => {
              p.onDiscountTypeChange(type);
              p.onDiscountAmountChange(amount);
            }}
          />}

          <button
            type="button"
            data-testid="pos-payment-split-toggle"
            aria-pressed={splitMode}
            onClick={toggleSplit}
            className={`flex w-full items-center justify-between rounded-2xl border-2 p-4 text-start transition ${splitMode ? 'border-ui-primary bg-ui-primary-soft' : 'border-ui-border bg-ui-surface'}`}
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-ui-page-alt text-ui-accent"><SplitSquareHorizontal className="h-5 w-5" /></div>
              <div>
                <p className="text-sm font-black text-ui-text">{isAr ? 'تقسيم الدفع' : 'Split payment'}</p>
                <p className="mt-1 text-xs text-ui-subtle">{isAr ? 'مثال: جزء كاش + جزء فيزا' : 'Example: part cash + part card'}</p>
              </div>
            </div>
            <span className={`rounded-full px-3 py-1 text-[10px] font-black ${splitMode ? 'bg-ui-primary text-ui-primary-fg' : 'bg-ui-page-alt text-ui-muted'}`}>{splitMode ? (isAr ? 'مفعّل' : 'ON') : (isAr ? 'اختيار' : 'Choose')}</span>
          </button>

          {splitMode ? (
            <div data-testid="pos-split-payment-editor" className="space-y-3 rounded-2xl border border-ui-primary/30 bg-ui-surface p-3 sm:p-5">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-black text-ui-text">{isAr ? 'وزّع قيمة الفاتورة' : 'Allocate invoice total'}</p>
                  <p className="text-xs text-ui-subtle">{isAr ? 'يجب استخدام طريقتين دفع على الأقل' : 'Use at least two payment methods'}</p>
                </div>
                <span className="text-lg font-black text-ui-accent">{formatFinancialCurrency(p.total, p.currency, lang)}</span>
              </div>

              {SPLIT_METHODS.map((method) => (
                <div key={method} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl bg-ui-page-alt p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,130px)_auto]">
                  <div className="col-span-2 flex min-w-0 items-center gap-2 text-sm font-semibold text-ui-text sm:col-span-1">
                    {method === 'cash' ? <Banknote className="h-5 w-5 text-ui-success" /> : method === 'card' ? <CreditCard className="h-5 w-5 text-ui-accent" /> : <Smartphone className="h-5 w-5 text-ui-info" />}
                    <span>{method === 'card' && isAr ? 'فيزا / بطاقة' : t(method)}</span>
                  </div>
                  <input
                    data-testid={`pos-split-payment-${method}`}
                    aria-label={t(method)}
                    type="number"
                    min={0}
                    step="0.01"
                    value={splitAmounts[method] || ''}
                    onChange={(event) => setSplitAmount(method, parseFloat(event.target.value) || 0)}
                    className="h-11 min-w-0 rounded-xl border border-ui-border bg-ui-surface px-3 text-end text-sm font-black text-ui-text outline-none focus:border-ui-primary"
                  />
                  <button type="button" onClick={() => fillRemaining(method)}
                    aria-label={isAr ? `المتبقي — ${t(method)}` : `Remaining — ${t(method)}`}
                    className="min-h-11 rounded-lg border border-ui-border bg-ui-surface px-3 text-xs font-semibold text-ui-accent">
                    {isAr ? 'المتبقي' : 'Remaining'}
                  </button>
                </div>
              ))}

              <div className={`rounded-2xl p-3 text-xs font-black ${splitValid ? 'bg-ui-success/10 text-ui-success' : splitOver > 0 ? 'bg-ui-danger/10 text-ui-danger' : 'bg-ui-warning/10 text-ui-warning'}`}>
                {splitValid
                  ? (isAr ? 'التقسيم مكتمل ومتطابق مع إجمالي الفاتورة.' : 'Payment split matches the invoice total.')
                  : splitOver > 0
                    ? `${isAr ? 'زيادة' : 'Over'}: ${formatFinancialCurrency(splitOver, p.currency, lang)}`
                    : splitRemaining > 0
                      ? (isAr ? 'وزّع المبلغ المتبقي قبل التأكيد.' : 'Allocate the remaining amount before confirming.')
                      : (isAr ? 'استخدم طريقتين للدفع على الأقل.' : 'Use at least two payment methods.')}
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                {METHODS.map((m) => {
                  const isCreditBlocked = m === 'credit' && !creditAllowed;
                  const isManual = m === 'instapay' || m === 'bank_transfer';
                  const destinationReady = m === 'instapay' ? Boolean(p.instapayHandle) : m === 'bank_transfer' ? Boolean(p.bankTransferDetails) : true;
                  const isManualBlocked = isManual && (!p.manualTransferEnabled || !destinationReady);
                  const blocked = isCreditBlocked || isManualBlocked;
                  const label = m === 'credit'
                    ? (isAr ? 'آجل موظف' : 'Employee Credit')
                    : m === 'card'
                      ? (isAr ? 'فيزا / بطاقة' : 'Card')
                      : m === 'instapay'
                        ? 'InstaPay'
                        : m === 'bank_transfer'
                          ? (isAr ? 'تحويل بنكي' : 'Bank Transfer')
                          : t(m);
                  return (
                    <button
                      data-testid={`pos-payment-method-${m}`}
                      key={m}
                      disabled={blocked}
                      aria-disabled={blocked}
                      title={
                        isCreditBlocked
                          ? (isAr ? 'الدفع الآجل متاح للموظفين فقط' : 'Credit payment is available to employees only')
                          : isManualBlocked
                            ? (isAr ? 'فعّل بيانات التحويل من إعدادات الفرع أولًا' : 'Configure manual transfers in branch settings first')
                            : undefined
                      }
                      onClick={() => {
                        if (!blocked) {
                          p.onPaymentMethodChange(m);
                          if (isManual) p.onPaidAmountChange(p.total);
                        }
                      }}
                      className={`flex min-h-24 flex-col items-center justify-center gap-2 rounded-2xl border-2 bg-ui-surface text-sm font-black shadow-ui-sm transition ${blocked ? 'cursor-not-allowed opacity-45' : 'active:scale-[.98]'} ${p.paymentMethod === m ? 'border-ui-primary bg-ui-primary-soft text-ui-accent shadow-ui-lg' : 'border-ui-border text-ui-muted'}`}
                    >
                      {ICONS[m]}
                      {label}
                      {p.paymentMethod === m && <CheckCircle2 className="h-4 w-4 text-ui-accent" />}
                    </button>
                  );
                })}
              </div>

              {!creditAllowed && (
                <div className="rounded-2xl border border-ui-warning/30 bg-ui-warning/10 px-4 py-3 text-xs font-bold text-ui-warning">
                  {isAr
                    ? 'الدفع الآجل ممنوع لغير الموظفين. اختر حساب عميل مصنف «موظف» لتفعيل الآجل.'
                    : 'Credit payment is blocked for non-employees. Select a customer classified as Employee to enable credit.'}
                </div>
              )}

              {isManualMethod && (
                <div data-testid="pos-manual-payment-card" className="space-y-4 rounded-3xl border border-ui-primary/30 bg-ui-surface p-5 shadow-ui-sm">
                  <div className="flex items-start gap-3">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-ui-primary-soft text-ui-accent">
                      {paymentMethod === 'instapay' ? <Smartphone className="h-5 w-5" /> : <Landmark className="h-5 w-5" />}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-black text-ui-text">
                        {paymentMethod === 'instapay' ? 'InstaPay' : (isAr ? 'التحويل البنكي' : 'Bank Transfer')}
                      </p>
                      <p className="mt-1 whitespace-pre-wrap break-words text-xs font-bold text-ui-muted">
                        {manualDestination || (isAr ? 'لم يتم ضبط بيانات الاستلام.' : 'Payment destination is not configured.')}
                      </p>
                    </div>
                  </div>

                  <div className="rounded-2xl bg-ui-page-alt p-3">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-bold text-ui-muted">{isAr ? 'المبلغ المطلوب تحويله' : 'Amount to transfer'}</span>
                      <span className="text-lg font-black text-ui-accent">{formatFinancialCurrency(p.total, p.currency, lang)}</span>
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1.5">
                      <span className="text-xs font-black text-ui-muted">{isAr ? 'رقم / مرجع التحويل' : 'Transfer reference'}</span>
                      <input
                        data-testid="pos-manual-payment-reference"
                        value={manualReference}
                        onChange={(e) => setManualReference(e.target.value)}
                        disabled={manualApprovalStatus === 'approved'}
                        className="h-11 w-full rounded-xl border border-ui-border bg-ui-page-alt px-3 text-sm font-bold text-ui-text outline-none focus:border-ui-primary"
                        placeholder={isAr ? 'مثال: 839201' : 'e.g. 839201'}
                      />
                    </label>
                    <label className="space-y-1.5">
                      <span className="text-xs font-black text-ui-muted">{isAr ? 'اسم المحوّل (اختياري)' : 'Sender name (optional)'}</span>
                      <input
                        value={manualSender}
                        onChange={(e) => setManualSender(e.target.value)}
                        disabled={manualApprovalStatus === 'approved'}
                        className="h-11 w-full rounded-xl border border-ui-border bg-ui-page-alt px-3 text-sm font-bold text-ui-text outline-none focus:border-ui-primary"
                      />
                    </label>
                  </div>

                  <label className="space-y-1.5">
                    <span className="text-xs font-black text-ui-muted">{isAr ? 'ملاحظة (اختياري)' : 'Note (optional)'}</span>
                    <input
                      value={manualNote}
                      onChange={(e) => setManualNote(e.target.value)}
                      disabled={manualApprovalStatus === 'approved'}
                      className="h-11 w-full rounded-xl border border-ui-border bg-ui-page-alt px-3 text-sm font-bold text-ui-text outline-none focus:border-ui-primary"
                    />
                  </label>

                  {manualApprovalStatus && (
                    <div className={`flex items-center gap-2 rounded-2xl px-3 py-3 text-xs font-black ${
                      manualApprovalStatus === 'approved'
                        ? 'bg-ui-success/10 text-ui-success'
                        : manualApprovalStatus === 'rejected' || manualApprovalStatus === 'expired'
                          ? 'bg-ui-danger/10 text-ui-danger'
                          : 'bg-ui-warning/10 text-ui-warning'
                    }`}>
                      {manualApprovalStatus === 'approved'
                        ? <CheckCircle2 className="h-4 w-4" />
                        : manualApprovalStatus === 'pending'
                          ? <Clock3 className="h-4 w-4" />
                          : <RefreshCw className="h-4 w-4" />}
                      <span>
                        {manualApprovalStatus === 'approved'
                          ? (isAr ? 'تم تأكيد التحويل من المدير. يمكنك إتمام البيع.' : 'Manager confirmed the transfer. You can complete the sale.')
                          : manualApprovalStatus === 'pending'
                            ? (isAr ? 'بانتظار تأكيد المدير من مركز الموافقات.' : 'Waiting for manager confirmation in Approval Center.')
                            : manualApprovalStatus === 'rejected'
                              ? (isAr ? 'تم رفض التحويل. راجع المرجع وأرسل طلبًا جديدًا.' : 'Transfer was rejected. Check the reference and submit again.')
                              : (isAr ? 'انتهت صلاحية طلب التأكيد. أرسل طلبًا جديدًا.' : 'Confirmation request expired. Submit a new request.')}
                      </span>
                    </div>
                  )}

                  {manualApprovalError && (
                    <div className="rounded-2xl bg-ui-danger/10 px-3 py-3 text-xs font-bold text-ui-danger">
                      {manualApprovalError}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      onClick={() => void requestManualApproval()}
                      disabled={!manualConfigured || manualRequesting || manualReference.trim().length < 3 || manualApprovalStatus === 'pending' || manualApprovalStatus === 'approved'}
                    >
                      {manualRequesting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                      {isAr ? 'إرسال للتأكيد' : 'Request confirmation'}
                    </Button>
                    {manualApprovalId && (
                      <Button type="button" variant="outline" onClick={() => void refreshManualApproval()}>
                        <RefreshCw className="h-4 w-4" />
                        {isAr ? 'تحديث الحالة' : 'Refresh status'}
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {!isManualMethod && p.paymentMethod !== 'credit' && (
                <div className="rounded-3xl border border-ui-border bg-ui-surface p-5 shadow-ui-sm">
                  <label htmlFor="pos-payment-entered" className="mb-2 block text-xs font-black text-ui-muted">
                    {isAr ? 'المبلغ المُدخل' : 'Amount entered'}
                  </label>
                  <input
                    id="pos-payment-entered"
                    type="number"
                    value={p.paidAmount || ''}
                    onChange={(e) => p.onPaidAmountChange(parseFloat(e.target.value) || 0)}
                    className="h-16 w-full rounded-2xl border border-ui-border bg-ui-page-alt text-center text-3xl font-black text-ui-text outline-none focus:border-ui-primary focus:ring-2 focus:ring-ui-ring"
                  />
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button onClick={() => p.onPaidAmountChange(p.total)} className="rounded-xl bg-ui-success/10 px-4 py-2.5 text-xs font-black text-ui-success">{isAr ? 'بالضبط' : 'Exact'}</button>
                    <button onClick={() => p.onPaidAmountChange(round)} className="rounded-xl bg-ui-page-alt px-4 py-2.5 text-xs font-black text-ui-muted">{formatFinancialCurrency(round, p.currency, lang)}</button>
                    {quick.map((v) => <button key={v} onClick={() => p.onPaidAmountChange(p.paidAmount + v)} className="rounded-xl bg-ui-page-alt px-4 py-2.5 text-xs font-black text-ui-muted">+{v}</button>)}
                  </div>
                  {p.change > 0 && <div className="mt-3 flex justify-between rounded-2xl bg-ui-success/10 p-4 text-sm font-black text-ui-success"><span>{t('change')}</span><span>{formatFinancialCurrency(p.change, p.currency, lang)}</span></div>}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <div className="border-t border-ui-border bg-ui-surface p-4">
        <div className="mx-auto max-w-2xl">
          <dl data-testid="pos-payment-allocation" className="mb-3 grid grid-cols-[repeat(auto-fit,minmax(5rem,1fr))] gap-2 text-sm">
            <div>
              <dt className="text-xs font-bold text-ui-muted">{isAr ? 'إجمالي الفاتورة' : 'Invoice total'}</dt>
              <dd className="font-black tabular-nums text-ui-accent">{formatFinancialCurrency(p.total, p.currency, lang)}</dd>
            </div>
            {showAllocation && <>
              <div>
                <dt className="text-xs font-bold text-ui-muted">{splitMode ? (isAr ? 'المبلغ الموزع' : 'Allocated') : (isAr ? 'المبلغ المُدخل' : 'Amount entered')}</dt>
                <dd className="font-black tabular-nums">{formatFinancialCurrency(entered, p.currency, lang)}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold text-ui-muted">{isAr ? 'المتبقي للتحصيل' : 'Remaining to collect'}</dt>
                <dd className="font-black tabular-nums">{formatFinancialCurrency(remaining, p.currency, lang)}</dd>
              </div>
            </>}
          </dl>
          <Button
            data-testid="pos-payment-confirm"
            size="lg"
            className="w-full !min-h-14 !rounded-2xl !bg-ui-success text-lg font-black shadow-ui-xl"
            onClick={complete}
            disabled={
              p.completing
              || !p.canComplete
              || (splitMode && !splitValid)
              || (!splitMode && p.paymentMethod === 'credit' && !creditAllowed)
              || (!splitMode && p.paymentMethod !== 'credit' && !isManualMethod && p.total > 0 && p.paidAmount <= 0)
              || (!splitMode && isManualMethod && (!manualConfigured || manualApprovalStatus !== 'approved' || !manualApprovalId))
            }
          >
            {p.completing
              ? (isAr ? 'جاري المعالجة...' : 'Processing...')
              : splitMode
                ? (isAr ? 'تأكيد الدفع المقسّم' : 'Confirm Split Payment')
                : (isAr ? 'تأكيد الدفع' : 'Confirm Payment')}
          </Button>
        </div>
      </div>
    </div>
  );
}
