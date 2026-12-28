import type { ReportType } from './reportFilters';
import { getReportExcelProfile } from './reportExcelProfiles';

/** An integer format alone does not mean rows are disjoint. Split payments
 * can count one invoice twice; product counts can repeat across components. */
export function additiveReportCountKeys(type: ReportType, lang: 'ar' | 'en'): Set<string> {
  const disjoint: ReportType[] = ['sales_by_employee', 'cashier_performance', 'component_consumption', 'daily_closing_range'];
  return new Set(disjoint.includes(type) ? getReportExcelProfile(type, lang).integerColumns : []);
}

export function sameUnitQuantityTotals(type: ReportType, lang: 'ar' | 'en', rows: Record<string, unknown>[], columns: string[]): Map<string, number> {
  const label = (ar: string, en: string) => lang === 'ar' ? ar : en;
  const units = type === 'inventory' ? label('وحدة القياس', 'Measurement unit') : label('الوحدة', 'Unit');
  const fields = type === 'inventory' ? [label('الكمية', 'Quantity')]
    : type === 'sales_by_product' ? [label('صافي الكمية', 'Net Quantity')]
    : type === 'raw_material_consumption' ? [label('رصيد أول المدة','Opening Qty'), label('المشتريات كمية','Purchase Qty'), label('تحويلات داخلة','Transfer In'), label('تحويلات خارجة','Transfer Out'), label('استهلاك المبيعات','Sales Consumption Qty'), label('الهالك','Waste Qty'), label('تسويات وحركات أخرى','Other Net Qty'), label('رصيد آخر المدة','Closing Qty')] : [];
  const unit = rows[0]?.[units];
  if (typeof unit !== 'string' || !unit.trim() || ['-', '—', 'Not recorded', 'Unavailable', 'Unknown', 'غير مسجل', 'غير متاح', 'غير معروف'].includes(unit.trim()) || !rows.every(row => row[units] === unit)) return new Map();
  return new Map(fields.flatMap(key => {
    if (!columns.includes(key)) return [];
    const values = rows.map(row => row[key]);
    if (!values.every((value): value is number => typeof value === 'number' && Number.isFinite(value))) return [];
    const total = values.reduce((sum, value) => sum + value, 0);
    return Number.isFinite(total) ? [[key, total] as const] : [];
  }));
}
