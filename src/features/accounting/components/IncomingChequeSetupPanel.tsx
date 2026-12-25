import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/Button';
import {parseChequeSetupPage,validChequeSetupAck,type ChequeSetupPage,type ChequeSetupLoaders} from '../services/incomingChequeSetup';

export function IncomingChequeSetupPanel(props:{branch:string;ar:boolean;loaders:ChequeSetupLoaders;onReady:(ready:boolean)=>void}){
  return <ScopedSetup key={props.branch} {...props}/>;
}
function ScopedSetup({branch,ar,loaders,onReady}:{branch:string;ar:boolean;loaders:ChequeSetupLoaders;onReady:(ready:boolean)=>void}){
  const [page,setPage]=useState<ChequeSetupPage|null>(null),[cursor,setCursor]=useState<string|null>(null),[selection,setSelection]=useState('');
  const [state,setState]=useState<'loading'|'ready'|'saving'|'unconfirmed'>('loading'),[revision,setRevision]=useState(0);
  const [verified,setVerified]=useState(false);
  const gen=useRef(0),busy=useRef(false);
  const t=(a:string,b:string)=>ar?a:b;
  useEffect(()=>{
    const g=++gen.current;setPage(null);setSelection('');setVerified(false);setState('loading');onReady(false);
    void (async()=>{try{
      const result=parseChequeSetupPage(await loaders.load(branch,cursor),branch,cursor);
      if(g!==gen.current)return;
      if(!result)throw Error('SETUP_INVALID');
      setPage(result);setState('ready');onReady(result.ready);
    }catch{if(g===gen.current){setState('unconfirmed');onReady(false)}}})();
    return()=>{gen.current++};
  },[branch,cursor,loaders,onReady,revision]);
  const choice=page?.rows.find(r=>r.id===selection);
  const save=async()=>{
    if(busy.current||state!=='ready'||!choice||page?.locked||!page?.party_account_id)return;
    busy.current=true;const g=++gen.current;setState('saving');setVerified(false);onReady(false);
    try{
      const ack=await loaders.configure(branch,choice.id);
      if(g!==gen.current)return;
      if(!validChequeSetupAck(ack,branch,choice.id,page.party_account_id))throw Error('SETUP_UNCONFIRMED');
      const actual=parseChequeSetupPage(await loaders.load(branch,cursor),branch,null);
      if(g!==gen.current)return;
      if(!actual?.ready||actual.holding_account_id!==choice.id||actual.party_account_id!==page.party_account_id)throw Error('SETUP_UNCONFIRMED');
      setPage(actual);setSelection('');setState('ready');setVerified(true);onReady(true);
    }catch{if(g===gen.current){setPage(null);setSelection('');setState('unconfirmed');onReady(false)}}finally{busy.current=false;}
  };
  return <section className="space-y-3 rounded-lg border border-ui-border p-3" aria-label={t('إعداد حساب الشيكات','Cheque account setup')}>
    <h3 className="font-medium">{t('إعداد حساب الشيكات','Cheque account setup')}</h3>
    <p className="text-sm">{t('اختر حساب أصل مخصص وغير مستخدم للشيكات الواردة. حساب العملاء يُحدد تلقائيًا.','Choose an unused dedicated asset account for incoming cheques. Receivables are mapped automatically.')}</p>
    {state==='loading'&&<p role="status">{t('جاري التحقق من الإعداد','Checking configuration')}</p>}
    {state==='unconfirmed'&&<p role="alert">{t('لم يتم تأكيد الإعداد. اقرأ الحالة قبل أي محاولة جديدة.','Configuration not confirmed. Read the current status before trying again.')} <Button size="sm" variant="outline" onClick={()=>setRevision(x=>x+1)}>{t('التحقق مجددًا','Check configuration')}</Button></p>}
    {page?.ready&&state==='ready'&&<p role="status">{verified?t('تم التحقق من حفظ حساب الشيكات','Cheque account verified and saved'):t('حساب الشيكات مضبوط','Cheque account configured')}</p>}
    {page?.locked&&<p>{t('لا يمكن تغيير الحساب بعد تسجيل شيك.','The account cannot be changed after recording a cheque.')}</p>}
    {page?.locked&&!page.ready&&<p role="alert">{t('الحساب الحالي يحتاج مراجعة المحاسب.','The configured account requires accounting review.')}</p>}
    {page&&!page.locked&&<>
      <label className="block">{t('حساب الشيكات المخصص','Dedicated cheque account')}
        <select className="w-full rounded border border-ui-border p-2" disabled={state!=='ready'} value={selection} onChange={e=>setSelection(e.target.value)}>
          <option value="">{t('اختر الحساب','Select account')}</option>
          {page.rows.map(row=><option key={row.id} value={row.id}>{row.code} · {row.name}</option>)}
        </select>
      </label>
      {!page.rows.length&&!page.ready&&<p>{t('لا توجد حسابات مناسبة. أضف حساب أصل مخصص من دليل الحسابات.','No eligible accounts. Create a dedicated asset in the chart of accounts.')}</p>}
      {cursor&&<Button size="sm" variant="outline" disabled={state!=='ready'} onClick={()=>setCursor(null)}>{t('أول صفحة','First page')}</Button>}
      {page.next_id&&<Button size="sm" variant="outline" disabled={state!=='ready'} onClick={()=>setCursor(page.next_id)}>{t('التالي','Next')}</Button>}
      <Button busy={state==='saving'} disabled={state!=='ready'||!choice||!page.party_account_id} onClick={()=>void save()}>{t('حفظ حساب الشيكات','Save cheque account')}</Button>
    </>}
  </section>
}
