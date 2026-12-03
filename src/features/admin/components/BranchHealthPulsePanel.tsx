import { Activity } from 'lucide-react';
import { Card } from '@/components/PageHeader';
import { useLanguage } from '@/context/LanguageContext';
import { useBranchScope } from '@/lib/branchScope';

export interface BranchHealthSnapshot {
  success?: boolean;
  error?: string;
  branch_id?: string | null;
  generated_at?: string;
  active_shifts?: number;
  open_orders?: number;
  stale_empty_open_orders?: number;
  latest_daily_close_at?: string | null;
  active_print_jobs?: number;
  stale_active_print_jobs?: number;
  pending_work_authorizations?: number;
}

export function branchHealthSignals(snapshot: BranchHealthSnapshot) {
  const count = (value: unknown) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : 0;
  };
  return {
    shifts: count(snapshot.active_shifts),
    orders: count(snapshot.open_orders),
    printing: count(snapshot.active_print_jobs),
    stalledPrinting: count(snapshot.stale_active_print_jobs),
    approvals: count(snapshot.pending_work_authorizations),
  };
}

export type BranchHealthResult = { branchId: string; snapshot?: BranchHealthSnapshot };

export function BranchHealthPulsePanel({ rows, loading }: {
  rows: BranchHealthResult[] | null;
  loading: boolean;
}) {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const scope = useBranchScope();
  const names = new Map(scope.organizationBranches.map(branch => [
    branch.id, ar ? branch.name : (branch.name_en || branch.name),
  ]));
  const timestamp = new Intl.DateTimeFormat(lang, {
    timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short',
  });
  const displayDate = (value: string | null | undefined) =>
    value && Number.isFinite(Date.parse(value)) ? timestamp.format(new Date(value)) : '—';

  return (
    <Card className="overflow-hidden" data-testid="branch-health-pulse">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-border p-4">
        <div>
          <h2 className="flex items-center gap-2 font-bold"><Activity className="h-4 w-4 text-ui-primary" />{ar ? 'نشاط الفروع' : 'Branch activity'}</h2>
          <p className="text-xs text-ui-muted">
            {ar ? 'الورديات والطلبات ومهام الطباعة وآخر إقفال مسجل لكل فرع.' : 'Shifts, orders, print jobs and latest recorded close by branch.'}
          </p>
        </div>
      </div>
      {loading && <p role="status" className="p-4 text-sm text-ui-muted">{ar ? 'جارٍ تحميل نشاط الفروع…' : 'Loading branch activity…'}</p>}
      {!scope.selectedBranchIds.length && <p className="p-4 text-sm text-ui-muted">{ar ? 'اختر فرعًا من نطاق الفروع.' : 'Select a branch from the branch scope.'}</p>}
      {!loading && rows && <div className="grid gap-3 p-4 lg:grid-cols-2">
        {rows.map(({ branchId, snapshot }) => {
          const signals = snapshot ? branchHealthSignals(snapshot) : null;
          return <div key={branchId} className="rounded-xl border border-ui-border bg-ui-page-alt p-4">
            <h3 className="mb-3 font-semibold">{names.get(branchId) || (ar ? 'فرع غير معروف' : 'Unknown branch')}</h3>
            {!signals || !snapshot ? <p role="alert" className="text-sm text-ui-danger">
              {ar ? 'تعذر تحميل بيانات هذا الفرع، ولم تُعرض قيم افتراضية.' : 'Could not load this branch; no default zero values are shown.'}
            </p> : (
              <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                {([
                  ['shifts', ar ? 'ورديات مفتوحة' : 'Open shifts'],
                  ['orders', ar ? 'طلبات مفتوحة' : 'Open orders'],
                  ['printing', ar ? 'مهام طباعة نشطة' : 'Active print jobs'],
                  ['stalledPrinting', ar ? 'طباعة عالقة' : 'Stalled print jobs'],
                  ['approvals', ar ? 'اعتمادات معلقة' : 'Pending approvals'],
                ] as const).map(([key, label]) => (
                  <div key={key} className="rounded-lg border border-ui-border bg-ui-surface p-2">
                    <p className="text-xs text-ui-muted">{label}</p>
                    <p className="mt-1 text-lg font-bold tabular-nums">{signals[key]}</p>
                  </div>
                ))}
                <div className="rounded-lg border border-ui-border bg-ui-surface p-2">
                  <p className="text-xs text-ui-muted">{ar ? 'طلبات فارغة عالقة' : 'Stale empty orders'}</p>
                  <p className="mt-1 text-lg font-bold tabular-nums">{snapshot.stale_empty_open_orders ?? '—'}</p>
                </div>
                <div className="rounded-lg border border-ui-border bg-ui-surface p-2">
                  <p className="text-xs text-ui-muted">{ar ? 'آخر إقفال يوم مسجل' : 'Latest recorded day close'}</p>
                  <p className="mt-1 font-bold">{displayDate(snapshot.latest_daily_close_at)}</p>
                </div>
                <div className="rounded-lg border border-ui-border bg-ui-surface p-2">
                  <p className="text-xs text-ui-muted">{ar ? 'وقت اللقطة' : 'Snapshot time'}</p>
                  <p className="mt-1 font-bold">{displayDate(snapshot.generated_at)}</p>
                </div>
              </div>
            )}
          </div>;
        })}
      </div>}
    </Card>
  );
}
