import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { REPORT_ROW_COUNT } from '../../src/features/reporting/reportPivot';
import { prepareReportPivotOutput } from '../../src/features/reporting/reportPivotOutput';
import { buildExcelWorkbook } from '../../src/lib/excel';
import { filterAndSortReportRows } from '../../src/features/reporting/reportTablePresentation';

describe('grouped product report output parity', () => {
  const rows = ['Branch A','Branch B'].flatMap(Branch =>
    Array.from({ length: 17 }, (_, i) => ({ Branch, Product: i === 16 ? 'Exclude' : `Keep ${i}`, 'Net Revenue': i === 0 ? 12.01 : 2.50 })));
  const selected = filterAndSortReportRows(rows, 'Keep', null, 'asc');
  it('projects all filtered rows, numeric cells and totals into the same workbook', () => {
    const result = prepareReportPivotOutput(selected, ['Branch','Product','Net Revenue'], new Map(),
      { row:'Product', column:'Branch', measure:REPORT_ROW_COUNT }, false, (_, value) => value);
    expect(result.result.ok && result.result.data.rowCount).toBe(32);
    expect(result.output).not.toBeNull();
    const output = result.output!;
    expect(output.headers).toEqual(['Product','Branch A','Branch B','Loaded row count']);
    expect(output.data).toHaveLength(16);
    expect(output.totalRow).toEqual({Product:'Total','Branch A':16,'Branch B':16,'Loaded row count':32});
    const wb = buildExcelWorkbook({filename:'grouped',sheetName:'Grouped',data:output.data,columns:output.headers,
      totalRow:output.totalRow,integerColumns:output.headers.slice(1)}, XLSX);
    const sheet = wb.Sheets.Grouped;
    expect(sheet.B18).toMatchObject({t:'n',v:16});
    expect(sheet.D18).toMatchObject({t:'n',v:32});
    expect(XLSX.utils.sheet_to_json(sheet)).toEqual([...output.data,output.totalRow]);
    expect(JSON.stringify(sheet)).not.toContain('Exclude');
  });
  it('does not invent a multi-branch monetary measure and preserves single-branch amounts', () => {
    const multi = prepareReportPivotOutput(selected, ['Branch','Product','Net Revenue'], new Map(),
      { row:'Product', column:'Branch', measure:'Net Revenue' }, false, (_, value) => value);
    expect(multi.measure).toBe(REPORT_ROW_COUNT);
    const single = selected.filter(row => row.Branch === 'Branch A');
    const net = single.reduce((sum,row) => {
      const amount = row['Net Revenue'];
      if (typeof amount !== 'number' || !Number.isFinite(amount)) throw new Error('Missing numeric fixture amount');
      return sum + amount;
    },0);
    const one = prepareReportPivotOutput(single, ['Branch','Product','Net Revenue'], new Map([['Net Revenue',net]]),
      {row:'Branch',column:'',measure:'Net Revenue'},false,(_,value)=>value);
    expect(one.output?.totalRow).toEqual({Branch:'Total','Net Revenue':net});
    expect(net).toBeCloseTo(49.51,2);
  });
  it('retains colliding labels as distinct output columns and refuses a bounded-overflow result', () => {
    const result = prepareReportPivotOutput([{Branch:'A',Product:'Loaded row count'},{Branch:'A',Product:'Branch'},{Branch:'A',Product:'Branch (2)'}],
      ['Branch','Product'],new Map(),{row:'Branch',column:'Product',measure:REPORT_ROW_COUNT},false,(_,value)=>value);
    expect(new Set(result.output?.headers).size).toBe(5);
    expect(result.output?.totalRow).toEqual({Branch:'Total','Loaded row count (2)':1,'Branch (2)':1,'Branch (2) (2)':1,'Loaded row count':3});
    const overflow = prepareReportPivotOutput(Array.from({length:51},(_,i)=>({Branch:'A',Product:'Product '+i})),
      ['Branch','Product'],new Map(),{row:'Product',column:'Branch',measure:REPORT_ROW_COUNT},false,(_,value)=>value);
    expect(overflow.result).toEqual({ok:false,reason:'too_many_groups'});
    expect(overflow.output).toBeNull();
  });
});
