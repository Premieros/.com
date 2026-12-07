import { useEffect, useMemo, useState } from 'react';
import { Search, UtensilsCrossed, Banknote, Trash2, Car, Bike, User } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { formatFinancialCurrency } from '@/lib/format';
import type { Customer, DiningTable, Order, OrderItem } from '@/lib/types';
import type { OrderKitchenSend } from '../../types';
import { stageOfOrder, type OrderStage } from '../../utils/orderStage';
import { orderContextText } from '../../utils/orderLabels';
import { OrderTypePill } from '../order/OrderTypePill';
import { OrderStageBadge } from '../order/OrderStageBadge';
import { orderOperatorName } from '../../utils/operatorName';
import { usePosPermissions } from '../../hooks/usePosPermissions';
import { Modal } from '@/components/Modal';

interface ActiveOrdersDrawerProps {
  open: boolean;
  onClose: () => void;
  initialCategory?: ActiveCategory;
  orders: Order[];
  itemsByOrder: Record<string, OrderItem[]>;
  kitchenSendsByOrder: Record<string, OrderKitchenSend[]>;
  tableById: Record<string, DiningTable>;
  customerById: Record<string, Customer>;
  currency: string;
  onResume: (order: Order) => void;
  onPay: (order: Order) => void;
  onCancel: (order: Order) => void;
}

type ActiveCategory = 'all' | 'tables' | 'cars' | 'delivery' | 'quick' | 'kitchen' | 'held' | 'ready';
export type { ActiveCategory };

