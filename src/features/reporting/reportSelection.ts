import type { ReportType } from './reportFilters';

export type FinancialView =
  | 'trial_balance'
  | 'ledger'
  | 'treasury_statement'
  | 'inventory_movement'
  | 'income'
  | 'balance_sheet'
  | 'ar_aging'
  | 'ap_aging'
  | 'aging_summary'
  | 'cash_flow'
  | 'party_statement';

export const FINANCIAL_REPORTS: Array<{ key: FinancialView; ar: string; en: string }> = [
  { key: 'treasury_statement', ar: 'كشف حساب بنك / خزنة', en: 'Bank / Treasury Statement' },
  { key: 'inventory_movement', ar: 'حركة صنف', en: 'Item Movement' },
  { key: 'ledger', ar: 'دفتر الأستاذ', en: 'General Ledger' },
  { key: 'trial_balance', ar: 'ميزان المراجعة', en: 'Trial Balance' },
  { key: 'income', ar: 'قائمة الدخل', en: 'Income Statement' },
  { key: 'balance_sheet', ar: 'الميزانية', en: 'Balance Sheet' },
  { key: 'ar_aging', ar: 'أعمار ديون العملاء', en: 'AR Aging' },
  { key: 'ap_aging', ar: 'أعمار ديون الموردين', en: 'AP Aging' },
  { key: 'aging_summary', ar: 'ملخص الذمم', en: 'Aging Summary' },
  { key: 'cash_flow', ar: 'التدفقات النقدية', en: 'Cash Flow' },
  { key: 'party_statement', ar: 'كشف حساب عميل / مورد', en: 'Party Statement' },
];

export const SPECIAL_REPORTS = [
  { key: 'recorded_raw_consumption', ar: 'صافي استهلاك الخامات المسجل', en: 'Recorded net raw consumption' },
  { key: 'recorded_product_consumption', ar: 'استهلاك الخامات المسجّل حسب المنتج', en: 'Recorded raw consumption by product' },
  { key: 'recorded_unit_consumption', ar: 'استهلاك الوحدات المصنّعة المسجّل', en: 'Recorded manufactured-unit consumption' },
  { key: 'peak_hours', ar: 'أوقات الذروة', en: 'Peak hours' },
] as const;
export type SpecialReport = (typeof SPECIAL_REPORTS)[number]['key'];
export type ReportSelection = { type: ReportType } | { section: 'financial'; view: FinancialView } | { section: 'special'; view: SpecialReport };
