import { describe, expect, it } from 'vitest';
import { reportCalendarDays,reportCalendarMonth,selectReportCalendarDay,shiftReportCalendarMonth } from '@/features/reporting/reportCalendar';

describe('report calendar date-only selection',()=>{
  it('draws a complete Sunday-first month grid without changing business week presets',()=>{
    const days=reportCalendarDays('2026-12');
    expect(days).toHaveLength(42);
    expect(days[0]).toBe('2026-11-29');
    expect(days[41]).toBe('2027-01-09');
    expect(days).toContain('2026-12-31');
    expect(new Set(days).size).toBe(42);
    expect(reportCalendarDays('2024-02')).toContain('2024-02-29');
    expect(reportCalendarDays('2026-02')).not.toContain('2026-02-29');
    expect(reportCalendarMonth('2026-02-30')).toBeNull();
  });
  it('navigates months across calendar year boundaries',()=>{
    expect(shiftReportCalendarMonth('2026-12',1)).toBe('2027-01');
    expect(shiftReportCalendarMonth('2026-01',-1)).toBe('2025-12');
  });
  it('selects start and end dates, reverse selections and single-date statement modes',()=>{
    const initial={from:'2026-12-10',to:'2026-12-12'};
    const start=selectReportCalendarDay('2026-12-20',initial,false,false);
    expect(start).toEqual({range:{from:'2026-12-20',to:'2026-12-20'},choosingEnd:true});
    expect(selectReportCalendarDay('2026-12-23',start.range,true,false)).toEqual({range:{from:'2026-12-20',to:'2026-12-23'},choosingEnd:false});
    expect(selectReportCalendarDay('2026-12-15',start.range,true,false)).toEqual({range:{from:'2026-12-15',to:'2026-12-20'},choosingEnd:false});
    expect(selectReportCalendarDay('2026-12-15',start.range,true,true)).toEqual({range:{from:'2026-12-15',to:'2026-12-15'},choosingEnd:false});
    expect(selectReportCalendarDay('2026-13-01',initial,false,false)).toEqual({range:initial,choosingEnd:false});
  });
});
