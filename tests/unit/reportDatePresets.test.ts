import { describe, expect, it } from 'vitest';
import { reportDatePreset, validReportDate } from '@/features/reporting/reportDatePresets';
import { businessDateISO } from '@/lib/businessTime';

describe('report toolbar calendar presets', () => {
  it('uses Cairo calendar dates, Monday week start and inclusive ends', () => {
    const today = businessDateISO(new Date('2026-12-27T22:15:00.000Z'));
    expect(today).toBe('2026-12-28');
    expect(reportDatePreset('today', today)).toEqual({ from: '2026-12-28', to: '2026-12-28' });
    expect(reportDatePreset('yesterday', today)).toEqual({ from: '2026-12-27', to: '2026-12-27' });
    expect(reportDatePreset('this_week', today)).toEqual({ from: '2026-12-28', to: '2026-12-28' });
    expect(reportDatePreset('last_week', today)).toEqual({ from: '2026-12-21', to: '2026-12-27' });
  });
  it('crosses year and leap month boundaries without local timezone shifts', () => {
    expect(reportDatePreset('last_month', '2027-01-02')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(reportDatePreset('last_month', '2028-03-01')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(reportDatePreset('this_month', '2026-12-28')).toEqual({ from: '2026-12-01', to: '2026-12-28' });
    expect(reportDatePreset('last7', '2027-01-02')).toEqual({ from: '2026-12-27', to: '2027-01-02' });
    expect(reportDatePreset('this_year', '2027-01-02')).toEqual({ from: '2027-01-01', to: '2027-01-02' });
    expect(validReportDate('2026-02-31')).toBe(false);
    expect(validReportDate('2028-02-29')).toBe(true);
  });
});
