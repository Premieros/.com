import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/context/AuthContext';
import {useLanguage} from '@/context/LanguageContext';
import {useBranches} from '@/hooks/useBranches';
import {PageHeader,Card} from '@/components/PageHeader';
import {Button} from '@/components/Button';
type Reply={success:boolean;kind?:string;text?:string;tool?:string;args?:object;proposal?:string;operation_id?:string;result?:unknown;guidance?:unknown;error?:string};
const errorText=(v:string|undefined,ar:boolean)=> v==='QUOTA_EXHAUSTED'||v==='USER_QUOTA_EXHAUSTED'?(ar?'الحصة المجانية غير متاحة الآن. حاول لاحقًا.':'Free quota unavailable. Try later.'):
  v==='ASSISTANT_NOT_CONFIGURED'||v==='NO_FREE_PROVIDER'?(ar?'المساعد لم يُفعّل بعد. لا توجد خدمة مجانية موثوقة متاحة.':'Assistant not yet activated. No verified free provider available.'):
  v==='OUTCOME_UNCONFIRMED'?(ar?'النتيجة غير مؤكدة. افحص سجل العملية ولا تنفذها من جديد.':'Result not confirmed. Check the operation status; do not submit again.'):
  v==='BRANCH_NOT_ALLOWED'?(ar?'الفرع غير مصرح به.':'Branch not authorized.'):
  (ar?'تعذر تنفيذ الطلب أو تأكيد نتيجته. راجع المدخلات أو حاول لاحقًا.':'Request failed or could not be confirmed. Check input or try later.');
