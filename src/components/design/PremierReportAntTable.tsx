import type { ReactNode } from 'react';
import { PremierAntTable } from './PremierAntTable';
import type { Column } from '@/components/DataTable';

/** Present the report's already-paged authorized rows, existing sort controls,
 * and authoritative totals. Do not recalculate, refetch or paginate here. */
export interface ReportAntPresentation {
  rows: Record<string, unknown>[];
  columns: string[];
  paginationKey: number;
  isRtl: boolean;
  sort: string | null;
  direction: 'asc' | 'desc';
  changeSort: (key: string) => void;
  renderCell: (row: Record<string, unknown>, key: string) => ReactNode;
  totals: ReadonlyMap<string, number>;
  totalLabel: string;
  formatTotal: (value: number, key: string) => ReactNode;
}
type ViewRow = { id: string; original: Record<string, unknown> };

export function PremierReportAntTable({rows,columns,paginationKey,isRtl,sort,direction,changeSort,renderCell,totals,totalLabel,formatTotal}: ReportAntPresentation) {
  const view: ViewRow[] = rows.map((original, index) => ({id:`${paginationKey}-${index}`, original}));
  const displayColumns: Column<ViewRow>[] = columns.map((key,index)=>({
    key,
    header:key,
    className:index===0?'min-w-[190px] font-semibold':'tabular-nums whitespace-nowrap',
  }));
  // Source financial totals can refer to the complete report, not the displayed
  // 10/25/50/100 rows. Keep the exact supplied total and scope label.
  const authoritativeTotals=columns.flatMap(key=>totals.has(key)?[{key,label:key,sum:totals.get(key)!,format:(value: number)=>formatTotal(value,key)}]:[]);
  return <PremierAntTable
    rows={view} columns={displayColumns} totals={authoritativeTotals}
    showCheckbox={false} allSelected={false} toggleAll={()=>{}} toggleRow={()=>{}}
    renderCell={(row,column)=>renderCell(row.original,column.key)}
    renderFilter={()=>null} fitColumns={false} density="comfortable" isRtl={isRtl} emptyMessage=""
    renderTitle={column=>(
      <button type="button" aria-label={isRtl?`ترتيب حسب ${column.header}`:`Sort by ${column.header}`}
        className="inline-flex items-center gap-1 text-ui-text hover:text-ui-primary"
        onClick={()=>changeSort(column.key)}>
        {column.header}<span aria-hidden="true">{sort===column.key?(direction==='asc'?' ▲':' ▼'):' ⇅'}</span>
      </button>
    )}
    headerSort={column=>sort===column.key?(direction==='asc'?'ascending':'descending'):'none'}
    totalLabel={totalLabel} totalLabelKey={columns.find(key => !totals.has(key))} testId="report-results-table"
  />;
}
