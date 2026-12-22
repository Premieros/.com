import { useMemo, useState } from 'react';
import { aggregateAuthorizedReportRows, reportPivotDimensions, REPORT_ROW_COUNT } from '../reportPivot';

export type ReportAnalysisView = 'list' | 'pivot' | 'graph';

export function ReportAnalysisPanel({ rows, columns, measures, isAr, view, formatMoney, countMeasures, formatDimensionLabel }: {
  rows: ReadonlyArray<Record<string, unknown>>;
  columns: readonly string[];
  measures: ReadonlyMap<string, number>;
  isAr: boolean;
  view: Exclude<ReportAnalysisView, 'list'>;
  formatMoney: (value: number) => string;
  countMeasures?: ReadonlySet<string>;
  formatDimensionLabel?: (key: string, value: string) => string;
}) {
  const dimensions = useMemo(() => reportPivotDimensions(rows, columns), [rows, columns]);
  const [selectedRow, setSelectedRow] = useState('');
  const [selectedColumn, setSelectedColumn] = useState('');
  const [selectedMeasure, setSelectedMeasure] = useState(REPORT_ROW_COUNT);
  const rowDimension = dimensions.includes(selectedRow) ? selectedRow : dimensions[0] ?? '';
  const columnDimension = dimensions.includes(selectedColumn) && selectedColumn !== rowDimension ? selectedColumn : null;
  const measure = selectedMeasure === REPORT_ROW_COUNT || measures.has(selectedMeasure) ? selectedMeasure : REPORT_ROW_COUNT;
  const result = useMemo(() => aggregateAuthorizedReportRows(rows, rowDimension, columnDimension, measure, measures),
    [rows, rowDimension, columnDimension, measure, measures]);
  const countLabel = isAr ? 'عدد الصفوف المحمّلة' : 'Loaded row count';
  const groupLabel = (key: string, value: string | null) => value === null ? (isAr ? 'غير محدد' : 'Unspecified') : (formatDimensionLabel?.(key, value) ?? value);
  const formatter = (amount: number) => measure === REPORT_ROW_COUNT
    ? amount.toLocaleString(isAr ? 'ar-EG' : 'en-US') : countMeasures?.has(measure) ? amount.toLocaleString('en-US') : formatMoney(amount);
  const measureLabel = measure === REPORT_ROW_COUNT ? countLabel : measure;
  const maxBar = result.ok ? Math.max(1, ...result.data.groups.map(item => Math.abs(item.total))) : 1;
  const controlClass = 'min-h-10 w-full min-w-0 rounded-lg border border-ui-border bg-ui-surface px-2.5 text-sm text-ui-text focus-visible:ring-2 focus-visible:ring-ui-ring';
  return <section className="min-w-0 space-y-4" data-testid="report-analysis-panel">
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-ui-muted">
        {isAr ? 'تجميع الصفوف حسب' : 'Group rows by'}
        <select data-testid="report-pivot-row" value={rowDimension} onChange={e => setSelectedRow(e.target.value)} className={controlClass}>
          {dimensions.map(key => <option key={key} value={key}>{key}</option>)}
        </select>
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-ui-muted">
        {isAr ? 'تجميع الأعمدة حسب' : 'Group columns by'}
        <select data-testid="report-pivot-column" value={columnDimension ?? ''} onChange={e => setSelectedColumn(e.target.value)} className={controlClass}>
          <option value="">{isAr ? 'بدون' : 'None'}</option>
          {dimensions.filter(key => key !== rowDimension).map(key => <option key={key} value={key}>{key}</option>)}
        </select>
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-ui-muted">
        {isAr ? 'المقياس' : 'Measure'}
        <select data-testid="report-pivot-measure" value={measure} onChange={e => setSelectedMeasure(e.target.value)} className={controlClass}>
          <option value={REPORT_ROW_COUNT}>{countLabel}</option>
          {[...measures.keys()].map(key => <option key={key} value={key}>{key}</option>)}
        </select>
      </label>
    </div>
    <p className="text-xs leading-relaxed text-ui-muted">
      {isAr ? 'التحليل يشمل نتائج البحث المحمّلة والمصرّح بها فقط، وليس أرقامًا مالية جديدة. التصدير والطباعة يظلان من سجل التقرير الأصلي.' : 'Analysis uses only loaded, authorized search results, not new financial totals. Export and printing continue to use the original report rows.'}
    </p>
    {!result.ok ? <p role="status" className="rounded-lg border border-ui-border bg-ui-page-alt p-3 text-sm text-ui-muted">
      {isAr ? 'لا يمكن تجميع هذه النتائج بأمان. اختر حقلًا آخر أو ضيّق الفترة أو البحث.' : 'These results cannot be grouped safely. Choose another field or narrow the date range or search.'}
    </p> : <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ui-border px-1 pb-3">
        <span className="text-xs font-semibold text-ui-muted">{result.data.rowCount} {isAr ? 'صفًا محمّلًا' : 'loaded rows'} · {measureLabel}</span>
        <strong data-testid="report-analysis-total" className="tabular-nums text-xl text-ui-text">{formatter(result.data.grandTotal)}</strong>
      </div>
      {view === 'pivot' ? <div className="max-w-full overflow-x-auto rounded-lg border border-ui-border">
        <table data-testid="report-pivot-table" className="w-full min-w-max text-sm tabular-nums">
          <thead className="bg-ui-page-alt text-ui-muted"><tr>
            <th scope="col" className="px-3 py-2 text-start">{rowDimension}</th>
            {columnDimension && result.data.columns.map((key, index) => <th key={index} scope="col" className="px-3 py-2 text-end">{groupLabel(columnDimension, key)}</th>)}
            <th scope="col" className="px-3 py-2 text-end">{measureLabel}</th>
          </tr></thead>
          <tbody>{result.data.groups.map((group, index) => <tr key={index} className="border-t border-ui-border hover:bg-ui-page-alt">
            <th scope="row" className="px-3 py-2 text-start font-medium text-ui-text">{groupLabel(rowDimension, group.label)}</th>
            {columnDimension && group.values.map((amount, i) => <td key={i} className="px-3 py-2 text-end">{formatter(amount)}</td>)}
            <td className="px-3 py-2 text-end font-semibold">{formatter(group.total)}</td>
          </tr>)}</tbody>
          <tfoot className="border-t-2 border-ui-border-strong bg-ui-page-alt font-bold"><tr>
            <th scope="row" className="px-3 py-2 text-start">{isAr ? 'الإجمالي' : 'Total'}</th>
            {columnDimension && result.data.columnTotals.map((amount, i) => <td key={i} className="px-3 py-2 text-end">{formatter(amount)}</td>)}
            <td data-testid="report-pivot-grand-total" className="px-3 py-2 text-end">{formatter(result.data.grandTotal)}</td>
          </tr></tfoot>
        </table>
      </div> : <div data-testid="report-pivot-graph" className="space-y-3" role="list" aria-label={measureLabel}>
        {result.data.groups.map((group, i) => {
          return <div key={i} role="listitem" className="grid min-w-0 grid-cols-[minmax(80px,1fr)_minmax(70px,2fr)_auto] items-center gap-3 text-xs">
            <span className="break-words text-ui-text">{groupLabel(rowDimension, group.label)}</span>
            <div aria-hidden="true" className="h-4 overflow-hidden rounded-sm bg-ui-page-alt">
              <div className={`h-full rounded-sm ${group.total < 0 ? 'bg-ui-danger' : 'bg-ui-primary'}`} style={{ width: `${Math.abs(group.total) / maxBar * 100}%` }} />
            </div>
            <strong className="tabular-nums text-ui-text">{formatter(group.total)}</strong>
          </div>;
        })}
        {columnDimension && <p className="text-xs text-ui-muted">{isAr ? 'الرسم يعرض مجموع كل مجموعة صفوف عبر الأعمدة.' : 'Graph shows each row group total across columns.'}</p>}
      </div>}
    </>}
  </section>;
}
