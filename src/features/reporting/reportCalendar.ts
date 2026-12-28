import { addIsoDays } from '@/lib/businessTime';
import { validReportDate, type ReportDateRange } from './reportDatePresets';

export function reportCalendarMonth(date: string): string | null {
  return validReportDate(date) ? date.slice(0,7) : null;
}
export function shiftReportCalendarMonth(month: string, offset: number): string {
  if (!reportCalendarMonth(month+'-01') || !Number.isInteger(offset)) return month;
  const year=Number(month.slice(0,4)),index=Number(month.slice(5,7))-1;
  const next=year*12+index+offset;
  const nextYear=Math.floor(next/12),nextMonth=next%12+1;
  if(nextYear<1||nextYear>9999)return month;
  return String(nextYear).padStart(4,'0')+'-'+String(nextMonth).padStart(2,'0');
}
/** Display Sunday-first month grid, independently of the existing Monday-first
 * business-week preset. All calculations use date-only UTC to avoid DST drift. */
export function reportCalendarDays(month: string): string[] {
  const first=month+'-01';
  if (!validReportDate(first)) return [];
  const start=addIsoDays(first,-new Date(first+'T12:00:00Z').getUTCDay());
  return Array.from({length:42},(_,index)=>addIsoDays(start,index));
}
export function selectReportCalendarDay(day:string,draft:ReportDateRange,choosingEnd:boolean,asOfOnly:boolean) {
  if(!validReportDate(day))return {range:draft,choosingEnd};
  if(asOfOnly||!choosingEnd||!validReportDate(draft.from))return {range:{from:day,to:day},choosingEnd:!asOfOnly};
  return {range:{from:day<draft.from?day:draft.from,to:day<draft.from?draft.from:day},choosingEnd:false};
}
