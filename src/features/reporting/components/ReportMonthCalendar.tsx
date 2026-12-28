import { useLayoutEffect,useRef } from 'react';
import { ChevronLeft,ChevronRight } from 'lucide-react';
import { addIsoDays } from '@/lib/businessTime';
import { reportCalendarDays, reportCalendarMonth, shiftReportCalendarMonth } from '../reportCalendar';
import type { ReportDateRange } from '../reportDatePresets';

export function ReportMonthCalendar({month,range,minDate,isAr,onMonthChange,onChoose}:{
  month:string;range:ReportDateRange;minDate?:string;isAr:boolean;onMonthChange:(month:string)=>void;onChoose:(date:string)=>void;
}){
  const root=useRef<HTMLDivElement>(null),focusDay=useRef<string|null>(null);
  const locale=isAr?'ar-EG-u-nu-latn':'en-GB';
  const label=new Intl.DateTimeFormat(locale,{month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(month+'-01T12:00:00Z'));
  const days=reportCalendarDays(month);
  const tabDay=days.includes(range.to)&&(!minDate||range.to>=minDate)?range.to:days.find(day=>day.slice(0,7)===month&&(!minDate||day>=minDate));
  const weekdays=Array.from({length:7},(_,index)=>new Intl.DateTimeFormat(locale,{weekday:'short',timeZone:'UTC'}).format(new Date(Date.UTC(2026,0,4+index))));
  useLayoutEffect(()=>{
    if(!focusDay.current)return;
    const target=root.current?.querySelector<HTMLButtonElement>(`[data-calendar-date="${focusDay.current}"]`);
    if(target&&!target.disabled)target.focus({preventScroll:true});
    focusDay.current=null;
  },[month]);
  const move=(date:string,offset:number)=>{
    const next=addIsoDays(date,offset);
    if(minDate&&next<minDate)return;
    const nextMonth=reportCalendarMonth(next);
    if(!nextMonth)return;
    const existing=root.current?.querySelector<HTMLButtonElement>(`[data-calendar-date="${next}"]`);
    if(existing&&!existing.disabled){existing.focus({preventScroll:true});return;}
    focusDay.current=next;
    onMonthChange(nextMonth);
  };
  return <div ref={root} className="report-calendar" dir="ltr" data-testid="report-calendar-grid">
    <div className="report-calendar-heading">
      <button type="button" data-testid="report-calendar-previous" aria-label={isAr?'الشهر السابق':'Previous month'}
        onClick={()=>onMonthChange(shiftReportCalendarMonth(month,-1))}><ChevronLeft size={17} aria-hidden="true"/></button>
      <strong data-testid="report-calendar-month" aria-live="polite">{label}</strong>
      <button type="button" data-testid="report-calendar-next" aria-label={isAr?'الشهر التالي':'Next month'}
        onClick={()=>onMonthChange(shiftReportCalendarMonth(month,1))}><ChevronRight size={17} aria-hidden="true"/></button>
    </div>
    <div className="report-calendar-weekdays" aria-hidden="true">{weekdays.map((day,i)=><span key={i}>{day}</span>)}</div>
    <div className="report-calendar-dates" role="group" aria-label={isAr?'أيام الشهر':'Calendar dates'}>
      {days.map(day=>{
        const endpoint=day===range.from||day===range.to,inside=day>=range.from&&day<=range.to;
        return <button key={day} type="button" data-calendar-date={day} data-testid={`report-calendar-day-${day}`}
          aria-label={day} aria-pressed={inside} tabIndex={day===tabDay?0:-1} disabled={!!minDate&&day<minDate}
          data-adjacent={day.slice(0,7)!==month?'true':undefined} data-range={endpoint?'endpoint':inside?'inside':undefined}
          onClick={()=>onChoose(day)}
          onKeyDown={event=>{
            const offsets:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7};
            if(event.key in offsets){event.preventDefault();move(day,offsets[event.key]);}
          }}>{Number(day.slice(-2))}</button>;
      })}
    </div>
  </div>;
}
