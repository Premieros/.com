import { describe, expect, it } from 'vitest';
import { additiveReportCountKeys, sameUnitQuantityTotals } from '../../src/features/reporting/reportColumnTotals';

describe('report column totals', () => {
  it('only adds disjoint count columns; split payments and repeated products are not disjoint', () => {
    expect([...additiveReportCountKeys('sales_by_employee','en')]).toEqual(['Invoices']);
    expect([...additiveReportCountKeys('daily_closing_range','ar')]).toEqual(['عدد الفواتير','عدد الشفتات']);
    expect(additiveReportCountKeys('sales_by_payment','en').size).toBe(0);
    expect(additiveReportCountKeys('sales_component_reconciliation','ar').size).toBe(0);
  });
  it('sums signed measured quantities only when each row has the identical recorded unit', () => {
    const a = {'Measurement unit':'kg',Quantity:3.5};
    const b = {'Measurement unit':'kg',Quantity:-1};
    expect([...sameUnitQuantityTotals('inventory','en',[a,b],['Quantity'])]).toEqual([['Quantity',2.5]]);
    expect(sameUnitQuantityTotals('inventory','en',[a,{...b,'Measurement unit':'piece'}],['Quantity']).size).toBe(0);
    expect(sameUnitQuantityTotals('inventory','en',[{...a,'Measurement unit':'Not recorded'}],['Quantity']).size).toBe(0);
    expect(sameUnitQuantityTotals('inventory','en',[{...a,Quantity:null}],['Quantity']).size).toBe(0);
    expect(sameUnitQuantityTotals('inventory','en',[a,b],['Item']).size).toBe(0);
  });
  it('does not guess units or add prices even if all values are numbers', () => {
    expect(sameUnitQuantityTotals('sales_by_product','en',[{'Net Quantity':2}],['Net Quantity']).size).toBe(0);
    expect(sameUnitQuantityTotals('inventory','ar',[{'وحدة القياس':'كجم','الكمية':1,'تكلفة الوحدة الحالية':7}],['تكلفة الوحدة الحالية']).size).toBe(0);
  });
});