export function ActiveOrdersDrawer({
  open, onClose, initialCategory, orders, itemsByOrder, kitchenSendsByOrder, tableById, customerById, currency,
  onResume, onPay, onCancel,
}: ActiveOrdersDrawerProps) {
  const { t, lang } = useLanguage();
  const isAr = lang === 'ar';
  const perms = usePosPermissions();
  const [category, setCategory] = useState<ActiveCategory>('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) { setCategory(initialCategory || 'all'); setQuery(''); }
  }, [open, initialCategory]);

  const stageMap = useMemo(() => {
    const map: Record<string, OrderStage> = {};
    for (const o of orders) map[o.id] = stageOfOrder(o, itemsByOrder, kitchenSendsByOrder);
    return map;
  }, [orders, itemsByOrder, kitchenSendsByOrder]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orders.filter((o) => {
      const stage = stageMap[o.id] || 'open';
      switch (category) {
        case 'tables': if (o.order_type !== 'dine_in') return false; break;
        case 'cars': if (o.order_type !== 'drive_thru') return false; break;
        case 'delivery': if (o.order_type !== 'delivery') return false; break;
        case 'quick': if (o.order_type !== 'takeaway') return false; break;
        case 'kitchen': if (stage !== 'kitchen') return false; break;
        case 'held': if (o.status !== 'held') return false; break;
        case 'ready': if (stage !== 'ready') return false; break;
        default: break;
      }
      if (!q) return true;
      const ctx = orderContextText(o, tableById, customerById).toLowerCase();
      const operator = orderOperatorName(o)?.toLowerCase() || '';
      return o.order_number.toLowerCase().includes(q) || ctx.includes(q) || operator.includes(q);
    });
  }, [orders, category, query, stageMap, tableById, customerById]);

  const filterChips: Array<{ id: ActiveCategory; label: string; icon?: React.ReactNode }> = [
    { id: 'all', label: isAr ? 'الكل' : 'All' },
    { id: 'tables', label: isAr ? 'الصالة' : 'Dine in' },
    { id: 'cars', label: t('cars'), icon: <Car className="w-3 h-3" /> },
    { id: 'delivery', label: t('delivery'), icon: <Bike className="w-3 h-3" /> },
    { id: 'quick', label: isAr ? 'تيك أواي' : 'Takeaway' },
    { id: 'kitchen', label: t('kitchen') },
    { id: 'held', label: t('heldOrders') },
    { id: 'ready', label: t('ready') },
  ];

  const counts = useMemo(() => {
    const c: Record<ActiveCategory, number> = { all: orders.length, tables: 0, cars: 0, delivery: 0, quick: 0, kitchen: 0, held: 0, ready: 0 };
    for (const o of orders) {
      const stage = stageMap[o.id] || 'open';
      if (o.order_type === 'dine_in') c.tables += 1;
      else if (o.order_type === 'drive_thru') c.cars += 1;
      else if (o.order_type === 'delivery') c.delivery += 1;
      else if (o.order_type === 'takeaway') c.quick += 1;
      if (stage === 'kitchen') c.kitchen += 1;
      if (o.status === 'held') c.held += 1;
      if (stage === 'ready') c.ready += 1;
    }
    return c;
  }, [orders, stageMap]);

  return (
    <Modal open={open} onClose={onClose} title={t('activeOrders')} size="xl" centered scrollBody={false}
      closeLabel={isAr ? 'إغلاق الطلبات النشطة' : 'Close active orders'} manageFocus>
      <section data-testid="pos-active-orders-drawer" className="flex min-h-0 flex-1 flex-col" dir={isAr ? 'rtl' : 'ltr'}>
        <div className="shrink-0 space-y-2 border-b border-ui-border px-3 py-3 sm:px-5">
          <div role="group" aria-label={isAr ? 'أقسام الطلبات' : 'Order categories'}
            className="flex flex-wrap gap-1.5">
            {filterChips.map((c) => (
              <button
                key={c.id}
                data-testid={`pos-order-category-${c.id}`} aria-pressed={category === c.id}
                onClick={() => setCategory(c.id)}
                className={`whitespace-nowrap flex min-h-9 items-center gap-1 px-2.5 rounded-lg text-xs font-semibold transition-colors ${
                  category === c.id
                    ? 'bg-ui-primary text-ui-primary-fg shadow-ui-sm'
                    : 'bg-ui-page-alt text-ui-muted hover:bg-ui-page-alt'
                }`}
              >
                {c.icon}
                {c.label}
                {counts[c.id] > 0 && category !== c.id && (
                  <span className={`px-1 rounded-full text-[9px] ${category === c.id ? 'bg-ui-primary-fg/25' : 'bg-ui-border'}`}>{counts[c.id]}</span>
                )}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="absolute top-1/2 -translate-y-1/2 start-3 w-4 h-4 text-ui-subtle" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label={isAr ? 'ابحث برقم الطلب أو الطاولة أو المستخدم' : 'Search by order number, table or operator'}
                placeholder={isAr ? 'رقم الطلب أو الطاولة أو المستخدم' : 'Order number, table or operator'}
                className="w-full ps-9 pe-3 py-2 rounded-xl border border-ui-border bg-ui-page-alt text-sm text-ui-text placeholder:text-ui-subtle focus:outline-none focus:ring-2 focus:ring-ui-ring"
              />
            </div>
            <span role="status" className="shrink-0 text-xs font-medium tabular-nums text-ui-muted">
              {isAr ? `${filtered.length} من ${orders.length}` : `${filtered.length} of ${orders.length}`}
            </span>
          </div>
        </div>

        <div data-testid="pos-active-orders-results" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:px-5">
          {filtered.length === 0 ? (
            <div className="text-center py-14 text-ui-subtle">
              <UtensilsCrossed className="w-10 h-10 mx-auto mb-2 opacity-30" />
              <p className="text-sm">{t('noOpenOrders')}</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              {filtered.map((order) => {
                const stage = stageMap[order.id] || 'open';
                const ctx = orderContextText(order, tableById, customerById);
                const operatorName = orderOperatorName(order);
                const canPayOrder = perms.canPay && Boolean(kitchenSendsByOrder[order.id]?.length);
                return (
                  <div key={order.id} className="flex min-w-0 flex-col rounded-xl border border-ui-border bg-ui-page-alt transition-colors hover:border-ui-accent">
                    <button
                      type="button"
                      data-testid={`pos-open-order-${order.id}`}
                      onClick={() => onResume(order)}
                      className="flex w-full min-w-0 flex-1 flex-col items-start gap-1 rounded-xl p-3 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ui-ring"
                    >
                      <span className="max-w-full break-words text-sm font-bold text-ui-text">{order.order_number}</span>
                      <span className="max-w-full break-words text-base font-bold tabular-nums text-ui-text">
                        <bdi>{formatFinancialCurrency(order.total, currency, lang)}</bdi>
                      </span>
                      <span className="flex w-full flex-wrap items-center gap-1">
                        <OrderTypePill type={order.order_type} />
                        <OrderStageBadge stage={stage} />
                      </span>
                      {ctx && <span className="w-full truncate text-xs font-semibold text-ui-muted" title={ctx}>{ctx}</span>}
                      {operatorName && (
                        <span className="flex w-full items-center gap-1.5 text-xs text-ui-muted" title={operatorName}>
                          <User className="h-3.5 w-3.5 shrink-0" aria-hidden />
                          <span className="truncate">{operatorName}</span>
                        </span>
                      )}
                    </button>
                    {(canPayOrder || perms.canCancelOrder) && (
                      <div className="flex items-center gap-1 border-t border-ui-border p-1.5">
                        {canPayOrder && (
                          <button
                            type="button"
                            onClick={() => onPay(order)}
                            aria-label={`${t('payOrder')} ${order.order_number}`}
                            className="flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-ui-success hover:bg-ui-success/10 focus-visible:ring-2 focus-visible:ring-ui-ring"
                          >
                            <Banknote className="h-3.5 w-3.5 shrink-0" aria-hidden />
                            {t('payOrder')}
                          </button>
                        )}
                        {perms.canCancelOrder && (
                          <button
                            type="button"
                            onClick={() => onCancel(order)}
                            aria-label={`${t('cancelOrder')} ${order.order_number}`}
                            title={t('cancelOrder')}
                            className="ms-auto flex min-h-10 min-w-10 items-center justify-center rounded-lg text-ui-subtle transition-colors hover:bg-ui-danger/10 hover:text-ui-danger focus-visible:ring-2 focus-visible:ring-ui-ring"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </Modal>
  );
}
