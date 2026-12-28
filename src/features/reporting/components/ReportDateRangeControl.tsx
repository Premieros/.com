import { useRef,useState } from 'react';
import { CalendarRange, ChevronDown } from 'lucide-react';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { REPORT_DATE_PRESETS, reportDatePreset, validReportDate, type ReportDateRange, type ReportDatePreset } from '../reportDatePresets';
import { reportCalendarMonth, selectReportCalendarDay } from '../reportCalendar';
import { ReportMonthCalendar } from './ReportMonthCalendar';
import { ReportAnchoredPopover } from './ReportAnchoredPopover';

export function ReportDateRangeControl({ range, isAr, asOfOnly = false, disabled = false, onApply }: {
  range: ReportDateRange; isAr: boolean; asOfOnly?: boolean; disabled?: boolean;
  onApply: (range: ReportDateRange) => void;
}) {
  const history = useHistoryAccess();
  const trigger=useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(range);
  const [month,setMonth]=useState(()=>reportCalendarMonth(range.to)??reportDatePreset('today').to.slice(0,7));
  const [choosingEnd,setChoosingEnd]=useState(false);
  const [invalid, setInvalid] = useState(false);
  const choose = () => {
    if(open){setOpen(false);return;}
    setDraft(range);
    setMonth(reportCalendarMonth(range.to)??reportDatePreset('today').to.slice(0,7));
    setChoosingEnd(false);
    setInvalid(false);
    setOpen(true);
  };
  const preset=(key:ReportDatePreset)=>{
    const next=reportDatePreset(key);
    setDraft(asOfOnly?{from:next.to,to:next.to}:next);
    setMonth(next.to.slice(0,7));
    setChoosingEnd(false);setInvalid(false);
  };
  const chooseDay=(day:string)=>{
    const selected=selectReportCalendarDay(day,draft,choosingEnd,asOfOnly);
    setDraft(selected.range);setChoosingEnd(selected.choosingEnd);setInvalid(false);
    const nextMonth=reportCalendarMonth(day);if(nextMonth)setMonth(nextMonth);
  };
  const input=(key:'from'|'to',value:string)=>{
    setDraft(prev=>({...prev,[key]:value}));
    const nextMonth=reportCalendarMonth(value);if(nextMonth)setMonth(nextMonth);
    setChoosingEnd(false);setInvalid(false);
  };
  const apply = () => {
    const candidate = asOfOnly ? { from: draft.to, to: draft.to } : draft;
    if (!validReportDate(candidate.from) || !validReportDate(candidate.to) || candidate.from > candidate.to) {
      setInvalid(true);
      return;
    }
    const allowed = history.clampRange(candidate.from, candidate.to);
    if (allowed.from !== candidate.from || allowed.to !== candidate.to) {
      setInvalid(true);
      return;
    }
    onApply(candidate);
    setOpen(false);
  };
  const presetButton=(item:typeof REPORT_DATE_PRESETS[number])=><button key={item.key} type="button" data-testid={'report-date-preset-'+item.key}
    onClick={()=>preset(item.key)} className="report-date-preset">{isAr?item.ar:item.en}</button>;
  return <>
    <button ref={trigger} type="button" data-testid="report-date-range" aria-haspopup="dialog" aria-expanded={open}
      aria-label={isAr ? 'الفترة الزمنية للتقرير' : 'Report date range'} disabled={disabled}
      onClick={choose} className="report-toolbar-control border border-ui-border bg-ui-surface text-ui-text disabled:opacity-50">
      <CalendarRange size={15} aria-hidden="true" /><span dir="ltr" className="tabular-nums">{asOfOnly ? range.to : range.from + ' — ' + range.to}</span><ChevronDown size={13} aria-hidden="true" />
    </button>
    <ReportAnchoredPopover open={open} anchor={trigger} onClose={()=>setOpen(false)} rtl={isAr} width={410}
      title={isAr ? (asOfOnly ? 'تاريخ التقرير' : 'الفترة الزمنية') : (asOfOnly ? 'Report date' : 'Date range')}>
      <div data-testid="report-date-popup" className="report-date-popup">
        <div role="group" aria-label={isAr?'الفترات السريعة':'Quick periods'} className="report-date-preset-rail">
          {REPORT_DATE_PRESETS.slice(0,6).map(presetButton)}
          <details className="report-extra-presets"><summary>{isAr?'فترات أخرى':'Other periods'}</summary>{REPORT_DATE_PRESETS.slice(6).map(presetButton)}</details>
        </div>
        <ReportMonthCalendar month={month} range={draft} minDate={history.minDate} isAr={isAr} onMonthChange={setMonth} onChoose={chooseDay}/>
        <div className="report-date-footer">
          <p className="report-date-selection" aria-live="polite"><span>{asOfOnly?(isAr?'التاريخ المختار':'Selected date'):(choosingEnd?(isAr?'اختر تاريخ النهاية':'Choose an end date'):(isAr?'الفترة المختارة':'Selected range'))}</span>
            <strong dir="ltr" data-testid="report-date-draft">{asOfOnly?draft.to:draft.from+' — '+draft.to}</strong></p>
          <details className="report-manual-dates">
            <summary data-testid="report-manual-date-toggle">{isAr?'إدخال التاريخ يدويًا':'Enter dates manually'}</summary>
            <div className="report-manual-date-inputs">
              {!asOfOnly && <label>{isAr?'من تاريخ':'From'}<input type="date" data-testid="report-date-from" value={draft.from} min={history.minDate} onChange={event=>input('from',event.target.value)}/></label>}
              <label>{isAr?(asOfOnly?'حتى تاريخ':'إلى تاريخ'):(asOfOnly?'As of':'To')}<input type="date" data-testid="report-date-to" value={draft.to} min={history.minDate} onChange={event=>input('to',event.target.value)}/></label>
            </div>
          </details>
          {invalid&&<p role="alert" className="text-xs text-ui-danger">{isAr?'الفترة غير صالحة أو خارج نطاق التاريخ المسموح.':'Invalid date range or outside permitted history.'}</p>}
          <button type="button" data-testid="apply-report-date-range" onClick={apply} className="report-date-apply">{isAr?'عرض التقرير':'Run report'}</button>
        </div>
      </div>
    </ReportAnchoredPopover>
  </>;
}
