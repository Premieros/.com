import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/Button';
import {parseChequeCustomerPage,type ChequeCustomerLoader,type ChequeCustomerPage} from '../services/incomingChequeCustomerChoices';
import {parseCollectibleInvoicePage,type CollectibleInvoiceLoader,type CollectibleInvoicePage,type CollectibleInvoiceCursor} from '../services/collectibleInvoiceChoices';
import {receiptPayload} from '../services/incomingChequeLifecycle';
import type {LifecycleSubmit} from './IncomingChequeRecoveryPanel';

export type ChequeReceiptLoaders = {customers:ChequeCustomerLoader;invoices:CollectibleInvoiceLoader};
export function IncomingChequeReceiptPanel({branch,ar,load,submit,busy}:{branch:string;ar:boolean;load:ChequeReceiptLoaders;submit:LifecycleSubmit;busy:boolean}){
  return <ScopedReceipt key={branch} branch={branch} ar={ar} load={load} submit={submit} busy={busy}/>;
}
function ScopedReceipt({branch,ar,load,submit,busy}:{branch:string;ar:boolean;load:ChequeReceiptLoaders;submit:LifecycleSubmit;busy:boolean}){
  const [cp,setCp]=useState<ChequeCustomerPage|null>(null),[cc,setCc]=useState<string|null>(null);
  const [ip,setIp]=useState<CollectibleInvoicePage|null>(null),[ic,setIc]=useState<CollectibleInvoiceCursor|null>(null);
  const [customer,setCustomer]=useState(''),[invoice,setInvoice]=useState('');
  const [cState,setCState]=useState<'loading'|'failed'|'ready'>('loading'),[iState,setIState]=useState<'loading'|'failed'|'ready'>('ready');
  const [cRetry,setCRetry]=useState(0),[iRetry,setIRetry]=useState(0);
  const [fields,setFields]=useState({number:'',amount:'',issued_on:'',due_on:''});
  const [idFailed,setIdFailed]=useState(false);
  const cGen=useRef(0),iGen=useRef(0),submitLock=useRef(false);
  const party=cp?.rows.find(r=>r.id===customer&&r.branch_id===branch);
  useEffect(()=>{
    const g=++cGen.current;setCp(null);setCustomer('');setIp(null);setInvoice('');setIc(null);setCState('loading');
    void (async()=>{try{
      const p=parseChequeCustomerPage(await load.customers(branch,cc),branch,cc);
      if(g!==cGen.current)return;
      if(p){setCp(p);setCState('ready');}else setCState('failed');
    }catch{if(g===cGen.current)setCState('failed');}})();
    return()=>{cGen.current++};
  },[branch,cc,load.customers,cRetry]);
  useEffect(()=>{
    const g=++iGen.current;setIp(null);setInvoice('');setIState('ready');
    if(!party)return;
    setIState('loading');
    void (async()=>{try{
      const p=parseCollectibleInvoicePage(await load.invoices(branch,party.id,ic),branch,party.id,ic);
      if(g!==iGen.current)return;
      if(p){setIp(p);setIState('ready');}else setIState('failed');
    }catch{if(g===iGen.current)setIState('failed');}})();
    return()=>{iGen.current++};
  },[branch,party,ic,load.invoices,iRetry]);
  const selected=ip?.rows.find(r=>r.id===invoice&&r.party_id===party?.id&&r.branch_id===branch)??null;
  const payload=party&&cState==='ready'&&iState==='ready'?receiptPayload(branch,party.id,selected,fields):null;
  const t=(a:string,b:string)=>ar?a:b;
  const changeCustomerPage=(next:string|null)=>{setCp(null);setCustomer('');setIp(null);setInvoice('');setIc(null);setCc(next)};
  const changeInvoicePage=(next:CollectibleInvoiceCursor|null)=>{setIp(null);setInvoice('');setIc(next)};
  const submitReceipt=async()=>{
    if(!payload||busy||submitLock.current)return;
    submitLock.current=true;
    try{
      if(typeof crypto.randomUUID!=='function'){setIdFailed(true);return;}
      setIdFailed(false);await submit(crypto.randomUUID(),'receive',payload);
    }finally{submitLock.current=false;}
  };
  return <section aria-label={t('استلام شيك وارد','Receive incoming cheque')} className="space-y-3 rounded-lg border border-ui-border p-3">
    <h3 className="font-medium">{t('استلام شيك وارد','Receive incoming cheque')}</h3>
    <p className="text-xs">{t('يُخصم من مديونية الفاتورة عند التسجيل، ولا يُضاف للبنك إلا عند التحصيل.','Reduces the invoice receivable at receipt; bank funds are recorded only at clearance.')}</p>
    {cState==='loading'&&<p role="status">{t('جاري تحميل العملاء','Loading customers')}</p>}
    {cState==='failed'&&<p role="alert">{t('تعذر التحقق من العملاء','Customer verification failed')} <Button size="sm" variant="outline" disabled={busy} onClick={()=>setCRetry(x=>x+1)}>{t('إعادة القراءة','Retry customers')}</Button></p>}
    {cp&&<><label className="block">{t('العميل','Receipt customer')}<select className="w-full rounded border border-ui-border p-2" aria-label={t('العميل','Receipt customer')} disabled={busy} value={customer} onChange={e=>{setCustomer(e.target.value);setIp(null);setInvoice('');setIc(null)}}>
      <option value="">{t('اختر العميل','Select customer')}</option>{cp.rows.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
      {!cp.rows.length&&<p>{t('لا يوجد عملاء في الصفحة','No customers on this page')}</p>}
      {cc&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>changeCustomerPage(null)}>{t('أول صفحة للعملاء','First customers')}</Button>}
      {cp.next_id&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>changeCustomerPage(cp.next_id)}>{t('العملاء التاليون','Next customers')}</Button>}
    </>}
    {party&&<>{iState==='loading'&&<p role="status">{t('جاري التحقق من الفواتير','Loading collectible invoices')}</p>}
      {iState==='failed'&&<p role="alert">{t('تعذر التحقق من الفواتير','Invoice verification failed')} <Button size="sm" variant="outline" disabled={busy} onClick={()=>setIRetry(x=>x+1)}>{t('إعادة القراءة','Retry invoices')}</Button></p>}
      {ip&&<><label className="block">{t('الفاتورة','Receipt invoice')}<select className="w-full rounded border border-ui-border p-2" aria-label={t('الفاتورة','Receipt invoice')} disabled={busy} value={invoice} onChange={e=>setInvoice(e.target.value)}>
        <option value="">{t('اختر الفاتورة','Select invoice')}</option>{ip.rows.map(r=><option key={r.id} value={r.id}>{r.invoice_number} · {r.open_amount}</option>)}</select></label>
        {!ip.rows.length&&<p>{t('لا توجد فواتير بمبلغ مستحق','No collectible invoices')}</p>}
        {ic&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>changeInvoicePage(null)}>{t('أول صفحة للفواتير','First invoices')}</Button>}
        {ip.next_cursor&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>changeInvoicePage(ip.next_cursor)}>{t('الفواتير التالية','Next invoices')}</Button>}
      </>}
    </>}
    {selected&&<div className="grid gap-2 sm:grid-cols-2">
      <p className="sm:col-span-2">{t('المبلغ المتبقي','Open amount')}: {selected.open_amount}</p>
      {([{key:'number',ar:'رقم الشيك',en:'Cheque number',type:'text'},{key:'amount',ar:'المبلغ',en:'Cheque amount',type:'text'},{key:'issued_on',ar:'تاريخ الإصدار',en:'Issue date',type:'date'},{key:'due_on',ar:'تاريخ الاستحقاق',en:'Due date',type:'date'}] as const).map(f=><label key={f.key}>{t(f.ar,f.en)}<input className="w-full rounded border border-ui-border p-2" aria-label={t(f.ar,f.en)} type={f.type} inputMode={f.key==='amount'?'decimal':undefined} value={fields[f.key]} disabled={busy} maxLength={f.key==='number'?80:undefined} onChange={e=>setFields(prev=>({...prev,[f.key]:e.target.value}))}/></label>)}
    </div>}
    {idFailed&&<p role="alert">{t('تعذر إنشاء معرّف آمن للعملية.','Could not create a secure operation ID.')}</p>}
    <Button disabled={!payload||busy} busy={busy} onClick={()=>void submitReceipt()}>{t('تسجيل الشيك','Record cheque')}</Button>
  </section>;
}
