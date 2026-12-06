import { reporting } from '@/api';
import { retryTransientRead } from '@/features/reporting/services/retryTransientRead';
import type { PaymentMethodAggregate } from '@/features/reporting/numericIntegrity';

export type DashboardSummary = {
  orders: number;
  sales: number;
  payments: number;
  returns: number;
  discounts: number;
};

export type DashboardSeriesRow = { bucket: string; sales: number };
export type DashboardOrderTypeRow = { key: string; count: number };
export type DashboardBranchRow = { branchId: string; orders: number; sales: number };
export type DashboardProductRow = { name: string; quantity: number };
export type DashboardRecentSale = {
  id: string;
  invoice_number: string | null;
  branch_id: string | null;
  created_at: string;
  order_type: string | null;
  total: number | null;
  refunded_amount: number | null;
};

export type DashboardSalesSnapshot = {
  current: DashboardSummary;
  previous: DashboardSummary;
  orderTypes: DashboardOrderTypeRow[];
  branches: DashboardBranchRow[];
  recentSales: DashboardRecentSale[];
  topProducts: DashboardProductRow[];
  topProductsByBranch?: Array<{ branchId: string; products: DashboardProductRow[] }>;
  currentSeries: DashboardSeriesRow[];
  previousSeries: DashboardSeriesRow[];
  paymentMethods: PaymentMethodAggregate[];
  previousPaymentMethods: PaymentMethodAggregate[];
};

type RawSnapshot = {
  current?: Record<string, unknown>;
  previous?: Record<string, unknown>;
  order_types?: Array<Record<string, unknown>>;
  branches?: Array<Record<string, unknown>>;
  recent_sales?: Array<Record<string, unknown>>;
  top_products?: Array<Record<string, unknown>>;
  current_series?: Array<Record<string, unknown>>;
  previous_series?: Array<Record<string, unknown>>;
  payment_methods?: Array<Record<string, unknown>>;
  previous_payment_methods?: Array<Record<string, unknown>>;
};

const invalidSnapshot = () => new Error('DASHBOARD_SNAPSHOT_INVALID');
const n = (value: unknown): number => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) throw invalidSnapshot();
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw invalidSnapshot();
  return parsed;
};

function summary(row: Record<string, unknown> | undefined): DashboardSummary {
  if (!row || Array.isArray(row)) throw invalidSnapshot();
  return { orders: n(row.orders), sales: n(row.sales), payments: n(row.payments), returns: n(row.returns), discounts: n(row.discounts) };
}

