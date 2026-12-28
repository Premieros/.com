/**
 * Attach a source document locator without putting implementation-only ids in
 * visible table columns or CSV/XLSX/print exports (which use Object.keys).
 * This is navigation metadata, NOT an alternative accounting/reporting source.
 */
const SOURCE_SALE_ID = Symbol('premier.report.sourceSaleId');

export type SourceLinkedRow = Record<string, unknown> & {
  [SOURCE_SALE_ID]?: string;
};

export function linkSourceSale<T extends Record<string, unknown>>(
  row: T,
  saleId: unknown,
): T {
  if (typeof saleId !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(saleId)) {
    return row;
  }
  Object.defineProperty(row, SOURCE_SALE_ID, {
    value: saleId,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return row;
}

export function sourceSaleId(row: Record<string, unknown>): string | null {
  return (row as SourceLinkedRow)[SOURCE_SALE_ID] ?? null;
}

const SOURCE_CLOSED_DAY = Symbol('premier.report.sourceClosedDay');
export type ClosedDaySource = { branchId: string; day: string; scope: string; request: number };
type ClosedDayLinkedRow = Record<string, unknown> & { [SOURCE_CLOSED_DAY]?: ClosedDaySource };

/** Navigation-only metadata for a unique recorded closed date, never a report/export field. */
export function linkSourceClosedDay<T extends Record<string, unknown>>(
  row: T, branchId: string, day: unknown, status: unknown, scope: string, request: number,
): T {
  if (status !== 'closed' || !/^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(branchId)
    || typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)
    || !Number.isFinite(Date.parse(`${day}T00:00:00Z`)) || new Date(`${day}T00:00:00Z`).toISOString().slice(0,10)!==day) return row;
  Object.defineProperty(row, SOURCE_CLOSED_DAY, {
    value: Object.freeze({ branchId, day, scope, request }), enumerable: false, writable: false, configurable: false,
  });
  return row;
}
export function sourceClosedDay(row: Record<string, unknown>): ClosedDaySource | null {
  return (row as ClosedDayLinkedRow)[SOURCE_CLOSED_DAY] ?? null;
}
