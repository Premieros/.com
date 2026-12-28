import { useState } from 'react';
import { CalendarRange, ChevronDown } from 'lucide-react';
import { Modal } from '@/components/Modal';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { REPORT_DATE_PRESETS, reportDatePreset, validReportDate, type ReportDateRange } from '../reportDatePresets';

export function ReportDateRangeControl({ range, isAr, asOfOnly = false, disabled = false, onApply }: {
  range: ReportDateRange; isAr: boolean; asOfOnly?: boolean; disabled?: boolean;
  onApply: (range: ReportDateRange) => void;
}) {
  const history = useHistoryAccess();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(range);
  const [invalid, setInvalid] = useState(false);
  const choose = () => {
    setDraft(range);
    setInvalid(false);
    setOpen(true);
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
  return <>
    <button type="button" data-testid="report-date-range" aria-haspopup="dialog" aria-expanded={open}
      aria-label={isAr ? 'الفترة الزمنية للتقرير' : 'Report date range'} disabled={disabled}
      onClick={choose} className="report-toolbar-control border border-ui-border bg-ui-surface text-ui-text disabled:opacity-50">
      <CalendarRange size={15} aria-hidden="true" /><span dir="ltr" className="tabular-nums">{asOfOnly ? range.to : range.from + ' — ' + range.to}</span><ChevronDown size={13} aria-hidden="true" />
    </button>
    <Modal open={open} onClose={() => setOpen(false)} manageFocus title={isAr ? (asOfOnly ? 'تاريخ التقرير' : 'الفترة الزمنية') : (asOfOnly ? 'Report date' : 'Date range')}>
      <div data-testid="report-date-popup" className="grid min-w-0 gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]" dir={isAr ? 'rtl' : 'ltr'}>
        <div role="group" aria-label={isAr ? 'الفترات السريعة' : 'Quick periods'} className="grid grid-cols-2 content-start gap-1 sm:grid-cols-1 sm:border-e sm:border-ui-border sm:pe-3">
          {REPORT_DATE_PRESETS.map(preset => <button key={preset.key} type="button" data-testid={'report-date-preset-'+preset.key}
            onClick={() => { const next = reportDatePreset(preset.key); setDraft(asOfOnly ? { from: next.to, to: next.to } : next); setInvalid(false); }}
            className="rounded-md px-2.5 py-2 text-start text-sm font-semibold text-ui-text hover:bg-ui-primary-soft focus-visible:ring-2 focus-visible:ring-ui-ring">{isAr ? preset.ar : preset.en}</button>)}
        </div>
        <div className="min-w-0 space-y-3">
          {!asOfOnly && <label className="block text-xs font-semibold text-ui-muted">{isAr ? 'من تاريخ' : 'From'}<input type="date" data-testid="report-date-from" value={draft.from} min={history.minDate}
            onChange={event => { setDraft(prev => ({ ...prev, from: event.target.value })); setInvalid(false); }} className="mt-1 h-10 w-full min-w-0 rounded-md border border-ui-border bg-ui-surface px-2 text-sm text-ui-text" /></label>}
          <label className="block text-xs font-semibold text-ui-muted">{isAr ? (asOfOnly ? 'حتى تاريخ' : 'إلى تاريخ') : (asOfOnly ? 'As of' : 'To')}<input type="date" data-testid="report-date-to" value={draft.to}
            onChange={event => { setDraft(prev => ({ ...prev, to: event.target.value })); setInvalid(false); }} className="mt-1 h-10 w-full min-w-0 rounded-md border border-ui-border bg-ui-surface px-2 text-sm text-ui-text" /></label>
          <button type="button" data-testid="apply-report-date-range" onClick={apply} className="min-h-10 w-full rounded-md bg-ui-primary px-3 text-sm font-bold text-ui-primary-fg">{isAr ? 'عرض التقرير' : 'Run report'}</button>
          {invalid && <p role="alert" className="text-xs text-ui-danger">{isAr ? 'الفترة غير صالحة أو خارج نطاق التاريخ المسموح.' : 'Invalid date range or outside permitted history.'}</p>}
        </div>
      </div>
    </Modal>
  </>;
}
