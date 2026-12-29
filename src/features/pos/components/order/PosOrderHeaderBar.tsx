import { useMemo } from 'react';
import {
  Utensils,
  Clock,
  ArrowRightLeft,
  ChefHat,
  Banknote,
  Pause,
  Printer,
  UserPlus,
  User,
  ShoppingBag,
  Bike,
} from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { formatCurrency } from '@/lib/format';
import type { DiningTable, OrderType } from '@/lib/types';
import type { KitchenStationDispatchSummary, OrderKitchenSend } from '../../types';
import { orderTypeLabel } from '../../utils/format';
import { usePosPermissions } from '../../hooks/usePosPermissions';

interface PosOrderHeaderBarProps {
  orderNumber: string | null;
  orderId: string | null;
  branchName?: string | null;
  activeTable: DiningTable | null;
  orderType: OrderType;
  itemsCount: number;
  canPrintReceipt: boolean;
  canModifyOrder: boolean;
  total: number;
  currency: string;
  createdAt: string | null;
  kitchenSends: OrderKitchenSend[];
  kitchenSending: boolean;
  completing: boolean;
  hasUnsentItems: boolean;
  kitchenDispatch?: KitchenStationDispatchSummary | null;
  manualKitchenStations?: string[];
  onPrintKitchenStation?: (station: string) => void;
  customerName?: string | null;
  operatorName?: string | null;
  onOpenTransferModal?: () => void;
  onOpenCustomer: () => void;
  onHoldOrder: () => void;
  onSendKitchen: () => void;
  onPrint: () => void;
  onPay: () => void;
}

