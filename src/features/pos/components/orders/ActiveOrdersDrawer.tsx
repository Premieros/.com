import { useEffect, useMemo, useState } from 'react';
import { Search, UtensilsCrossed, Banknote, Play, Trash2, Car, Bike, User } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { formatCurrency } from '@/lib/format';
import type { Customer, DiningTable, Order, OrderItem } from '@/lib/types';
import type { OrderKitchenSend } from '../../types';
import { stageOfOrder, type OrderStage } from '../../utils/orderStage';
import { orderContextText } from '../../utils/orderLabels';
import { timeAgo } from '../../utils/timeAgo';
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
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {filtered.map((order) => {
                const stage = stageMap[order.id] || 'open';
                const itemCount = (itemsByOrder[order.id] || []).reduce((s, i) => s + Number(i.quantity), 0);
                const ago = timeAgo(order.created_at);
                const ctx = orderContextText(order, tableById, customerById);
                const ready = stage === 'ready';
                const operatorName = orderOperatorName(order);
                const hasKitchenSend = (kitchenSendsByOrder[order.id]?.length || 0) > 0;
                return (
                  <div key={order.id} className="p-3 rounded-xl border border-ui-border bg-ui-page-alt hover:border-ui-accent transition-colors">
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="text-xs font-black text-ui-text shrink-0">{order.order_number}</span>
                        <OrderTypePill type={order.order_type} />
                      </div>
                      <span className="text-sm font-bold text-ui-accent shrink-0">
                        {formatCurrency(order.total, currency, lang)}
                      </span>
                    </div>

                    {ctx && <p className="mt-1 truncate text-xs font-semibold text-ui-muted" title={ctx}>{ctx}</p>}
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-ui-subtle">
                      <OrderStageBadge stage={stage} />
                      <span>
                        {isAr
                          ? `${itemCount} صنف · ${ago.n != null ? `${ago.n} ${t(ago.key)}` : t(ago.key)}`
                          : `${itemCount} items · ${ago.n != null ? `${ago.n} ${t(ago.key)}` : t(ago.key)}`}
                      </span>
                    </div>

                    {operatorName && <div className="mt-1.5 flex items-center gap-1.5 text-[11px] font-bold text-ui-muted"><User className="h-3.5 w-3.5" /><span>{isAr ? 'المستخدم:' : 'User:'} {operatorName}</span></div>}

                    <div className="flex items-center gap-1.5 mt-2">
                      <button
                        onClick={() => (ready && perms.canPay && hasKitchenSend ? onPay(order) : onResume(order))}
                        className={`flex min-h-10 items-center gap-1.5 px-2.5 rounded-lg text-xs font-semibold transition-colors ${
                          ready && perms.canPay && hasKitchenSend
                            ? 'bg-ui-success text-ui-success-fg'
                            : 'bg-ui-primary text-ui-primary-fg'
                        }`}
                      >
                        {ready && perms.canPay && hasKitchenSend ? <Banknote className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                        {ready && perms.canPay && hasKitchenSend ? t('payOrder') : t('resumeOrder')}
                      </button>
                      {!ready && perms.canPay && hasKitchenSend && (
                        <button
                          onClick={() => onPay(order)}
                          className="flex min-h-10 items-center gap-1.5 px-2.5 rounded-lg bg-ui-success text-ui-success-fg text-xs font-semibold transition-colors"
                        >
                          <Banknote className="w-3.5 h-3.5" />
                          {t('payOrder')}
                        </button>
                      )}
                      {perms.canCancelOrder && (
                        <button
                          onClick={() => onCancel(order)}
                          className="ms-auto p-1.5 rounded-lg text-ui-subtle hover:text-ui-danger hover:bg-ui-danger/10 transition-colors"
                          title={t('cancelOrder')}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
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
