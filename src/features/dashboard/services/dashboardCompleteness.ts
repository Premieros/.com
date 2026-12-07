/** A bounded response is usable only when it contains every row it counted. */
export function completeDashboardRows<T>(result: { count?: number | null; data: T[] | null; error?: unknown }): T[] | null {
  return !result.error && Array.isArray(result.data) && typeof result.count === 'number'
    && Number.isSafeInteger(result.count) && result.count >= 0 && result.count === result.data.length
    ? result.data : null;
}

export function dashboardNumber(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

export function sumDashboardRows<T>(rows: T[] | null, value: (row: T) => number | null): number | null {
  if (!rows) return null;
  let result = 0;
  for (const row of rows) {
    const amount = value(row);
    if (amount === null || !Number.isFinite(amount)) return null;
    result += amount;
  }
  return Number.isFinite(result) ? result : null;
}

export type DashboardOpenOrderSummary = {
  value: number | null;
  count: number | null;
  issue: 'query' | 'incomplete' | 'invalid' | null;
};

type DashboardOpenOrder = { id: string; total: unknown };
type DashboardOpenOrderItem = { order_id: string; quantity: unknown };

/** Use the same positive-quantity criterion as POS. Never invent missing money. */
export function summarizeDashboardOpenOrders(
  orders: readonly DashboardOpenOrder[],
  items: readonly DashboardOpenOrderItem[],
): DashboardOpenOrderSummary {
  const orderIds = new Set(orders.map(order => order.id));
  const activeIds = new Set<string>();
  if (orderIds.size !== orders.length) return { value: null, count: null, issue: 'incomplete' };
  for (const item of items) {
    const quantity = dashboardNumber(item.quantity);
    if (!orderIds.has(item.order_id) || quantity === null) {
      return { value: null, count: null, issue: 'invalid' };
    }
    if (quantity > 0) activeIds.add(item.order_id);
  }
  const active = orders.filter(order => activeIds.has(order.id));
  const value = sumDashboardRows(active, order => {
    const total = dashboardNumber(order.total);
    return total === null || total < 0 ? null : total;
  });
  return { value, count: active.length, issue: value === null ? 'invalid' : null };
}
