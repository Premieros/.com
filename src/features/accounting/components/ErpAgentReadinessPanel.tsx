import { useCallback,useEffect,useRef,useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { Activity,RefreshCw,ShieldAlert } from 'lucide-react';
import { accounting,type ErpAgentReadinessContext } from '@/api/domains/accounting';
import { useBranchScope } from '@/lib/branchScope';
import { useCan } from '@/lib/permissions';
import { useLanguage } from '@/context/LanguageContext';
import { DesignPanel } from '@/components/design/DesignPanel';
import { Button } from '@/components/Button';

const COUNT_KEYS = [
  'journal_lines_with_identity_evidence','unmapped_journal_lines_at_posting',
  'procurement_receipt_discrepancies','pending_or_failed_domain_events',
  'domain_events_created_since_activation',
] as const;

function validContext(result: ErpAgentReadinessContext, branchId: string): boolean {
  if(result.success!==true || result.branch_id!==branchId ||
    typeof result.organization_id!=='string' || !result.organization_id ||
    result.read_only!==true || result.agent_execution_enabled!==false) return false;
  if(!COUNT_KEYS.every(key=>{
    const count=result[key];
    return typeof count==='number' && Number.isSafeInteger(count) && count>=0;
  })) return false;
  const missing=result.unmapped_journal_lines_at_posting!;
  const receipts=result.procurement_receipt_discrepancies!;
  const pending=result.pending_or_failed_domain_events!;
  if(missing>result.journal_lines_with_identity_evidence! ||
    pending>result.domain_events_created_since_activation!) return false;
  const expected=missing>0?'ACCOUNT_MAPPING_REVIEW':receipts>0?'PURCHASE_RECEIPT_REVIEW':
    pending>0?'EVENT_PROCESSING_REVIEW':'NO_BLOCKING_ISSUES';
  return result.next_review===expected;
}

export function ErpAgentReadinessPanel() {
  const can=useCan();
  const {user,session,loading}=useAuth();
  const {lang}=useLanguage();
  const {actionBranchId}=useBranchScope();
  // A changed user or branch must destroy the prior result immediately,
  // including while the next request is still in flight.
  if(loading || !user?.id || session?.user.id!==user.id ||
    !can('accounts.view') || !can('reports.view')) return null;
  return <ScopedReadinessPanel key={JSON.stringify([user.id,actionBranchId])}
    branchId={actionBranchId || null} ar={lang==='ar'}/>;
}

function ScopedReadinessPanel({branchId,ar}:{branchId:string|null;ar:boolean}) {
  const [result,setResult]=useState<ErpAgentReadinessContext|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const generation=useRef(0);

  const load=useCallback(async()=>{
    if(!branchId)return;
    const request=++generation.current;
    setResult(null);setBusy(true);setError('');
    try {
      const response=await accounting.getErpAgentReadinessContext({p_branch_id:branchId});
      if(request!==generation.current)return;
      if(response.error || !response.data || !validContext(response.data,branchId)){
        setError(ar?'تعذر التحقق من بيانات الجاهزية لهذا الفرع.':'Could not verify readiness for this branch.');
      }else setResult(response.data);
    }catch{
      if(request===generation.current)setError(ar?'تعذر تحميل التشخيص.':'Could not load diagnostics.');
    }finally{
      if(request===generation.current)setBusy(false);
    }
  },[ar,branchId]);
  useEffect(()=>{
    void load();
    return ()=>{generation.current++;};
  },[load]);
  const metrics=[
    {key:'journal_lines_with_identity_evidence',ar:'سطور القيود الموثّقة',en:'Journal lines with identity evidence'},
    {key:'unmapped_journal_lines_at_posting',ar:'قيود بلا رابط مؤسسي وقت الترحيل',en:'Unmapped lines at posting'},
    {key:'procurement_receipt_discrepancies',ar:'فروق مستندات استلام المشتريات',en:'Purchase receipt discrepancies'},
    {key:'pending_or_failed_domain_events',ar:'أحداث تحتاج معالجة',en:'Events awaiting processing'},
  ] as const;

  return <DesignPanel
    title={ar?'جاهزية مراقبة ERP والوكلاء':'ERP & Agent Readiness'}
    description={ar
      ?'تشخيص موثّق للقيود والمشتريات والأحداث. القراءة فقط؛ تنفيذ أوامر الوكلاء غير مفعّل.'
      :'Verified accounting, procurement and event diagnostics. Read-only: autonomous agent actions are disabled.'}
    icon={<Activity className="h-5 w-5 text-ui-primary"/>}
    actions={<Button variant="outline" size="sm" disabled={busy||!branchId} onClick={()=>void load()}>
      <RefreshCw className="h-4 w-4"/>{ar?'تحديث':'Refresh'}
    </Button>}
  >
    {error&&<p role="alert" className="mb-3 text-sm text-ui-danger">{error}</p>}
    {!branchId&&<p className="text-sm text-ui-muted">{ar?'اختر فرعًا لعرض التشخيص':'Select a branch to view readiness'}</p>}
    {busy&&<p role="status" className="text-sm text-ui-muted">{ar?'تحميل التشخيص...':'Loading diagnostics...'}</p>}
    {result&&<div className="space-y-3" data-testid="erp-readiness-metrics">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {metrics.map(item=><div key={item.key} className="rounded-lg border border-ui-border bg-ui-page-alt p-4">
          <p className="text-xs text-ui-muted">{ar?item.ar:item.en}</p>
          <p className="mt-2 text-2xl font-bold text-ui-text">{result[item.key]!.toLocaleString(ar?'ar-EG':'en-US')}</p>
        </div>)}
      </div>
      <div className="flex items-start gap-2 text-xs text-ui-muted">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0"/>
        <span>{ar?'الأولوية المقترحة للمراجعة':'Suggested review priority'}: {result.next_review==='NO_BLOCKING_ISSUES'?(ar?'لا توجد تنبيهات ضمن المؤشرات المفحوصة':'No alerts in the measured checks'):result.next_review}.
          {' '}{ar?'هذا تشخيص محدود للمؤشرات وليس اعتمادًا لجاهزية الإنتاج أو تنفيذًا لوكيل.':'These limited diagnostics do not certify production readiness or authorize agent execution.'}</span>
      </div>
    </div>}
  </DesignPanel>;
}
