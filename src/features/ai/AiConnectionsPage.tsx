import { useCallback, useEffect, useState } from 'react';
import { Copy, Plug, Loader2, RefreshCw } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { supabase } from '@/api';
import { PageHeader, Card } from '@/components/PageHeader';
import { Button } from '@/components/Button';
import { CompanyKnowledgePanel } from './CompanyKnowledgePanel';
import { AssistantProvidersPanel } from './AssistantProvidersPanel';

const URL = 'https://premieros.pages.dev/api/mcp';
type Connection = {client_id:string;enabled:boolean;created_at:string};
type Activity = {client_id:string;branch_id:string|null;tool:string;outcome:string;operation_id:string|null;created_at:string};
type Info = {success:boolean;connections?:Connection[];activity?:Activity[]};
export function AiConnectionsPage() {
  const {user}=useAuth();
  const {lang}=useLanguage();
  const ar=lang==='ar';
  const [info,setInfo]=useState<Info|null>(null);
  const [names,setNames]=useState<Record<string,string>>({});
  const [notice,setNotice]=useState('');
  const [loading,setLoading]=useState(false);
  const [busy,setBusy]=useState<string|null>(null);
  const load=useCallback(async()=>{
    setLoading(true);
    try{
      const {data,error}=await supabase.rpc('premier_mcp_connections',{p_action:'list'});
      if(error||!data?.success)throw Error();
      setInfo(data as Info);
      const grants=await supabase.auth.oauth.listGrants();
      if(!grants.error&&grants.data)setNames(Object.fromEntries(grants.data.map(g=>[g.client.id,g.client.name])));
      else setNotice(ar?'خدمة تسجيل الربط غير متاحة حاليًا.':'Connection sign-in is currently unavailable.');
    }catch{setInfo(null);setNotice(ar?'تعذّر تحميل بيانات الربط. حاول مجددًا.':'Could not load connections. Try again.');}
    finally{setLoading(false);}
  },[ar]);
  useEffect(()=>{void load();},[load]);
  async function disconnect(id:string){
    setBusy(id);setNotice('');
    try{
      // Disable Premier first; the DB immediately rejects subsequent MCP calls.
      const {data,error}=await supabase.rpc('premier_mcp_connections',{p_action:'disable',p_client_id:id});
      if(error||!data?.success)throw Error();
      const revoke=await supabase.auth.oauth.revokeGrant({clientId:id});
      setNotice(revoke.error?(ar?'تم إيقاف الوصول إلى MCP. تعذر إلغاء تفويض تسجيل الدخول؛ أعد محاولة الإلغاء.':'MCP access disabled; OAuth revocation could not be confirmed. Retry revocation.'):(ar?'تم إلغاء الاتصال.':'Connection revoked.'));
      await load();
    }catch{setNotice(ar?'لم يتأكد إلغاء الاتصال. أعد التحقق.':'Revocation not confirmed. Check again.');}
    finally{setBusy(null);}
  }
  return <div className="min-w-0 space-y-3" data-testid="ai-connections-page">
    <PageHeader title={ar?'ربط الذكاء الاصطناعي':'Connect AI'}
      subtitle={ar?'استخدم ChatGPT أو Claude مع حساب Premier الحالي.':'Use ChatGPT or Claude with your current Premier account.'}
      actions={<Button onClick={()=>void load()} variant="secondary" disabled={loading}><RefreshCw className="h-4 w-4"/>{ar?'تحديث':'Refresh'}</Button>}/>
    <Card className="min-w-0 p-4">
      <div className="space-y-4">
        <div className="flex items-center gap-2 font-bold"><Plug className="h-5 w-5 text-ui-primary"/>{ar?'رابط Premier MCP':'Premier MCP link'}</div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input aria-label="MCP URL" dir="ltr" readOnly value={URL} className="min-w-0 flex-1 rounded-lg border border-ui-border bg-ui-page-alt p-3 text-sm"/>
          <Button onClick={async()=>{try{await navigator.clipboard.writeText(URL);setNotice(ar?'تم نسخ الرابط.':'Link copied.');}catch{setNotice(ar?'انسخ الرابط من الحقل.':'Copy the link from the field.');}}}><Copy className="h-4 w-4"/>{ar?'نسخ الرابط':'Copy link'}</Button>
        </div>
        <ol className="list-inside list-decimal space-y-2 text-sm text-ui-text">
          <li>{ar?'افتح إعدادات الربط في ChatGPT أو Claude الذي يدعم MCP عن بُعد.':'Open the connection settings in a ChatGPT or Claude client supporting remote MCP.'}</li>
          <li>{ar?'أضف الرابط أعلاه، ثم سجّل الدخول بحساب بريمير واعتمد الاتصال.':'Add the link above, sign in to Premier and authorize the connection.'}</li>
          <li>{ar?'ابدأ باستخدام الأدوات المسموح بها لحسابك وفرعك.':'Use only the tools and branches authorized for your account.'}</li>
        </ol>
        <div className="rounded-xl border border-ui-border p-3 text-sm text-ui-text" data-testid="ai-grounded-guidance">
          <p className="font-bold">{ar?'مساعد بريمير المعتمد على المصادر':'Source-grounded Premier assistant'}</p>
          <p className="mt-1">{ar?'اطلب منه شرح طريقة العمل من دليل بريمير، ثم تحديد الفرع المصرح به وقراءة البيانات الفعلية قبل التنفيذ. يعرض المصادر ولا يفترض الأرقام، ويتحقق من نتيجة العملية قبل تكرارها.':'Ask for workflow guidance from Premier, then select an authorized branch and read actual records before executing. The assistant cites sources, does not assume numbers, and checks an operation outcome before retrying.'}</p>
          <p className="mt-1 text-ui-muted">{ar?'الدليل مراجع عام للنظام وليس بحثًا في مستندات شركتك الخاصة أو محادثة مدمجة داخل بريمير.':'The guide is reviewed system knowledge, not private company document search or an embedded Premier chat.'}</p>
        </div>
        <div className="rounded-xl bg-ui-page-alt p-3 text-sm text-ui-text">
          {user?.role==='super_admin'?(ar?'ربط متقدم: حساب مدير النظام يستطيع فحص الفروع المصرح بها. اعتمد التطبيقات التي تثق بها فقط.':'Advanced access: this platform administrator account can diagnose authorized branches. Trust clients carefully.'):(ar?'يرث الربط صلاحيات حسابك الحقيقية؛ لا يمنح صلاحيات إضافية.':'The link inherits your actual account permissions; it grants no extra role privileges.')}
        </div>
      </div>
    </Card>
    {user?.role==='super_admin'&&<><CompanyKnowledgePanel key={user?.id} ar={ar}/><AssistantProvidersPanel key={'providers:'+user?.id} ar={ar}/></>}
    {notice&&<p role="status" className="rounded-lg border border-ui-border p-3 text-sm">{notice}</p>}
    <Card className="min-w-0 p-4">
      <h2 className="mb-3 font-bold">{ar?'الاتصالات':'Connections'}</h2>
      {loading&&!info?<Loader2 className="h-5 w-5 animate-spin"/>:info?.connections?.length?info.connections.map(c=>
        <div key={c.client_id} className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ui-border p-3">
          <div className="min-w-0"><p className="break-all font-medium">{names[c.client_id]||c.client_id}</p><p className="text-xs text-ui-muted">{c.enabled?(ar?'مُمكّن':'Enabled'):(ar?'موقوف':'Disabled')}</p></div>
          <Button variant="secondary" disabled={!!busy} onClick={()=>void disconnect(c.client_id)}>{busy===c.client_id?(ar?'جاري الإلغاء':'Revoking'):(ar?'إلغاء الربط':'Disconnect')}</Button>
        </div>):<p className="text-sm text-ui-muted">{info?(ar?'لا توجد اتصالات مسجلة.':'No connections yet.'):(ar?'لم يتم تحميل الاتصالات.':'Connections not loaded.')}</p>}
    </Card>
    <Card className="min-w-0 p-4">
      <h2 className="mb-3 font-bold">{ar?'آخر 50 عملية عبر MCP':'Latest 50 MCP operations'}</h2>
      {info?.activity?.length?info.activity.map((a,i)=><div key={i} className="border-b border-ui-border py-3 text-sm">
        <div className="flex flex-wrap justify-between gap-1"><span className="font-semibold" dir="ltr">{a.tool}</span><span>{a.outcome==='success'?(ar?'نجح':'Success'):a.outcome==='authorized'?(ar?'استعلام مصرح':'Authorized read'):(ar?'مرفوض':'Rejected')}</span></div>
        <span className="break-all text-xs text-ui-muted" dir="ltr">{new Date(a.created_at).toLocaleString(ar?'ar-EG':'en-GB')} {a.operation_id??''}</span>
      </div>):<p className="text-sm text-ui-muted">{ar?'لا توجد عمليات مسجلة.':'No recorded operations.'}</p>}
    </Card>
  </div>;
}
