import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, ShieldCheck, AlertTriangle, Link2, CheckCircle2 } from 'lucide-react';
import { accounting, type OrgAccountSyncFields, type OrgAccountSyncCandidate, type OrgAccountSyncRequest, type OrgAccountSyncWorkbench } from '@/api/domains/accounting';
import { DesignPanel } from '@/components/design/DesignPanel';
import { Button } from '@/components/Button';
import { useToast } from '@/components/Toast';
import { useLanguage } from '@/context/LanguageContext';
import { useAuth } from '@/context/AuthContext';
import { useCan } from '@/lib/permissions';

const FIELDS: Array<keyof OrgAccountSyncFields> = [
  'code','name','name_en','account_type','is_system','is_active',
];
const FIELD_AR: Record<keyof OrgAccountSyncFields,string> = {
  code:'الرمز',name:'الاسم',name_en:'الاسم الإنجليزي',
  account_type:'النوع',is_system:'حساب نظام',is_active:'نشط',
};
const FIELD_EN: Record<keyof OrgAccountSyncFields,string> = {
  code:'Code',name:'Name',name_en:'English name',
  account_type:'Type',is_system:'System account',is_active:'Active',
};
// Keep database status codes intact for logic, but show the person a clear label.
const STATUS_LABELS: Record<string, [string,string]> = {
  UNMAPPED_BRANCH_ACCOUNT: ['غير مربوط بدليل المؤسسة', 'Not linked to organization chart'],
  MAPPED_OK: ['مرتبط ومطابق', 'Linked and matching'],
  MISSING_ORGANIZATION: ['المؤسسة غير محددة', 'Organization missing'],
  BRANCH_ID_MISMATCH: ['اختلاف الفرع', 'Branch mismatch'],
  ORGANIZATION_ID_MISMATCH: ['اختلاف المؤسسة', 'Organization mismatch'],
  MISSING_ORGANIZATION_ACCOUNT: ['الحساب المؤسسي غير موجود', 'Organization account missing'],
  CODE_DRIFT: ['اختلاف رمز الحساب', 'Account code differs'],
  ACCOUNT_TYPE_DRIFT: ['اختلاف نوع الحساب', 'Account type differs'],
  NAME_DRIFT: ['اختلاف الاسم', 'Account name differs'],
  TRANSLATION_DRIFT: ['اختلاف الاسم الإنجليزي', 'Translation differs'],
  SYSTEM_FLAG_DRIFT: ['اختلاف تعريف حساب النظام', 'System account flag differs'],
  ACTIVE_STATUS_DRIFT: ['اختلاف حالة النشاط', 'Active status differs'],
  READY: ['جاهز للتقديم للموافقة', 'Ready to submit for approval'],
  MANUAL_REVIEW_REQUIRED: ['يحتاج مراجعة فنية', 'Technical review required'],
  SIBLING_DEFINITION_CONFLICT: ['اختلاف تعريف الحساب بين الفروع', 'Branch definitions conflict'],
  MASTER_DEFINITION_CONFLICT: ['اختلاف عن تعريف المؤسسة', 'Organization definition conflict'],
  ALREADY_SYNCED: ['تمت المزامنة', 'Already synchronized'],
  ACCOUNT_NOT_FOUND: ['الحساب غير موجود', 'Account not found'],
  PENDING: ['بانتظار الاعتماد', 'Awaiting approval'],
  APPLIED: ['تم الاعتماد والتنفيذ', 'Approved and applied'],
  REJECTED: ['مرفوض', 'Rejected'],
  STALE: ['تغيرت البيانات', 'Source changed'],
  EXPIRED: ['انتهت الصلاحية', 'Expired'],
  LINK_NEW: ['ربط حساب موجود', 'Link existing account'],
  REFRESH_LABELS: ['تحديث تعريف الحساب', 'Update account labels'],
  ORGANIZATION_ACCESS_REQUIRED: ['ليس لديك صلاحية مراجعة جميع فروع المؤسسة. اختر مؤسسة مصرحًا بها.', 'You need access to every branch of this organization. Choose an authorized organization.'],
  NOT_AUTHORIZED: ['لا توجد صلاحية للمراجعة', 'Review permission required'],
  AUTH_REQUIRED: ['انتهت الجلسة، سجل الدخول مجددًا', 'Sign in again'],
};
const statusLabel = (value: string | null | undefined, ar: boolean) => value
  ? (STATUS_LABELS[value]?.[ar ? 0 : 1] ?? value) : '—';
