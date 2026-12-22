import { describe, expect, it } from 'vitest';
import { aggregateAuthorizedReportRows as pivot, reportPivotDimensions, REPORT_ROW_COUNT } from '../../src/features/reporting/reportPivot';
const rows = [
  { branch:'A', type:'Cash', net:100, margin:0.3 },
  { branch:'A', type:'Card', net:8, margin:0.4 },
  { branch:'B', type:'Cash', net:-15, margin:0.2 },
  { branch:'B', type:null, net:2, margin:0.5 },
];

describe('Odoo-style report analysis of authorized existing data only', () => {
  it('uses all loaded rows, including negative values and missing labels, and keeps existing totals', () => {
    expect(reportPivotDimensions(rows, ['branch','type','net','margin'])).toEqual(['branch','type']);
    const result = pivot(rows, 'branch', 'type', 'net', new Map([['net',95]]));
    expect(result).toEqual({ok:true,data:{columns:['Cash','Card',null],groups:[{label:'A',values:[100,8,0],total:108},{label:'B',values:[-15,0,2],total:-13}],columnTotals:[85,8,2],grandTotal:95,rowCount:4}});
  });
  it('counts rows without requiring a money measure, including groups of multiple branches', () => {
    const result=pivot(rows,'type',null,REPORT_ROW_COUNT,new Map());
    expect(result.ok&&result.data.grandTotal).toBe(4);
  });
  it('cannot turn non-additive margins, incomplete values or mismatched totals into monetary truth', () => {
    expect(pivot(rows,'branch',null,'margin',new Map([['net',95]]))).toEqual({ok:false,reason:'invalid'});
    expect(pivot(rows,'branch',null,'net',new Map([['net',96]]))).toEqual({ok:false,reason:'invalid'});
    expect(pivot([...rows,{branch:'A',type:'Cash',net:null,margin:1}],'branch',null,'net',new Map([['net',95]]))).toEqual({ok:false,reason:'invalid'});
    expect(pivot(rows,'branch','branch',REPORT_ROW_COUNT,new Map())).toEqual({ok:false,reason:'invalid'});
  });
  it('fail-closes if row or cell limits would silently drop groups', () => {
    const large = Array.from({length:51},(_,i)=>({name:'group '+i}));
    expect(pivot(large,'name',null,REPORT_ROW_COUNT,new Map())).toEqual({ok:false,reason:'too_many_groups'});
    expect(pivot(Array.from({length:20001},()=>({name:'same'})),'name',null,REPORT_ROW_COUNT,new Map())).toEqual({ok:false,reason:'too_many_rows'});
  });
});
