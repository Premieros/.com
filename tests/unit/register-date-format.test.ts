import { describe, expect, it } from 'vitest';
import { formatRegisterDate, formatRegisterDateTime } from '@/lib/format';

describe('reviewed register date display', () => {
  const date = new Date(2026, 0, 15, 12);
  it('uses Arabic month, Gregorian year and Latin digits', () => {
    const result = formatRegisterDate(date, 'ar');
    expect(result).toMatch(/يناير/);
    expect(result).toContain('2026');
    expect(result).toContain('15');
    expect(result).not.toMatch(/[٠-٩۰-۹]/);
  });
  it('preserves Gregorian date and Latin digits with localized time', () => {
    for (const lang of ['ar','en'] as const) {
      const value = formatRegisterDateTime(date,lang);
      expect(value).toContain('2026');
      expect(value).toContain('15');
      expect(value).toMatch(/12:00/);
      expect(value).not.toMatch(/[٠-٩۰-۹]/);
    }
  });
  it('uses the selected English UI language', () => {
    expect(formatRegisterDate(date, 'en')).toMatch(/Jan.*15.*2026/);
  });
});
