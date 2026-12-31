import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/context/AuthContext';
import {Card} from '@/components/PageHeader';
import {Button} from '@/components/Button';
import {nvidiaPrototypeModels} from '@/lib/assistantPrototypeModels';
type Row={id:string;provider:string;account_id:string;label:string;model:string;priority:number;version:number};
type Form=Row&{key:string};
type ModelForm=Pick<Row,'id'|'version'|'model'>;
const freeModel=(value:string)=>value.length<=160&&(value==='openrouter/free'||/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+:free$/.test(value));
const field='w-full min-w-0 rounded-md border border-ui-border bg-ui-page-alt p-2 text-sm';
const diagnostics:Record<string,[string,string]>={
  VAULT_KEY_UNAVAILABLE:['تعذر فك المفتاح المشفر؛ استبدل المفتاح أو راجع إعدادات الخادم.','Encrypted key could not be opened. Replace the key or check server configuration.'],
  KEY_REQUEST_REJECTED:['رفض OpenRouter التحقق من المفتاح؛ تأكد أنه المفتاح الصحيح والفعّال.','OpenRouter rejected the key check. Check that the key is correct and active.'],
  KEY_BUDGET_UNVERIFIED:['لم يثبت أن حد إنفاق المفتاح والمتبقي منه صفر؛ لم يُطلب أي نموذج.','Zero key spending limit and remaining balance could not be verified. No model was requested.'],
  KEY_FREE_TIER_UNVERIFIED:['لم يؤكد OpenRouter أن الحساب من الفئة المجانية. لم يُطلب أي نموذج.','OpenRouter did not confirm free account tier. No model was requested.'],
  KEY_BYOK_UNVERIFIED:['لم يؤكد OpenRouter أن استخدام BYOK يساوي صفرًا. لم يُطلب أي نموذج.','OpenRouter did not confirm zero BYOK usage. No model was requested.'],
  FREE_QUOTA_UNVERIFIED:['لم يُرجع OpenRouter معلومات مؤكدة عن الحصة اليومية المجانية؛ لم يُطلب نموذج.','OpenRouter did not return verifiable free daily quota. No model was requested.'],
  FREE_QUOTA_EXHAUSTED:['الحصة أو حد الإنفاق المجاني غير متاح. لا توجد محاولة مدفوعة.','Free quota or zero-cost budget is unavailable. No paid fallback was attempted.'],
  MODEL_REQUEST_REJECTED:['النموذج المجاني رفض الطلب مع شروط الخصوصية ومنع الفوترة.','The free model rejected the request under the privacy and zero-cost restrictions.'],
  MODEL_RESPONSE_INVALID:['رد النموذج لم يصلح للتحقق؛ المزوّد غير مفعّل.','Model response could not be verified; provider remains inactive.'],
  PROVIDER_TRANSPORT_FAILED:['تعذر الاتصال بمزوّد الذكاء الاصطناعي؛ لم يتأكد التفعيل.','Provider connection failed; activation was not confirmed.'],
  NONZERO_COST_REJECTED:['رُفض الرد بسبب تكلفة غير صفرية؛ أُوقف المسار.','The response reported nonzero cost; the route was stopped.'],
};
const blank=():Form=>({id:crypto.randomUUID(),provider:'openrouter',account_id:'',label:'',model:'openrouter/free',priority:100,version:0,key:''});
export function AssistantProvidersPanel({ar}:{ar:boolean}){
  const {session}=useAuth();
  const token=session?.access_token;
  const [rows,setRows]=useState<Row[]|null>(null),[form,setForm]=useState<Form|null>(null),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[rev,setRev]=useState(0);
  const [modelForm,setModelForm]=useState<ModelForm|null>(null);
  const lock=useRef(false);
  const [active,setActive]=useState<Record<string,number>>({});
  async function rpc(action:string,args:object={}){
    if(!token)throw Error();
    const res=await fetch('/api/assistant/providers',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action,args}),cache:'no-store',redirect:'error'});
    const data=await res.json();
    if(!res.ok||data.success!==true)throw Error();
    return data;
  }
  useEffect(()=>{
    let alive=true;
    if(!token)return;
    void fetch('/api/assistant/providers',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action:'list',args:{}}),cache:'no-store',redirect:'error'})
      .then(async r=>{const d=await r.json();if(!r.ok||d.success!==true||!Array.isArray(d.rows))throw Error();if(alive)setRows(d.rows);})
      .catch(()=>{if(alive){setRows(null);setNotice(ar?'خزنة المفاتيح لم تُفعّل أو لا يمكن الوصول إليها.':'Provider vault is unavailable or not configured.');}});
    void fetch('/api/assistant/provider-check',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action:'states'}),cache:'no-store',redirect:'error'})
      .then(async r=>{const d=await r.json();if(!r.ok||d.success!==true||!Array.isArray(d.states))throw Error();if(alive)setActive(Object.fromEntries(d.states.filter((s:{active:boolean})=>s.active).map((s:{id:string;version:number})=>[s.id,s.version])));})
      .catch(()=>{if(alive)setActive({});});
    return()=>{alive=false;};
  },[token,ar,rev]);
  async function execute(action:string,args:object){
    if(lock.current)return;
    lock.current=true;setBusy(true);setNotice('');
    try{await rpc(action,args);setForm(null);setRev(v=>v+1);setNotice(ar?'تم تأكيد الحفظ؛ المزوّد بانتظار التحقق قبل تشغيله.':'Change confirmed. Provider requires verification before use.');}
    catch{setNotice(ar?'لم يتأكد التغيير. حدّث القائمة قبل المحاولة مجددًا.':'Change not confirmed. Refresh before retrying.');}
    finally{lock.current=false;setBusy(false);setForm(f=>f?{...f,key:''}:null);}
  }
  async function changeModel(){
    if(lock.current||!token||!modelForm||!freeModel(modelForm.model))return;
    const target=modelForm;
    lock.current=true;setBusy(true);setNotice('');
    try{
      const result=await rpc('set_model',target);
      if(result.id!==target.id||result.version!==target.version+1||result.active!==false)throw Error();
      setNotice(ar?'تم تغيير النموذج دون استبدال المفتاح؛ يلزم التحقق قبل التشغيل.':'Model changed without replacing the key; verification is required before use.');
    }catch{setNotice(ar?'لم يتأكد تغيير النموذج. حدّث القائمة قبل المحاولة مجددًا.':'Model change not confirmed. Refresh before trying again.');}
    finally{
      // Unknown outcomes must not leave a stale active indication or actionable row.
      setRows(null);setActive({});setModelForm(null);setRev(v=>v+1);lock.current=false;setBusy(false);
    }
  }
  async function verify(r:Row,action:'verify'|'deactivate'){
    if(lock.current||!token)return;
    lock.current=true;setBusy(true);setNotice('');
    try{
      const res=await fetch('/api/assistant/provider-check',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action,id:r.id,version:r.version}),cache:'no-store',redirect:'error'});
      const d=await res.json();
      if(!res.ok||d.success!==true){const message=typeof d.detail==='string'&&Object.prototype.hasOwnProperty.call(diagnostics,d.detail)?diagnostics[d.detail]:null;setNotice(message?message[ar?0:1]:d.error==='QUOTA_EXHAUSTED'?(ar?'الحصة المجانية غير متاحة، حاول لاحقًا.':'Free quota unavailable. Try later.'):(ar?'لم يتأكد تفعيل المزوّد، راجع حالة المفتاح المجاني.':'Activation not confirmed. Check free provider availability.'));return;}
      setNotice(d.active?(ar?'نجحت التجربة المجانية؛ المزوّد نشط.':'Free connection verified; provider active.'):(ar?'تم إيقاف المزوّد.':'Provider deactivated.'));
    }catch{setNotice(ar?'لم تتأكد النتيجة؛ حدّث القائمة.':'Result not confirmed; refresh the list.');}
    finally{lock.current=false;setBusy(false);setRev(v=>v+1);}
  }
  return <Card className="min-w-0 space-y-3 p-4">
    <h2 className="font-bold">{ar?'مزودو المساعد والمفاتيح':'Assistant providers and keys'}</h2>
    <p className="text-sm text-ui-muted">{ar?'حفظ مشفّر فقط. يلزم مفتاح OpenRouter من الحساب المجاني بحد ائتماني 0 دولار. باقي المزوّدين لا يعملون قبل إثبات منع الفوترة. المفاتيح لا تظهر بعد الحفظ.':'Encrypted storage only. OpenRouter requires a free-tier API key with a $0 credit limit. Other providers stay inactive until billing protection is verified. Keys are never displayed after saving.'}</p>
    <div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={busy} onClick={()=>{setForm(null);setModelForm(null);setNotice('');setRev(v=>v+1);}}>{ar?'تحديث':'Refresh providers'}</Button><Button disabled={busy||!rows||!!form||!!modelForm||rows.length>=48} onClick={()=>setForm(blank())}>{ar?'مفتاح جديد':'New key'}</Button></div>
    {notice&&<p role="status" className="text-sm">{notice}</p>}
    {rows?.map(r=><div key={r.id} className="flex flex-wrap justify-between gap-2 rounded-md border border-ui-border p-3">
      <div className="min-w-0 break-words"><p className="font-medium">{r.label}</p><p className="text-xs text-ui-muted" dir="ltr">{r.provider} · {r.model} · ••••••</p><p className="text-xs text-ui-muted">{r.provider==='nvidia'?(ar?'محفوظ مشفرًا للاختبار فقط؛ غير مفعّل':'Encrypted prototype storage only; inactive'):active[r.id]===r.version&&r.provider==='openrouter'?(ar?'نشط - مجاني':'Active - free'):r.provider==='openrouter'?(ar?'بانتظار التحقق':'Awaiting verification'):(ar?'محفوظ فقط؛ يتطلب إثبات منع الفوترة':'Stored only; billing proof required')}</p></div>
      <div className="flex flex-wrap gap-2">{r.provider==='openrouter'&&<Button variant="secondary" disabled={busy||!!form||!!modelForm} onClick={()=>void verify(r,active[r.id]===r.version?'deactivate':'verify')}>{active[r.id]===r.version?(ar?'إيقاف':'Deactivate'):(ar?'اختبار وتفعيل مجاني':'Verify free connection')}</Button>}{r.provider==='openrouter'&&<Button variant="secondary" disabled={busy||!!form||!!modelForm} onClick={()=>{setNotice('');setModelForm({id:r.id,version:r.version,model:r.model});}}>{ar?'تغيير النموذج':'Change model'}</Button>}<Button variant="secondary" disabled={busy||!!form||!!modelForm} onClick={()=>setForm({...r,key:''})}>{ar?'استبدال المفتاح':'Replace key'}</Button><Button variant="secondary" disabled={busy||!!form||!!modelForm} onClick={()=>{if(window.confirm(ar?'حذف المفتاح من بريمير؟':'Remove this key from Premier?'))void execute('remove',{id:r.id,version:r.version});}}>{ar?'حذف':'Remove'}</Button></div>
    </div>)}
    {modelForm&&<form className="space-y-2 rounded-lg border border-ui-border p-3" onSubmit={e=>{e.preventDefault();void changeModel();}}>
      <p className="text-sm text-ui-muted">{ar?'سيظل المفتاح محفوظًا مشفرًا. تغيير النموذج يوقف التفعيل السابق ويتطلب اختبارًا جديدًا.':'The encrypted key stays stored. Changing the model disables prior activation and requires a new verification.'}</p>
      <label className="block text-sm">{ar?'النموذج المجاني':'Free model'}<input className={field} required maxLength={160} dir="ltr" disabled={busy} value={modelForm.model} onChange={e=>setModelForm({...modelForm,model:e.target.value})}/></label>
      <div className="flex flex-wrap gap-2"><Button type="submit" busy={busy} disabled={busy||!freeModel(modelForm.model)}>{ar?'حفظ النموذج':'Save model'}</Button><Button variant="secondary" disabled={busy} onClick={()=>setModelForm(null)}>{ar?'إلغاء':'Cancel'}</Button></div>
    </form>}
    {form&&<form className="space-y-2 rounded-lg border border-ui-border p-3" onSubmit={e=>{e.preventDefault();const {id,version,provider,account_id,label,model,priority,key}=form;void execute('save',{id,version,provider,account_id,label,model,priority,key});}}>
      <label className="block text-sm">{ar?'المزوّد':'Provider'}<select className={field} value={form.provider} disabled={busy||form.version>0} onChange={e=>setForm({...form,provider:e.target.value,model:e.target.value==='openrouter'?'openrouter/free':e.target.value==='nvidia'?nvidiaPrototypeModels[0]:''})}><option value="openrouter">OpenRouter</option><option value="gemini">Google Gemini</option><option value="groq">Groq</option><option value="nvidia">NVIDIA ({ar?'اختبار فقط':'prototype only'})</option></select></label>
      <label className="block text-sm">{ar?'اسم الحساب':'Account label'}<input className={field} required maxLength={100} disabled={busy||form.version>0} value={form.account_id} onChange={e=>setForm({...form,account_id:e.target.value})}/></label>
      <label className="block text-sm">{ar?'اسم المفتاح':'Key label'}<input className={field} required maxLength={100} disabled={busy} value={form.label} onChange={e=>setForm({...form,label:e.target.value})}/></label>
      <label className="block text-sm">{ar?'النموذج':'Model'}{form.provider==='nvidia'?<select className={field} required dir="ltr" disabled={busy} value={form.model} onChange={e=>setForm({...form,model:e.target.value})}>{nvidiaPrototypeModels.map(model=><option key={model} value={model}>{model}</option>)}</select>:<input className={field} required maxLength={160} dir="ltr" disabled={busy} value={form.model} onChange={e=>setForm({...form,model:e.target.value})}/>}</label>{form.provider==='nvidia'&&<p className="text-sm text-ui-muted">{ar?'حفظ مشفّر فقط دون تشغيل أو إرسال بيانات. يمنع التفعيل حتى التحقق من الفوترة والخصوصية.':'Encrypted storage only; no activation or data transfer. Billing and privacy proof is required.'}</p>}
      <label className="block text-sm">{ar?'الأولوية':'Priority'}<input type="number" className={field} min={1} max={1000} required disabled={busy} value={form.priority} onChange={e=>setForm({...form,priority:Number(e.target.value)})}/></label>
      <label className="block text-sm">API key<input type="password" className={field} autoComplete="off" spellCheck={false} dir="ltr" required minLength={8} maxLength={512} disabled={busy} value={form.key} onChange={e=>setForm({...form,key:e.target.value})}/></label>
      <div className="flex flex-wrap gap-2"><Button type="submit" busy={busy} disabled={busy||!form.key||!form.model||!form.account_id||!form.label}>{ar?'حفظ مشفّر':'Save encrypted key'}</Button><Button variant="secondary" disabled={busy} onClick={()=>setForm(null)}>{ar?'إلغاء':'Cancel'}</Button></div>
    </form>}
  </Card>;
}