function rows(value: Array<Record<string, unknown>> | undefined) {
  if (!Array.isArray(value) || value.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw invalidSnapshot();
  return value;
}

function nonempty(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw invalidSnapshot();
  return value;
}

function paymentRows(value: Array<Record<string, unknown>> | undefined): PaymentMethodAggregate[] {
  return rows(value).map((row) => ({
    branchId: nonempty(row.branch_id),
    method: nonempty(row.method).toLowerCase(),
    total: n(row.total),
    count: n(row.count),
  }));
}

function parseRecentSale(row: Record<string, unknown>): DashboardRecentSale {
  const createdAt = nonempty(row.created_at);
  if (!Number.isFinite(Date.parse(createdAt))) throw invalidSnapshot();
  return {
    id: nonempty(row.id),
    invoice_number: row.invoice_number == null ? null : String(row.invoice_number),
    branch_id: row.branch_id == null ? null : String(row.branch_id),
    created_at: createdAt,
    order_type: row.order_type == null ? null : String(row.order_type),
    total: n(row.total),
    refunded_amount: row.refunded_amount === null ? null : n(row.refunded_amount),
  };
}

function parseSnapshot(raw: RawSnapshot): DashboardSalesSnapshot {
  const snapshot = {
    current: summary(raw.current),
    previous: summary(raw.previous),
    orderTypes: rows(raw.order_types).map((row) => ({ key: nonempty(row.key), count: n(row.count) })),
    branches: rows(raw.branches).map((row) => ({ branchId: nonempty(row.branch_id), orders: n(row.orders), sales: n(row.sales) })),
    recentSales: rows(raw.recent_sales).map(parseRecentSale),
    topProducts: rows(raw.top_products).map((row) => ({ name: nonempty(row.name), quantity: n(row.quantity) })),
    currentSeries: rows(raw.current_series).map((row) => ({ bucket: nonempty(row.bucket), sales: n(row.sales) })),
    previousSeries: rows(raw.previous_series).map((row) => ({ bucket: nonempty(row.bucket), sales: n(row.sales) })),
    paymentMethods: paymentRows(raw.payment_methods),
    previousPaymentMethods: paymentRows(raw.previous_payment_methods),
  };
  const matches = (values: number[], total: number) =>
    Math.abs(values.reduce((sum, value) => sum + value, 0) - total) < 0.01;
  if (!matches(snapshot.currentSeries.map(row => row.sales), snapshot.current.sales)
    || !matches(snapshot.previousSeries.map(row => row.sales), snapshot.previous.sales)
    || !matches(snapshot.paymentMethods.map(row => row.total), snapshot.current.payments)
    || !matches(snapshot.previousPaymentMethods.map(row => row.total), snapshot.previous.payments)
    || new Set(snapshot.currentSeries.map(row => row.bucket)).size !== snapshot.currentSeries.length
    || new Set(snapshot.previousSeries.map(row => row.bucket)).size !== snapshot.previousSeries.length) {
    throw invalidSnapshot();
  }
  const omitted = snapshot.current.orders - snapshot.orderTypes.reduce((sum, row) => sum + row.count, 0);
  if (omitted < 0) throw invalidSnapshot();
  if (omitted > 0) snapshot.orderTypes.push({ key: 'unlisted', count: omitted });
  return snapshot;
}

async function loadSingle(args: {
  branchId: string | null;
  currentFrom: string;
  currentTo: string;
  previousFrom: string;
  previousTo: string;
  granularity: 'hour' | 'day' | 'month';
  timezone?: string;
  onRecordedSales?: (sales: DashboardRecentSale[]) => void;
}): Promise<DashboardSalesSnapshot | null> {
  const result = await reporting.getDashboardSalesSnapshot({
    p_branch_id: args.branchId,
    p_current_from: args.currentFrom,
    p_current_to: args.currentTo,
    p_previous_from: args.previousFrom,
    p_previous_to: args.previousTo,
    p_granularity: args.granularity,
    p_timezone: args.timezone || 'Africa/Cairo',
  });

  if (result.error) {
    // Only an absent RPC is eligible for the legacy bounded-read fallback.
    // Timeouts, permission failures and transport errors must NOT fan out
    // into thousands of raw sale-item requests.
    if (result.error.code === 'PGRST202') return null;
    throw result.error;
  }
  if (!result.data || typeof result.data !== 'object') {
    throw new Error('DASHBOARD_SNAPSHOT_INVALID');
  }
  const raw = result.data as RawSnapshot;
  if (args.branchId && args.onRecordedSales && Array.isArray(raw.recent_sales)) {
    args.onRecordedSales(raw.recent_sales.flatMap(row => {
      try {
        const sale = parseRecentSale(row);
        const stamp = Date.parse(sale.created_at);
        return sale.branch_id === args.branchId && stamp >= Date.parse(args.currentFrom)
          && stamp <= Date.parse(args.currentTo) ? [sale] : [];
      } catch { return []; }
    }));
  }
  return parseSnapshot(raw);
}

function sumSummary(rows: DashboardSummary[]): DashboardSummary {
  return rows.reduce<DashboardSummary>((acc, row) => ({
    orders: acc.orders + row.orders,
    sales: acc.sales + row.sales,
    payments: acc.payments + row.payments,
    returns: acc.returns + row.returns,
    discounts: acc.discounts + row.discounts,
  }), { orders: 0, sales: 0, payments: 0, returns: 0, discounts: 0 });
}

function mergeByKey<T>(rows: T[], keyFor: (row: T) => string, merge: (left: T, right: T) => T): T[] {
  const map = new Map<string, T>();
  rows.forEach((row) => {
    const key = keyFor(row);
    const current = map.get(key);
    map.set(key, current ? merge(current, row) : row);
  });
  return [...map.values()];
}

function mergeSnapshots(snapshots: DashboardSalesSnapshot[]): DashboardSalesSnapshot {
  return {
    current: sumSummary(snapshots.map((snapshot) => snapshot.current)),
    previous: sumSummary(snapshots.map((snapshot) => snapshot.previous)),
    orderTypes: mergeByKey(
      snapshots.flatMap((snapshot) => snapshot.orderTypes),
      (row) => row.key,
      (left, right) => ({ key: left.key, count: left.count + right.count }),
    ).sort((a, b) => b.count - a.count),
    branches: mergeByKey(
      snapshots.flatMap((snapshot) => snapshot.branches),
      (row) => row.branchId,
      (left, right) => ({ branchId: left.branchId, orders: left.orders + right.orders, sales: left.sales + right.sales }),
    ).sort((a, b) => b.sales - a.sales),
    recentSales: snapshots
      .flatMap((snapshot) => snapshot.recentSales)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 10),
    // Only each branch's top five are available; they cannot establish an exact cross-branch ranking.
    topProducts: [],
    currentSeries: mergeByKey(
      snapshots.flatMap((snapshot) => snapshot.currentSeries),
      (row) => row.bucket,
      (left, right) => ({ bucket: left.bucket, sales: left.sales + right.sales }),
    ).sort((a, b) => a.bucket.localeCompare(b.bucket)),
    previousSeries: mergeByKey(
      snapshots.flatMap((snapshot) => snapshot.previousSeries),
      (row) => row.bucket,
      (left, right) => ({ bucket: left.bucket, sales: left.sales + right.sales }),
    ).sort((a, b) => a.bucket.localeCompare(b.bucket)),
    paymentMethods: mergeByKey(
      snapshots.flatMap((snapshot) => snapshot.paymentMethods),
      (row) => `${row.branchId}:${row.method}`,
      (left, right) => ({ ...left, total: left.total + right.total, count: left.count + right.count }),
    ),
    previousPaymentMethods: mergeByKey(
      snapshots.flatMap((snapshot) => snapshot.previousPaymentMethods),
      (row) => `${row.branchId}:${row.method}`,
      (left, right) => ({ ...left, total: left.total + right.total, count: left.count + right.count }),
    ),
  };
}

