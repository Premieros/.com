import { describe, expect, it } from 'vitest';
import { formatRegisterDate } from '@/lib/format';

describe('reviewed register date display', () => {
  const date = new Date(2026, 0, 15, 12);
  it('uses Arabic month, Gregorian year and Latin digits', () => {
    const result = formatRegisterDate(date, 'ar');
    expect(result).toMatch(/يناير/);
    expect(result).toContain('2026');
    expect(result).toContain('15');
    expect(result).not.toMatch(/[٠-٩۰-۹]/);
  });
  it('uses the selected English UI language', () => {
    expect(formatRegisterDate(date, 'en')).toMatch(/Jan.*15.*2026/);
  });
});