const PAGE_SIZE = 20;

const pretty = (value: unknown, ar: boolean): string => {
  if (value === null || value === undefined || value === '') return '—';
  if (value === true) return ar ? 'نعم' : 'Yes';
  if (value === false) return ar ? 'لا' : 'No';
  return String(value);
};
function AccountComparison({ proposed, current, master, ar }: {
  proposed: OrgAccountSyncFields | null;
  current: OrgAccountSyncFields | null;
  master: OrgAccountSyncFields | null;
  ar: boolean;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-ui-border" data-testid="organization-account-compare">
      <table className="w-full min-w-[540px] text-sm">
        <thead className="bg-ui-page-alt text-ui-muted">
          <tr>
            <th className="p-3 text-start">{ar ? 'الحقل' : 'Field'}</th>
            <th className="p-3 text-start">{ar ? 'وقت الطلب' : 'Proposed snapshot'}</th>
            <th className="p-3 text-start">{ar ? 'الحساب الحالي بالفرع' : 'Live branch account'}</th>
            <th className="p-3 text-start">{ar ? 'الحساب المؤسسي' : 'Organization shadow'}</th>
          </tr>
        </thead>
        <tbody>
          {FIELDS.map(field => {
            const changed = proposed !== null && current !== null && proposed[field] !== current[field];
            const differsFromMaster = current !== null && master !== null && current[field] !== master[field];
            return (
              <tr key={field} className="border-t border-ui-border">
                <th className="p-3 text-start font-medium text-ui-text">{(ar ? FIELD_AR : FIELD_EN)[field]}</th>
                <td className="p-3 text-ui-muted">{pretty(proposed?.[field],ar)}</td>
                <td className={`p-3 ${changed ? 'font-semibold text-ui-danger' : 'text-ui-text'}`}>
                  {pretty(current?.[field],ar)}
                </td>
                <td className={`p-3 ${differsFromMaster ? 'font-semibold text-ui-warning' : 'text-ui-text'}`}>
                  {pretty(master?.[field],ar)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** UI is informational; all permissions, tenant isolation and source revalidation are enforced by database RPCs. */
export function OrganizationAccountSyncWorkbench({ initialOrganizationId = '' }: { initialOrganizationId?: string } = {}) {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const can = useCan();
  const { user } = useAuth();
  const { show } = useToast();
  const [workbench,setWorkbench] = useState<OrgAccountSyncWorkbench | null>(null);
  const [organization,setOrganization] = useState(initialOrganizationId);
  const [organizations,setOrganizations] = useState<NonNullable<OrgAccountSyncWorkbench['organizations']>>([]);
  const [candidateSearch,setCandidateSearch] = useState('');
  const [candidatePage,setCandidatePage] = useState(1);
  const loadGeneration = useRef(0);
  const [loading,setLoading] = useState(false);
  const [busy,setBusy] = useState(false);
  const [loadError,setLoadError] = useState('');
  const [candidate,setCandidate] = useState<OrgAccountSyncCandidate | null>(null);
  const [selectedId,setSelectedId] = useState<string | null>(null);
  const [reason,setReason] = useState('');
  const [reviewNote,setReviewNote] = useState('');
  const [statusFilter,setStatusFilter] = useState('ALL');

  const canManage = can('accounts.manage');
  const canReview = canManage && can('approvals.review') && Boolean(workbench?.can_review);
  const load = useCallback(async () => {
    if (!canManage) return;
    const generation = ++loadGeneration.current;
    setLoading(true);
    setLoadError('');
    setWorkbench(null);
    setCandidate(null);
    setReason('');
    try {
      const { data,error } = await accounting.getOrganizationAccountSyncWorkbench({
        p_organization_id:organization || null,p_limit:100,
      });
      if (generation !== loadGeneration.current) return;
      if (error || !data?.success) {
        setLoadError(error?.message || data?.error || 'Unable to load organization account review');
      } else {
        setWorkbench(data);
        setOrganizations(data.organizations ?? []);
      }
    } catch (cause) {
      if (generation === loadGeneration.current) setLoadError(cause instanceof Error ? cause.message : 'Unable to load organization account review');
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  },[canManage,organization]);

  useEffect(() => { void load(); return () => { loadGeneration.current += 1; }; },[load]);

  const selected = workbench?.requests?.find(r => r.id === selectedId) ?? null;
  const requests = (workbench?.requests ?? []).filter(r => statusFilter === 'ALL' || r.status === statusFilter);
  const candidates = workbench?.candidates ?? [];
  const query = candidateSearch.trim().toLocaleLowerCase();
  const filteredCandidates = candidates.filter(row => !query || [row.code,row.source.name,row.source.name_en,row.organization_name,row.branch_name]
    .some(value => value?.toLocaleLowerCase().includes(query)));
  const totalPages = Math.max(1,Math.ceil(filteredCandidates.length / PAGE_SIZE));
  const page = Math.min(candidatePage,totalPages);
  const visibleCandidates = filteredCandidates.slice((page-1)*PAGE_SIZE,page*PAGE_SIZE);
  const readyCount = candidates.filter(row => row.plan_status === 'READY').length;
  const existingPending = candidate && workbench?.requests?.some(
    r => r.branch_account_id===candidate.branch_account_id && r.status==='PENDING'
  );

  const submitRequest = async () => {
    if (!candidate || busy || candidate.plan_status!=='READY' || reason.trim().length<3) return;
    setBusy(true);
    try {
      const { data,error } = await accounting.requestOrganizationAccountSync({
        p_branch_account_id:candidate.branch_account_id,p_reason:reason.trim(),
      });
      if (error || !data?.success) show(error?.message || data?.error || 'Request failed','error');
      else {
        show(ar ? 'تم تقديم طلب المزامنة للمراجعة' : 'Sync request sent for review','success');
        setCandidate(null);setReason('');
        await load();
      }
    } finally { setBusy(false); }
  };

  const decide = async (item: OrgAccountSyncRequest, approve: boolean) => {
    if (busy || !canReview || item.requester_id===user?.id ||
      (approve && item.stale) || reviewNote.trim().length<3) return;
    const confirmed = window.confirm(approve
      ? (ar ? 'تأكيد اعتماد مزامنة الحساب المؤسسي بعد مراجعة الفروق؟' : 'Approve organization shadow sync after reviewing the differences?')
      : (ar ? 'تأكيد رفض طلب المزامنة؟' : 'Reject this synchronization request?'));
    if (!confirmed) return;
    setBusy(true);
    try {
      const { data,error } = await accounting.decideOrganizationAccountSync({
        p_request_id:item.id,p_approve:approve,p_note:reviewNote.trim(),
      });
      if (error || !data?.success) show(error?.message || data?.error || 'Decision failed','error');
      else {
        show(approve ? (ar ? 'تم اعتماد المزامنة' : 'Synchronization approved')
          : (ar ? 'تم رفض المزامنة' : 'Synchronization rejected'),'success');
        setReviewNote('');
        await load();
      }
    } finally {setBusy(false);}
  };

  if (!canManage) return null;
  return (
    <div className="space-y-4" data-testid="organization-account-sync-workbench">
      <DesignPanel
        title={ar ? 'مراجعة مزامنة الحسابات المؤسسية' : 'Organization Account Sync Review'}
        description={ar
          ? 'طلبات منفصلة للمزامنة بموافقة شخصين. لا تُغيّر أي قيود مُرحّلة أو حسابات الفروع الأصلية.'
          : 'Two-person approved shadow chart synchronization. Posted journals and original branch accounts are unchanged.'}
        icon={<ShieldCheck className="h-5 w-5 text-ui-primary" />}
        actions={<Button variant="outline" size="sm" disabled={loading || busy} onClick={() => void load()}>
          <RefreshCw className="h-4 w-4" />{ar ? 'تحديث' : 'Refresh'}
        </Button>}
      >
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="coa-sync-organization" className="text-sm font-medium text-ui-text">
            {ar ? 'المؤسسة' : 'Organization'}
          </label>
          <select id="coa-sync-organization" value={organization}
            onChange={e => {setOrganization(e.target.value);setSelectedId(null);setCandidate(null);setCandidatePage(1);setCandidateSearch('');setReason('');setReviewNote('');}}
            disabled={busy}
            className="min-h-10 rounded-lg border border-ui-border bg-ui-surface p-2 text-sm text-ui-text">
            <option value="">{ar ? 'كل المؤسسات المصرّح بها' : 'All authorized organizations'}</option>
            {organization && !organizations.some(o=>o.id===organization) && <option value={organization}>{ar ? 'المؤسسة الحالية' : 'Current organization'}</option>}
            {organizations.map(o =>
              <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <span className="ms-auto text-xs text-ui-muted">
            {ar ? 'عرض أول 100 نتيجة لكل قسم' : 'Showing up to 100 per section'}
          </span>
        </div>
        {loading && <p role="status" className="mt-3 text-sm text-ui-muted">{ar ? 'جارِ التحميل...' : 'Loading...'}</p>}
        {loadError && <p role="alert" className="mt-3 text-sm text-ui-danger">{statusLabel(loadError,ar)}</p>}
        {!loading && !loadError && <p className="mt-3 text-xs text-ui-muted">
          {ar
            ? 'يعرض النظام فقط المؤسسات التي تملك صلاحية الوصول إلى جميع فروعها؛ يُعاد التحقق من جميع البيانات عند الاعتماد.'
            : 'Only fully authorized organizations are shown. All source data and permissions are rechecked during approval.'}
        </p>}
      </DesignPanel>

      <DesignPanel title={ar ? 'الحسابات التي تحتاج مراجعة' : 'Account Changes Requiring Review'}
        description={ar ? 'حسابات موجودة بالفعل تحتاج ربطًا أو تحديث تعريفها المؤسسي. الأرصدة والقيود لا تتغير.' : 'Existing accounts requiring a link or definition update. Balances and posted journals do not change.'}>
        {!loading && !loadError && candidates.length > 0 && <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="coa-review-controls">
          <label className="min-w-0 flex-1 sm:max-w-sm">
            <span className="sr-only">{ar ? 'بحث في الحسابات' : 'Search review accounts'}</span>
            <input type="search" value={candidateSearch} onChange={e=>{setCandidateSearch(e.target.value);setCandidatePage(1);}}
              placeholder={ar ? 'بحث بالرمز أو اسم الحساب أو الفرع' : 'Search code, account or branch'}
              className="min-h-10 w-full rounded-lg border border-ui-border bg-ui-surface px-3 text-sm text-ui-text" />
          </label>
          <span className="rounded-lg bg-ui-success-soft px-3 py-2 text-xs font-semibold text-ui-success" data-testid="coa-ready-count">{ar ? `${readyCount} جاهز للتقديم ضمن النتائج المحمّلة` : `${readyCount} ready among loaded results`}</span>
          <span className="text-xs text-ui-muted" data-testid="coa-loaded-count">{ar ? `${filteredCandidates.length} من ${candidates.length} نتيجة محمّلة` : `${filteredCandidates.length} of ${candidates.length} loaded`}</span>
        </div>}
        {loading || loadError ? null : filteredCandidates.length===0 ? <p className="p-4 text-sm text-ui-muted" data-testid="coa-no-candidates">
          {query ? (ar ? 'لا توجد حسابات مطابقة للبحث.' : 'No accounts match this search.') : (ar ? 'لا توجد حسابات تحتاج مزامنة حالياً.' : 'No accounts currently require synchronization.')}
        </p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-ui-border text-ui-muted">
                <th className="p-3 text-start">{ar ? 'المؤسسة / الفرع' : 'Organization / Branch'}</th>
                <th className="p-3 text-start">{ar ? 'الحساب' : 'Account'}</th>
                <th className="p-3 text-start">{ar ? 'الحالة' : 'Status'}</th>
                <th className="p-3 text-start">{ar ? 'المراجعة' : 'Review'}</th>
              </tr></thead>
              <tbody>{visibleCandidates.map(row => <tr key={row.branch_account_id} className="border-b border-ui-border">
                <td className="p-3 text-ui-text">{row.organization_name}<span className="block text-xs text-ui-muted">{row.branch_name}</span></td>
                <td className="p-3 text-ui-text"><span className="font-mono">{row.code}</span><span className="block text-xs">{row.source.name}</span></td>
                <td className="p-3 text-ui-muted"><span title={row.mapping_status}>{statusLabel(row.mapping_status,ar)}</span><span title={row.plan_status} className={`block text-xs ${row.plan_status==='READY' ? 'text-ui-success' : 'text-ui-warning'}`}>{statusLabel(row.plan_status,ar)}</span></td>
                <td className="p-3"><Button size="sm" variant="outline" onClick={() => {
                  setCandidate(row);setSelectedId(null);setReason('');
                }}>{ar ? 'عرض الفروق' : 'Compare'}</Button></td>
              </tr>)}</tbody>
            </table>
            {totalPages>1 && <div className="flex items-center justify-between gap-2 border-t border-ui-border px-2 py-3 text-xs" data-testid="coa-candidate-pagination">
              <span>{ar ? `صفحة ${page} من ${totalPages}` : `Page ${page} of ${totalPages}`}</span>
              <div className="flex gap-1"><Button size="sm" variant="outline" disabled={page<=1} onClick={()=>setCandidatePage(page-1)}>{ar ? 'السابق' : 'Previous'}</Button>
                <Button size="sm" variant="outline" disabled={page>=totalPages} onClick={()=>setCandidatePage(page+1)}>{ar ? 'التالي' : 'Next'}</Button></div>
            </div>}
          </div>
        )}
        {candidate && <div className="mt-5 space-y-3 rounded-xl border border-ui-border bg-ui-page-alt p-4" data-testid="coa-candidate-detail">
          <h3 className="font-semibold text-ui-text">{candidate.code} — {candidate.branch_name}</h3>
          {!candidate.master && <p className="text-sm text-ui-muted">{ar ? 'الحساب موجود في الفرع؛ لا يوجد تعريف مؤسسي لهذا الرمز بعد.' : 'The account exists in the branch; there is no organization definition for this code yet.'}</p>}
          <AccountComparison ar={ar} proposed={null} current={candidate.source} master={candidate.master}/>
          {candidate.plan_status !== 'READY' && <p role="alert" className="flex items-center gap-2 text-sm text-ui-danger">
            <AlertTriangle className="h-4 w-4"/>{ar ? 'هذا التغيير يتطلب مراجعة تقنية؛ لا يمكن إرساله تلقائياً.' : 'This change requires manual technical review and cannot be submitted.'}
          </p>}
          {existingPending && <p className="text-sm text-ui-muted">{ar ? 'لهذا الحساب طلب معلق بالفعل.' : 'An approval request is already pending for this account.'}</p>}
          <label className="block text-sm font-medium text-ui-text" htmlFor="coa-request-reason">
            {ar ? 'سبب طلب المزامنة (ثلاثة أحرف على الأقل)' : 'Reason for synchronization (at least 3 characters)'}
          </label>
          <textarea id="coa-request-reason" className="w-full rounded-lg border border-ui-border bg-ui-surface p-2 text-ui-text"
            rows={2} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} />
          <div className="flex gap-2">
            <Button onClick={() => void submitRequest()} disabled={busy || loading || !!existingPending ||
              candidate.plan_status !== 'READY' || reason.trim().length<3}>
              <Link2 className="h-4 w-4" />{ar ? 'إرسال للموافقة' : 'Submit for approval'}
            </Button>
            <Button variant="ghost" onClick={() => setCandidate(null)}>{ar ? 'إغلاق' : 'Close'}</Button>
          </div>
        </div>}
      </DesignPanel>

      <DesignPanel title={ar ? 'طلبات الاعتماد وسجل القرارات' : 'Approval Queue and Decision History'}
        description={ar ? 'كل طلب يتضمن نسخة وقت التقديم والحالة الحالية ونتيجة المراجعة.' : 'Each request contains its frozen proposal, live state and decision outcome.'}>
        <div className="mb-3 flex items-center gap-3">
          <label htmlFor="coa-sync-status" className="text-sm text-ui-text">{ar ? 'الحالة' : 'Status'}</label>
          <select id="coa-sync-status" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
            className="rounded-lg border border-ui-border bg-ui-surface p-2 text-sm text-ui-text">
            <option value="ALL">{ar ? 'الكل' : 'All'}</option>
            {['PENDING','APPLIED','REJECTED','STALE','EXPIRED'].map(s => <option key={s} value={s}>{statusLabel(s,ar)}</option>)}
          </select>
        </div>
        {loading || loadError ? null : requests.length===0 ? <p className="p-4 text-sm text-ui-muted" data-testid="coa-no-requests">
          {ar ? 'لا توجد طلبات في هذه الحالة.' : 'No requests in this status.'}
        </p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-ui-border text-ui-muted">
                <th className="p-3 text-start">{ar ? 'الطلب' : 'Request'}</th>
                <th className="p-3 text-start">{ar ? 'مقدم الطلب' : 'Requester'}</th>
                <th className="p-3 text-start">{ar ? 'الحالة' : 'Status'}</th>
                <th className="p-3 text-start">{ar ? 'التفاصيل' : 'Details'}</th>
              </tr></thead>
              <tbody>{requests.map(r => <tr key={r.id} className="border-b border-ui-border">
                <td className="p-3 text-ui-text">{r.proposed?.code || '—'}
                  <span className="block text-xs text-ui-muted">{r.branch_name} · {statusLabel(r.operation,ar)}</span></td>
                <td className="p-3 text-ui-text">{r.requester_name || '—'}
                  <span className="block text-xs text-ui-muted">{new Date(r.created_at).toLocaleString(ar ? 'ar-EG' : 'en-US')}</span></td>
                <td className="p-3 text-ui-text">{statusLabel(r.status,ar)}
                  {r.status==='PENDING' && r.stale && <span className="block text-xs text-ui-danger">
                    {ar ? 'انتهت الصلاحية أو تغيرت البيانات' : 'Expired or source changed'}</span>}
                </td>
                <td className="p-3"><Button variant="outline" size="sm" onClick={() => {
                  setSelectedId(r.id);setCandidate(null);setReviewNote('');
                }}>{ar ? 'مراجعة' : 'Review'}</Button></td>
              </tr>)}</tbody>
            </table>
          </div>
        )}
        {selected && <div className="mt-5 space-y-3 rounded-xl border border-ui-border bg-ui-page-alt p-4" data-testid="coa-review-detail">
          <div className="flex items-center gap-2 text-ui-text">
            <CheckCircle2 className="h-4 w-4 text-ui-primary"/>
            <h3 className="font-semibold">{selected.proposed.code} — {selected.organization_name} / {selected.branch_name}</h3>
          </div>
          <p className="text-sm text-ui-muted">{ar ? 'سبب الطلب:' : 'Request reason:'} {selected.request_reason}</p>
          <AccountComparison ar={ar} proposed={selected.proposed} current={selected.source} master={selected.master}/>
          {selected.status==='PENDING' && <p className={`text-sm ${selected.stale ? 'text-ui-danger' : 'text-ui-muted'}`}>
            {selected.stale ? (ar ? 'بيانات الطلب غير صالحة للاعتماد ويجب تقديم طلب جديد.' : 'The source has changed or the request has expired. Do not approve.')
              : (ar ? 'سيعيد الخادم فحص الحساب والصلاحيات لحظة الاعتماد.' : 'The server will revalidate the account and permissions at approval.')}
          </p>}
          {selected.status!=='PENDING' && <p className="text-sm text-ui-muted">
            {ar ? 'القرار:' : 'Decision:'} {statusLabel(selected.status,ar)} · {selected.reviewer_name || '—'}
            {selected.review_note ? ` — ${selected.review_note}` : ''}
          </p>}
          {selected.status==='PENDING' && canReview && user?.id!==selected.requester_id && <>
            <label htmlFor="coa-review-note" className="block text-sm font-medium text-ui-text">
              {ar ? 'ملاحظة الاعتماد أو الرفض (ثلاثة أحرف على الأقل)' : 'Review note (at least 3 characters)'}
            </label>
            <textarea id="coa-review-note" className="w-full rounded-lg border border-ui-border bg-ui-surface p-2 text-ui-text"
              value={reviewNote} rows={2} maxLength={500} onChange={e=>setReviewNote(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              <Button variant="success" disabled={busy || loading || selected.stale || reviewNote.trim().length<3}
                onClick={() => void decide(selected,true)}>
                {ar ? 'اعتماد وتنفيذ المزامنة' : 'Approve and apply'}
              </Button>
              <Button variant="danger" disabled={busy || loading || reviewNote.trim().length<3}
                onClick={() => void decide(selected,false)}>
                {ar ? 'رفض الطلب' : 'Reject request'}
              </Button>
            </div>
          </>}
          {selected.status==='PENDING' && user?.id===selected.requester_id && <p className="text-sm text-ui-muted">
            {ar ? 'لا يمكنك اعتماد طلب قدمته بنفسك.' : 'You cannot approve your own request.'}
          </p>}
          <Button variant="ghost" onClick={() => setSelectedId(null)}>{ar ? 'إغلاق' : 'Close'}</Button>
        </div>}
      </DesignPanel>
    </div>
  );
}