export type RecordedDashboardBranch = { branchId: string; snapshot: DashboardSalesSnapshot };

export async function loadDashboardSalesSnapshot(args: {
  branchId: string | null;
  branchIds?: string[];
  currentFrom: string;
  currentTo: string;
  previousFrom: string;
  previousTo: string;
  granularity: 'hour' | 'day' | 'month';
  timezone?: string;
  onRecordedBranches?: (branches: RecordedDashboardBranch[]) => void;
  onRecordedSales?: (sales: DashboardRecentSale[]) => void;
}): Promise<DashboardSalesSnapshot | null> {
  const scopedBranchIds = [...new Set((args.branchIds || []).filter(Boolean))];

  if (scopedBranchIds.length <= 1) {
    return retryTransientRead(() => loadSingle({
      ...args,
      branchId: scopedBranchIds[0] || args.branchId,
    }));
  }

  const results = await Promise.allSettled(
    scopedBranchIds.map((branchId) => retryTransientRead(() => loadSingle({ ...args, branchId }))),
  );
  const recorded = results.flatMap((result, index) => result.status === 'fulfilled' && result.value
    ? [{ branchId: scopedBranchIds[index], snapshot: result.value }] : []);
  args.onRecordedBranches?.(recorded);
  const failed = results.find(result => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
  if (recorded.length !== scopedBranchIds.length) return null;
  return {
    ...mergeSnapshots(recorded.map(({ snapshot }) => snapshot)),
    topProductsByBranch: recorded.map(({ branchId, snapshot }) => ({ branchId, products: snapshot.topProducts })),
  };
}
