import { addIsoDays, businessDateISO } from '@/lib/businessTime';

export type ReportDatePreset = 'today' | 'yesterday' | 'this_week' | 'last_week' | 'this_month' | 'last_month' | 'last7' | 'last30' | 'this_year';
export type ReportDateRange = { from: string; to: string };

export const REPORT_DATE_PRESETS: readonly { key: ReportDatePreset; ar: string; en: string }[] = [
  { key: 'today', ar: 'اليوم', en: 'Today' },
  { key: 'yesterday', ar: 'أمس', en: 'Yesterday' },
  { key: 'this_week', ar: 'هذا الأسبوع', en: 'This week' },
  { key: 'last_week', ar: 'الأسبوع الماضي', en: 'Last week' },
  { key: 'this_month', ar: 'هذا الشهر', en: 'This month' },
  { key: 'last_month', ar: 'الشهر الماضي', en: 'Last month' },
  { key: 'last7', ar: 'آخر 7 أيام', en: 'Last 7 days' },
  { key: 'last30', ar: 'آخر 30 يومًا', en: 'Last 30 days' },
  { key: 'this_year', ar: 'هذه السنة', en: 'This year' },
];

export function validReportDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(value + 'T12:00:00Z'))
    && new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value;
}

/** Dates are calendar days in the existing Cairo business timezone, not
 * browser-local instants. Weeks start Monday; the current period ends today. */
export function reportDatePreset(key: ReportDatePreset, today = businessDateISO()): ReportDateRange {
  if (!validReportDate(today)) throw new Error('Invalid report calendar date');
  const monthStart = today.slice(0, 7) + '-01';
  const weekStart = addIsoDays(today, -((new Date(today + 'T12:00:00Z').getUTCDay() + 6) % 7));
  switch (key) {
    case 'today': return { from: today, to: today };
    case 'yesterday': { const day = addIsoDays(today, -1); return { from: day, to: day }; }
    case 'this_week': return { from: weekStart, to: today };
    case 'last_week': return { from: addIsoDays(weekStart, -7), to: addIsoDays(weekStart, -1) };
    case 'this_month': return { from: monthStart, to: today };
    case 'last_month': { const end = addIsoDays(monthStart, -1); return { from: end.slice(0, 7) + '-01', to: end }; }
    case 'last7': return { from: addIsoDays(today, -6), to: today };
    case 'last30': return { from: addIsoDays(today, -29), to: today };
    case 'this_year': return { from: today.slice(0, 4) + '-01-01', to: today };
  }
}
