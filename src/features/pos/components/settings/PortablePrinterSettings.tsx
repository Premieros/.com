import { useEffect, useState } from 'react';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useCan } from '@/lib/permissions';
import { useLanguage } from '@/context/LanguageContext';
import { portableBridge, portableScope, printPortableDocument } from '../../services/portablePrint';
import type { NativeStation } from '../../services/desktopPrint';

const stations:NativeStation[]=['cashier','kitchen','bar'];
type Route={name:string;width:58|80};
export function PortablePrinterSettings() {
  const branch=useBranchFilter(),can=useCan(),{lang}=useLanguage(),ar=lang==='ar';
  const [printers,setPrinters]=useState<Array<{name:string;displayName?:string}>>([]);
  const [routes,setRoutes]=useState<Partial<Record<NativeStation,Route>>>({});
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const bridge=portableBridge();
  useEffect(()=>{
    let active=true;
    setRoutes({});setPrinters([]);setMessage('');
    if(!branch||!bridge||!can('settings.manage')) return;
    void (async()=>{
      try {
        const scope=await portableScope(branch,'cashier');
        const [p,r]=await Promise.all([bridge.printers(scope),bridge.routes(scope)]);
        if(!active)return;
        if(!p.success||!r.success) throw Error(p.error||r.error||'PRINTERS_UNAVAILABLE');
        setPrinters(p.printers||[]);setRoutes(r.routes||{});
      } catch(e) {if(active)setMessage(e instanceof Error?e.message:'PRINTERS_UNAVAILABLE');}
    })();
    return ()=>{active=false;};
  },[branch,bridge,can]);
  if(!can('settings.manage'))return null;
  const labels:Record<NativeStation,string>=ar?{cashier:'الكاشير',kitchen:'المطبخ',bar:'البار'}:{cashier:'Cashier',kitchen:'Kitchen',bar:'Bar'};
  const save=async(station:NativeStation)=>{
    if(!branch||!bridge||!routes[station])return;
    setBusy(true);setMessage('');
    try {
      const result=await bridge.saveRoute({...await portableScope(branch,station),route:routes[station]!});
      if(!result.success)throw Error(result.error||'SAVE_FAILED');
      setMessage(ar?'تم حفظ طابعة المحطة على هذا الجهاز للفرع النشط.':'Printer saved on this device for the active branch.');
    }catch(e){setMessage(e instanceof Error?e.message:'SAVE_FAILED');}
    finally{setBusy(false);}
  };
  const test=async(station:NativeStation)=>{
    if(!branch||!bridge)return;
    setBusy(true);setMessage('');
    try {
      const result=await printPortableDocument({
        branchId:branch,station,key:'test:'+crypto.randomUUID(),
        html:'<!doctype html><html dir="rtl"><meta charset="utf-8"><body style="font-family:Arial;text-align:center"><h2>Premier</h2><p>اختبار طباعة تجريبي</p><p>'+labels[station]+'</p><p>1234567890</p></body></html>',
      });
      setMessage(result.state==='accepted'
        ? (ar?'أُرسل الاختبار إلى ويندوز. تحقق من خروج الورقة.':'Windows accepted the test. Check the paper.')
        : result.state==='manual_requested' ? (ar?'فُتحت الطباعة اليدوية.':'Manual printing was opened.')
        : result.state==='unknown' ? (ar?'راجع الطابعة والسجل قبل إعادة الطباعة.':'Check the printer and log before retrying.')
        : (result.error||'PRINT_FAILED'));
    } catch {setMessage(ar?'تعذر تأكيد الاختبار. راجع سجل الطباعة.':'The test could not be confirmed. Check the print log.');}
    finally {setBusy(false);}
  };
  return <section className="space-y-3 rounded-2xl border border-ui-border bg-ui-surface p-4">
    <h2 className="font-bold">{ar?'طابعات هذا الجهاز':'Printers on this device'}</h2>
    {!bridge&&<p role="status">{ar?'افتح Premier Print Portable على ويندوز لإعداد الطابعات.':'Open Premier Print Portable on Windows to configure printers.'}</p>}
    {bridge&&branch&&stations.map(station=><div key={station} className="flex flex-wrap items-center gap-2">
      <strong>{labels[station]}</strong>
      <select aria-label={labels[station]} value={routes[station]?.name||''} onChange={e=>setRoutes(old=>({...old,[station]:{name:e.target.value,width:old[station]?.width||80}}))}>
        <option value="">{ar?'اختر الطابعة':'Select printer'}</option>
        {printers.map(p=><option key={p.name} value={p.name}>{p.name}</option>)}
      </select>
      <select aria-label={ar?'عرض الورق':'Paper width'} value={routes[station]?.width||80} onChange={e=>setRoutes(old=>({...old,[station]:{name:old[station]?.name||'',width:Number(e.target.value) as 58|80}}))}>
        <option value={58}>58 mm</option><option value={80}>80 mm</option>
      </select>
      <button type="button" disabled={busy||!routes[station]?.name} onClick={()=>void save(station)}>{ar?'حفظ':'Save'}</button>
      <button type="button" disabled={busy} onClick={()=>void test(station)}>{ar?'اختبار الطباعة المحفوظة':'Test saved printer'}</button>
    </div>)}
    {message&&<p role="status">{message}</p>}
  </section>;
}
