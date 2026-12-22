/** Presentation of loaded, authorized rows. No fetching or financial posting. */
export const REPORT_ROW_COUNT = '__premier_loaded_row_count__';
const MAX_GROUPS = 50;
const MAX_CELLS = 1000;
const MAX_ROWS = 20_000;

export type PivotGroup = { label: string | null; values: number[]; total: number };
export type ReportPivot = { columns: Array<string | null>; groups: PivotGroup[]; columnTotals: number[]; grandTotal: number; rowCount: number };
type PivotResult = { ok: true; data: ReportPivot } | { ok: false; reason: 'invalid' | 'too_many_groups' | 'too_many_rows' };

export function reportPivotDimensions(rows: ReadonlyArray<Record<string, unknown>>, columns: readonly string[]) {
  return columns.filter(key => rows.some(row => typeof row[key] === 'string' && String(row[key]).trim() !== '')
    && rows.every(row => row[key] == null || typeof row[key] === 'string'));
}

export function aggregateAuthorizedReportRows(
  rows: ReadonlyArray<Record<string, unknown>>, rowDimension: string, columnDimension: string | null,
  measure: string, additiveMeasures: ReadonlyMap<string, number>,
): PivotResult {
  if (rows.length > MAX_ROWS) return { ok: false, reason: 'too_many_rows' };
  if (!rowDimension || columnDimension === rowDimension || (measure !== REPORT_ROW_COUNT && !additiveMeasures.has(measure))) {
    return { ok: false, reason: 'invalid' };
  }
  const dimensions = reportPivotDimensions(rows, [rowDimension, ...(columnDimension ? [columnDimension] : [])]);
  if (!dimensions.includes(rowDimension) || (columnDimension && !dimensions.includes(columnDimension))) return { ok: false, reason: 'invalid' };
  const label = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value : null;
  const groups = new Map<string | null, Map<string | null, number>>();
  const columnLabels = new Set<string | null>();
  let grandTotal = 0;
  for (const row of rows) {
    const group = label(row[rowDimension]);
    const column = columnDimension ? label(row[columnDimension]) : null;
    const value = measure === REPORT_ROW_COUNT ? 1 : row[measure];
    if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false, reason: 'invalid' };
    if (!groups.has(group)) groups.set(group, new Map());
    columnLabels.add(column);
    if (groups.size > MAX_GROUPS || columnLabels.size > MAX_GROUPS || groups.size * columnLabels.size > MAX_CELLS) return { ok: false, reason: 'too_many_groups' };
    const cell = groups.get(group)!;
    cell.set(column, (cell.get(column) ?? 0) + value);
    grandTotal += value;
    if (!Number.isFinite(grandTotal) || !Number.isFinite(cell.get(column))) return { ok: false, reason: 'invalid' };
  }
  const expected = measure === REPORT_ROW_COUNT ? rows.length : additiveMeasures.get(measure)!;
  if (!Number.isFinite(expected) || Math.abs(expected - grandTotal) > Math.max(1, Math.abs(expected)) * 1e-10) return { ok: false, reason: 'invalid' };
  const cols = [...columnLabels];
  const columnTotals = cols.map(() => 0);
  const result: PivotGroup[] = [...groups.entries()].map(([group, cells]) => {
    const values = cols.map((key, index) => {
      const amount = cells.get(key) ?? 0;
      columnTotals[index] += amount;
      return amount;
    });
    return { label: group, values, total: values.reduce((sum, amount) => sum + amount, 0) };
  });
  if (columnTotals.some(value => !Number.isFinite(value)) || result.some(row => !Number.isFinite(row.total))) return { ok: false, reason: 'invalid' };
  return { ok: true, data: { columns: cols, groups: result, columnTotals, grandTotal, rowCount: rows.length } };
}
