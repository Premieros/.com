import { aggregateAuthorizedReportRows, reportPivotDimensions, REPORT_ROW_COUNT } from './reportPivot';

export type ReportPivotSelection = { row: string; column: string; measure: string };
export function prepareReportPivotOutput(
  rows: ReadonlyArray<Record<string, unknown>>, columns: readonly string[], measures: ReadonlyMap<string, number>,
  selection: ReportPivotSelection, isAr: boolean, formatLabel: (key: string, value: string) => string,
) {
  const dimensions = reportPivotDimensions(rows, columns);
  const rowDimension = dimensions.includes(selection.row) ? selection.row : dimensions[0] ?? '';
  const columnDimension = dimensions.includes(selection.column) && selection.column !== rowDimension ? selection.column : null;
  const measure = selection.measure === REPORT_ROW_COUNT || measures.has(selection.measure) ? selection.measure : REPORT_ROW_COUNT;
  const countLabel = isAr ? 'عدد الصفوف المحمّلة' : 'Loaded row count';
  const measureLabel = measure === REPORT_ROW_COUNT ? countLabel : measure;
  const totalLabel = isAr ? 'الإجمالي' : 'Total';
  const label = (key: string, value: string | null) => value === null ? (isAr ? 'غير محدد' : 'Unspecified') : formatLabel(key, value);
  const result = aggregateAuthorizedReportRows(rows, rowDimension, columnDimension, measure, measures);
  if (!result.ok) return { dimensions, rowDimension, columnDimension, measure, measureLabel, countLabel, totalLabel, result, output: null };
  // Header labels must be unique when serializing object-keyed numeric cells.
  // Reserve the row and total columns; use a suffix only for collisions.
  const used = new Set<string>([rowDimension, measureLabel]);
  const cellHeaders = columnDimension ? result.data.columns.map(value => {
    const base = label(columnDimension, value);
    let candidate = base; let ordinal = 2;
    while (used.has(candidate)) candidate = `${base} (${ordinal++})`;
    used.add(candidate);
    return candidate;
  }) : [];
  const headers = [rowDimension, ...cellHeaders, measureLabel];
  const asRow = (name: string, values: number[], total: number) =>
    Object.fromEntries(headers.map((header, index) => [header, index === 0 ? name : index === headers.length - 1 ? total : values[index - 1]]));
  const data = result.data.groups.map(group => asRow(label(rowDimension, group.label), group.values, group.total));
  const totalRow = asRow(totalLabel, result.data.columnTotals, result.data.grandTotal);
  return { dimensions, rowDimension, columnDimension, measure, measureLabel, countLabel, totalLabel, result,
    output: { headers, data, totalRow, cellHeaders } };
}
export type PreparedReportPivot = ReturnType<typeof prepareReportPivotOutput>;
