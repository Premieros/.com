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