export function PosOrderHeaderBar({
  orderNumber,
  orderId,
  branchName,
  activeTable,
  orderType,
  itemsCount,
  canPrintReceipt,
  canModifyOrder,
  total,
  currency,
  createdAt,
  kitchenSends,
  kitchenSending,
  completing,
  hasUnsentItems,
  kitchenDispatch,
  manualKitchenStations = [],
  onPrintKitchenStation,
  customerName,
  operatorName,
  onOpenTransferModal,
  onOpenCustomer,
  onHoldOrder,
  onSendKitchen,
  onPrint,
  onPay,
}: PosOrderHeaderBarProps) {
  const { t, lang } = useLanguage();
  const isAr = lang === 'ar';
  const perms = usePosPermissions();

  const elapsedText = useMemo(() => {
    if (!createdAt) return null;
    const diff = Math.max(1, Math.round((Date.now() - new Date(createdAt).getTime()) / (1000 * 60)));
    return isAr ? `منذ ${diff} دقيقة` : `${diff}m ago`;
  }, [createdAt, isAr]);

  const hasSent = kitchenSends.length > 0;
  const canPrintSentReceipt = hasSent && canPrintReceipt;
  const kitchenActionBusy = kitchenSending || completing;
  const queuedCount = kitchenDispatch?.stations.filter((station) => station.state === 'queued').length ?? 0;
  const hasDispatchWarning = kitchenDispatch?.status === 'partial' || kitchenDispatch?.status === 'failed';

  return (
    <div data-testid="pos-top-action-bar" className="flex flex-wrap items-center justify-between gap-2 border-b border-ui-border bg-ui-page px-3 py-2 text-xs select-none">
      <div className="flex items-center gap-2 flex-wrap min-w-0">
        {activeTable ? (
          <div className="flex items-center gap-1.5 rounded-xl bg-ui-primary px-2.5 py-1 text-ui-primary-fg font-black shadow-ui-xs shrink-0">
            <Utensils className="h-3.5 w-3.5" />
            <span>{activeTable.name}</span>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 rounded-xl bg-ui-page-alt border border-ui-border px-2.5 py-1 text-ui-text font-black shrink-0">
            {orderType === 'delivery' ? <Bike className="h-3.5 w-3.5" /> : <ShoppingBag className="h-3.5 w-3.5" />}
            <span>{orderTypeLabel(t, orderType)}</span>
          </div>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-ui-text font-black">
          <span>{orderNumber ? `#${orderNumber}` : t('newOrder')}</span>
        </div>
        <span className="text-ui-muted">·</span>
        <span className="text-ui-muted font-bold">{itemsCount} {isAr ? 'صنف' : 'items'}</span>
        <span className="text-ui-muted">·</span>
        <span className="text-ui-text font-black tabular-nums">{formatCurrency(total, currency, lang)}</span>
        {elapsedText && <><span className="text-ui-muted">·</span><span className="flex items-center gap-1 text-ui-subtle font-semibold"><Clock className="h-3 w-3" />{elapsedText}</span></>}
        {operatorName && <><span className="text-ui-muted">·</span><span className="flex min-w-0 items-center gap-1 font-bold text-ui-muted"><User className="h-3 w-3 shrink-0" /><span className="max-w-[min(140px,38vw)] truncate">{operatorName}</span></span></>}
        {branchName && (
          <span className="max-w-[12rem] truncate rounded-lg border border-ui-border px-2 py-0.5 font-semibold text-ui-muted"
            title={branchName}>{isAr ? 'الفرع' : 'Branch'}: {branchName}</span>
        )}
        {itemsCount > 0 && (
          <div role="status" className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-lg border border-ui-border bg-ui-surface px-2 py-0.5 font-semibold text-ui-text">
              {orderId ? (isAr ? 'طلب محفوظ' : 'Saved order') : (isAr ? 'طلب غير محفوظ' : 'Unsaved order')}
            </span>
            <span className="inline-flex items-center gap-1 rounded-lg border border-ui-border bg-ui-surface px-2 py-0.5 font-semibold text-ui-text">
              <ChefHat aria-hidden="true" className="h-3 w-3" />
              {hasSent
                ? hasUnsentItems ? (isAr ? 'إضافات بانتظار الإرسال' : 'Additions awaiting send') : (isAr ? 'الإرسال للمطبخ مسجل' : 'Kitchen send recorded')
                : (isAr ? 'بانتظار الإرسال للمطبخ' : 'Awaiting kitchen send')}
            </span>
            {queuedCount > 0 && (
              <span className="rounded-lg border border-ui-border bg-ui-surface px-2 py-0.5 font-semibold text-ui-text">
                {isAr ? 'محطات أُضيفت للطابور' : 'Stations queued'}: {queuedCount}
              </span>
            )}
          </div>
        )}
        {hasDispatchWarning && (
          <span
            role="alert"
            data-testid="pos-kitchen-dispatch-warning"
            className="rounded-lg border border-red-500/30 bg-red-500/10 px-2 py-0.5 font-semibold text-ui-danger"
          >
            {isAr ? 'توجيه الطباعة غير مكتمل' : 'Print dispatch incomplete'}
            {kitchenDispatch.failed_stations.length > 0 && (isAr
              ? ` — محطات لم تستلم: ${kitchenDispatch.failed_stations.join('، ')}`
              : ` — Failed stations: ${kitchenDispatch.failed_stations.join(', ')}`)}
            {kitchenDispatch.missing_station_items > 0 && (isAr
              ? ` — أصناف بلا محطة: ${kitchenDispatch.missing_station_items}`
              : ` — Items without a station: ${kitchenDispatch.missing_station_items}`)}
          </span>
        )}
      </div>

      <div className="grid w-full min-w-0 grid-cols-[repeat(auto-fit,minmax(86px,1fr))] gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:shrink-0 [&>button]:min-h-11 [&>button]:min-w-0 [&>button]:justify-center sm:[&>button]:min-h-0">
        {perms.canManageCustomer && canModifyOrder && (
          <button
            data-testid="pos-top-action-customer"
            type="button"
            onClick={onOpenCustomer}
            className="flex items-center gap-1 rounded-xl border border-ui-border bg-ui-surface px-2.5 py-1.5 font-black text-ui-text hover:border-ui-primary hover:text-ui-primary hover:bg-ui-primary-soft transition active:scale-95 shadow-ui-xs"
          >
            <UserPlus className="h-3.5 w-3.5 text-ui-primary" />
            <span className="max-w-[min(140px,38vw)] truncate">{customerName || (isAr ? 'إضافة عميل' : 'Customer')}</span>
          </button>
        )}

        {perms.canTransferOrder && activeTable && orderId && onOpenTransferModal && (
          <button
            data-testid="pos-top-action-merge-transfer"
            aria-label={isAr ? 'دمج أو نقل' : 'Merge or transfer'}
            type="button"
            onClick={onOpenTransferModal}
            className="flex items-center gap-1 rounded-xl border border-ui-border bg-ui-surface px-2.5 py-1.5 font-black text-ui-text hover:border-ui-primary hover:text-ui-primary hover:bg-ui-primary-soft transition active:scale-95 shadow-ui-xs"
          >
            <ArrowRightLeft className="h-3.5 w-3.5 text-ui-primary" />
            <span className="inline">{isAr ? 'دمج / نقل' : 'Merge / Transfer'}</span>
          </button>
        )}

        {perms.canPrint && canPrintSentReceipt && (
          <button
            data-testid="pos-action-print"
            aria-label={isAr ? 'طباعة' : 'Print'}
            type="button"
            onClick={onPrint}
            className="flex items-center gap-1 rounded-xl border border-ui-border bg-ui-surface px-2.5 py-1.5 font-black text-ui-text hover:bg-ui-page-alt transition active:scale-95 shadow-ui-xs"
          >
            <Printer className="h-3.5 w-3.5 text-ui-primary" />
            <span className="inline">{isAr ? 'طباعة' : 'Print'}</span>
          </button>
        )}

        {perms.canPrintKitchen && onPrintKitchenStation && manualKitchenStations.map(station => (
          <button key={station} type="button" disabled={kitchenActionBusy}
            data-testid={`pos-action-print-kitchen-${station}`}
            onClick={() => onPrintKitchenStation(station)}
            className="flex items-center gap-1 rounded-xl border border-ui-border bg-ui-surface px-2.5 py-1.5 font-black text-ui-text hover:bg-ui-page-alt transition active:scale-95 shadow-ui-xs">
            <Printer className="h-3.5 w-3.5 text-ui-primary" />
            {isAr ? `طباعة المحطة: ${station}` : `Print station: ${station}`}
          </button>
        ))}

        {perms.canHoldOrder && itemsCount > 0 && (
          <button
            data-testid="pos-action-hold"
            aria-label={isAr ? 'تعليق' : 'Hold'}
            type="button"
            onClick={onHoldOrder}
            className="flex items-center gap-1 rounded-xl border border-ui-border bg-ui-surface px-2.5 py-1.5 font-black text-ui-text hover:bg-ui-page-alt transition active:scale-95 shadow-ui-xs"
          >
            <Pause className="h-3.5 w-3.5 text-amber-600" />
            <span className="inline">{isAr ? 'تعليق' : 'Hold'}</span>
          </button>
        )}

        {perms.canSendKitchen && itemsCount > 0 && (
          <button
            data-testid="pos-action-send-kitchen"
            type="button"
            onClick={onSendKitchen}
            disabled={kitchenActionBusy}
            aria-busy={kitchenActionBusy}
            className="flex items-center gap-1 rounded-xl bg-amber-500 px-2.5 py-1.5 font-black text-xs text-white transition hover:bg-amber-600 active:scale-95 shadow-ui-xs shadow-amber-500/20 disabled:cursor-wait disabled:opacity-50"
          >
            <ChefHat className="h-3.5 w-3.5" />
            <span>{kitchenSending
              ? (isAr ? 'جارٍ الإرسال...' : 'Sending...')
              : completing
                ? (isAr ? 'جارٍ حفظ الطلب...' : 'Saving order...')
                : hasSent
                  ? hasUnsentItems
                    ? (isAr ? 'إرسال التعديلات' : 'Send Changes')
                    : (isAr ? 'إعادة محاولة الإرسال' : 'Retry Kitchen Send')
                  : (isAr ? 'إرسال للمطبخ' : 'Send to Kitchen')}</span>
          </button>
        )}

        {perms.canPay && hasSent && itemsCount > 0 && (
          <button
            data-testid="pos-action-pay"
            type="button"
            onClick={onPay}
            disabled={completing}
            className="flex items-center gap-1 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 px-3 py-1.5 font-black text-xs transition active:scale-95 shadow-ui-xs disabled:opacity-40"
          >
            <Banknote className="h-3.5 w-3.5" />
            <span>{isAr ? 'دفع' : 'Pay'}</span>
          </button>
        )}
      </div>
    </div>
  );
}