export function AssistantChatPage(){
  const {session,user}=useAuth(),{lang}=useLanguage(),ar=lang==='ar';
  const {branches}=useBranches();
  const [selected,setSelected]=useState('');
  const branch=branches.find(b=>b.id===selected&&b.is_active);
  return <div className="min-w-0 space-y-3" data-testid="assistant-chat-page">
    <PageHeader title={ar?'خدمة العملاء':'Customer service'} subtitle={ar?'اسأل المساعد أو اطلب عملية في حدود صلاحيات حسابك.':'Ask for help or request an operation within your account permissions.'}/>
    <Card className="min-w-0 p-3 space-y-2">
      <label className="block text-sm">{ar?'الفرع':'Branch'}
        <select data-testid="assistant-branch" className="block w-full min-w-0 rounded-md border border-ui-border bg-ui-page-alt p-2" value={branch?.id??''} onChange={e=>setSelected(e.target.value)}>
          <option value="">{ar?'اختر فرعًا':'Choose branch'}</option>
          {branches.filter(b=>b.is_active).map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </label>
    </Card>
    {branch&&session?.access_token&&user&&<ChatSession key={user.id+':'+branch.id} branch={branch.id} token={session.access_token} actor={user.id} ar={ar}/>}
  </div>;
}
function ChatSession({branch,token,actor,ar}:{branch:string;token:string;actor:string;ar:boolean}){
  const pendingKey='premier:assistant-pending:'+actor+':'+branch;
  const [message,setMessage]=useState(''),[consent,setConsent]=useState(false),[busy,setBusy]=useState(false),[response,setResponse]=useState<Reply|null>(null),[proposal,setProposal]=useState<Reply|null>(null);
  const [pending,setPending]=useState(()=>{try{return sessionStorage.getItem(pendingKey)||'';}catch{return '';}});const lock=useRef(false);
  const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  function remember(id:string){setPending(id);try{sessionStorage.setItem(pendingKey,id);}catch{/* ID also in memory */}}
  function clear(){setPending('');try{sessionStorage.removeItem(pendingKey);}catch{/* no persistence */}}
  async function send(action:'ask'|'confirm'|'status',args:object){
    if(lock.current)return;
    lock.current=true;setBusy(true);
    try{
      const result=await fetch('/api/assistant/chat',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action,branch_id:branch,...args}),cache:'no-store',redirect:'error'});
      const value=await result.json() as Reply;
      if(!alive.current)return;
      setResponse(value);
      if(value.kind==='proposal'&&value.success&&value.proposal&&value.operation_id){setProposal(value);}
      if(action==='ask'&&value.success)setMessage('');
      if(value.kind==='outcome'){
        setProposal(null);
        if(value.success||action==='confirm')clear();
        else if(value.operation_id)remember(value.operation_id);
      }
    }catch{if(alive.current)setResponse({success:false,error:action==='confirm'?'OUTCOME_UNCONFIRMED':'ASSISTANT_UNAVAILABLE'});}
    finally{lock.current=false;if(alive.current)setBusy(false);}
  }
  return <Card className="min-w-0 space-y-3 p-3 sm:p-4">
    <form className="space-y-2" onSubmit={e=>{e.preventDefault();if(!proposal&&!pending)void send('ask',{message,external_consent:consent});}}>
      <label className="block text-sm">{ar?'طلبك':'Your request'}
        <textarea rows={4} maxLength={1600} value={message} disabled={busy||!!proposal||!!pending} required className="mt-1 w-full rounded-md border border-ui-border bg-ui-page-alt p-3" onChange={e=>setMessage(e.target.value)}/>
      </label>
      <label className="flex items-start gap-2 text-sm text-ui-muted"><input type="checkbox" checked={consent} disabled={busy} onChange={e=>setConsent(e.target.checked)}/>{ar?'أوافق على إرسال نص طلبي فقط إلى مزوّد ذكاء اصطناعي معتمد. لا أكتب كلمات مرور أو معلومات شخصية سرية.':'I allow my typed request to be sent to a verified AI service. Do not enter passwords or confidential personal information.'}</label>
      <Button type="submit" busy={busy} disabled={busy||!consent||message.trim().length<2||!!proposal||!!pending}>{ar?'إرسال الطلب':'Send request'}</Button>
    </form>
    {response&&!response.success&&<p role="status" className="rounded-lg border border-ui-border p-3 text-sm">{errorText(response.error,ar)}</p>}
    {response?.kind==='advice'&&<div className="space-y-1 rounded-lg border border-ui-border p-3"><p className="text-xs text-ui-muted">{ar?'إرشاد المساعد؛ لم يتم تسجيل عملية.':'Assistant guidance; no operation recorded.'}</p><p className="whitespace-pre-wrap break-words">{response.text}</p></div>}
    {response?.kind==='guide'&&!!response.guidance&&<pre className="max-w-full whitespace-pre-wrap break-all rounded-lg bg-ui-page-alt p-3 text-xs">{JSON.stringify(response.guidance,null,2)}</pre>}
    {proposal&&<div className="space-y-2 rounded-lg border border-ui-border p-3">
      <p className="font-bold">{ar?'راجع العملية المقترحة قبل تنفيذها':'Review the exact proposed operation'}</p><p dir="ltr">{proposal.tool}</p>
      <pre className="max-w-full whitespace-pre-wrap break-all bg-ui-page-alt p-2 text-xs" dir="ltr">{JSON.stringify(proposal.args,null,2)}</pre>
      <div className="flex flex-wrap gap-2"><Button busy={busy} disabled={busy||!!pending} onClick={()=>{if(proposal.operation_id&&proposal.proposal){remember(proposal.operation_id);void send('confirm',{proposal:proposal.proposal});}}}>{ar?'نفّذ العملية':'Execute operation'}</Button><Button variant="secondary" disabled={busy||!!pending} onClick={()=>{setProposal(null);setResponse(null);}}>{ar?'إلغاء':'Cancel'}</Button></div>
    </div>}
    {response&&(response.kind==='outcome'||response.kind==='read')&&<div className="rounded-lg border border-ui-border p-3"><p className="font-semibold">{response.success?(ar?'نتيجة مؤكدة من النظام':'Confirmed system result'):(ar?'راجع النتيجة':'Review outcome')}</p><pre dir="ltr" className="mt-2 max-w-full whitespace-pre-wrap break-all bg-ui-page-alt p-2 text-xs">{JSON.stringify(response.result,null,2)}</pre></div>}
    {pending&&<div className="space-y-2 rounded-lg border border-ui-border p-3"><p className="text-sm">{ar?'عملية تحتاج مراجعة قبل تنفيذ طلب جديد.':'Check this operation before starting another request.'}</p><p dir="ltr" className="break-all text-xs">{pending}</p><Button variant="secondary" busy={busy} disabled={busy} onClick={()=>void send('status',{operation_id:pending})}>{ar?'فحص حالة العملية':'Check operation status'}</Button>{response?.kind==='outcome'&&response.result&&typeof response.result==='object'&&'error' in response.result&&response.result.error==='OPERATION_NOT_RECORDED'&&<Button variant="secondary" disabled={busy} onClick={()=>{if(window.confirm(ar?'تأكدت من سجل النظام أن العملية لم تنفذ؟ لا تعِد إرسالها إن لم تتأكد.':'Have you verified in the system records that this operation never executed?')){clear();setResponse(null);}}}>{ar?'أغلقت المراجعة يدويًا':'Close review manually'}</Button>}</div>}
  </Card>;
}
