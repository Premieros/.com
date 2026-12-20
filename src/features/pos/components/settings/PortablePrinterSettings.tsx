import { useEffect, useState } from 'react';
import { supabase } from '@/api';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useCan } from '@/lib/permissions';
import { useLanguage } from '@/context/LanguageContext';
import { portableBridge, portableScope, printPortableDocument } from '../../services/portablePrint';
import { exactPrint } from '@/api/domains/exactPrint';
import { exactRouteKey, fetchExactStations, type ExactStationConfig } from '../../services/exactPortableStations';
import type { NativeStation } from '../../services/desktopPrint';

const legacyStations:NativeStation[]=['cashier','kitchen','bar'];
type Route={name:string;width:58|80|210};
export function PortablePrinterSettings() {
  const branch=useBranchFilter(),can=useCan(),{lang}=useLanguage(),ar=lang==='ar';
  const [printers,setPrinters]=useState<Array<{name:string;displayName?:string}>>([]);
  const [routes,setRoutes]=useState<Partial<Record<string,Route>>>({});
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [testInfo,setTestInfo]=useState<{key:string;station:string;stage:string;diagnostic?:string}|null>(null);
  const bridge=portableBridge();
  const [exact,setExact]=useState<ExactStationConfig|null>(null);
  const [contractReady,setContractReady]=useState(false);
  useEffect(()=>{
    let active=true;
    setRoutes({});setPrinters([]);setMessage('');setTestInfo(null);setExact(null);setContractReady(false);
    if(!branch||!bridge||!can('settings.manage')) return;
    void (async()=>{
      try {
        const scope=await portableScope(branch,'cashier');
        const [p,r,config]=await Promise.all([bridge.printers(scope),bridge.routes(scope),fetchExactStations(branch)]);
        if(!active)return;
        if(!p.success||!r.success) throw Error(p.error||r.error||'PRINTERS_UNAVAILABLE');
        setPrinters(p.printers||[]);setRoutes(r.routes||{});setExact(config);setContractReady(true);
      } catch(e) {if(active)setMessage(e instanceof Error?e.message:'PRINTERS_UNAVAILABLE');}
    })();
    return ()=>{active=false;};
  },[branch,bridge,can]);
  if(!can('settings.manage'))return null;
  const labels:Record<NativeStation,string>=ar?{cashier:'الكاشير',kitchen:'المطبخ',bar:'البار'}:{cashier:'Cashier',kitchen:'Kitchen',bar:'Bar'};
  type Row={key:string;label:string;station:NativeStation;id?:string;pending?:number};
  const fixed=(station:NativeStation):Row=>({key:station,label:labels[station],station});
  const rows:Row[]=exact && bridge && bridge.version>=3
    ? [fixed('cashier'),...exact.stations.map(s=>({key:exactRouteKey(s.id),label:ar?s.nameAr:s.nameEn,station:s.station,id:s.id,pending:s.pending}))]
    : (exact?.enabled?[fixed('cashier')]:legacyStations.map(fixed));
  const save=async(row:Row)=>{
    const {station,id,key}=row;
    if(!branch||!bridge||!routes[key]||!contractReady)return;
    setBusy(true);setMessage('');
    try {
      const result=await bridge.saveRoute({...await portableScope(branch,station,id),route:routes[key]!});
      if(!result.success)throw Error(result.error||'SAVE_FAILED');
      if(id){
        const {data,error}=await exactPrint.enable({
          p_branch_id:branch,p_station_id:id,
        });
        if(error||!data?.success) throw Error(error?.code||'EXACT_STATION_ACTIVATION_UNCONFIRMED');
        setMessage(ar?'تم حفظ طابعة المحطة وتفعيل طباعة الهاتف لهذا الفرع.':'Station printer saved and phone printing enabled for this branch.');
        window.dispatchEvent(new Event('premier-exact-print-routes-changed'));
        return;
      }
      if(station==='kitchen'){
        try {
          const {data,error}=await supabase.from('branch_settings')
            .upsert({branch_id:branch,remote_kitchen_print_enabled:true},{onConflict:'branch_id'})
            .select('remote_kitchen_print_enabled').single();
          if(error||data?.remote_kitchen_print_enabled!==true)
            throw Error(error?.code||'REMOTE_KITCHEN_PRINT_NOT_ENABLED');
          setMessage(ar?'تم حفظ طابعة المطبخ وتفعيل الطباعة من الهاتف لهذا الفرع.':'Kitchen printer saved. Phone printing is enabled for this branch.');
        }catch(e){
          const code=e instanceof Error?e.message:'REMOTE_KITCHEN_PRINT_NOT_ENABLED';
          setMessage(ar?'تم حفظ الطابعة، لكن تفعيل الطباعة من الهاتف لم يتأكد. احفظ مرة أخرى. ('+code+')':'Printer saved, but phone printing could not be confirmed. Save again. ('+code+')');
        }
        return;
      }
      setMessage(ar?'تم حفظ طابعة المحطة على هذا الجهاز للفرع النشط.':'Printer saved on this device for the active branch.');
    }catch(e){setMessage(e instanceof Error?e.message:'SAVE_FAILED');}
    finally{setBusy(false);}
  };
  const test=async(row:Row)=>{
    const {station,id,label}=row;
    if(!branch||!bridge||!contractReady)return;
    const textLabel=label.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
    setBusy(true);setMessage('');
    const key='test:'+crypto.randomUUID();
    setTestInfo({key,station:label,stage:'reserve'});
    const report=(stage:string,diagnostic?:string)=>setTestInfo(current=>current?.key===key?{key,station:label,stage,diagnostic}:current);
    try {
      const result=await printPortableDocument({
        branchId:branch,station,stationId:id,key,
        html:'<!doctype html><html dir="rtl"><meta charset="utf-8"><body style="font-family:Arial;text-align:center"><h2>Premier</h2><p>اختبار طباعة تجريبي</p><p>'+textLabel+'</p><p>1234567890</p></body></html>',
      },report);
      setTestInfo(current=>current?.key===key?{...current,stage:result.stage||(result.state==='accepted'?'done':current.stage),diagnostic:result.diagnostic||result.error}:current);
      setMessage(result.state==='accepted'
        ? (ar?'أُرسل الاختبار إلى ويندوز. تحقق من خروج الورقة.':'Windows accepted the test. Check the paper.')
        : result.state==='manual_requested' ? (ar?'فُتحت الطباعة اليدوية.':'Manual printing was opened.')
        : result.state==='pending' ? (ar?'معلقة ولم تصل للطابعة. راجع سجل الطباعة المحلية.':'Pending — not delivered to printer. Check the local print log.')
        : result.state==='unknown' ? (ar?'راجع الطابعة والسجل قبل إعادة الطباعة.':'Check the printer and log before retrying.')
        : (result.error||'PRINT_FAILED'));
    } catch {setMessage(ar?'تعذر تأكيد الاختبار. راجع سجل الطباعة.':'The test could not be confirmed. Check the print log.');}
    finally {setBusy(false);}
  };
  const steps:Record<string,[string,string]>={reserve:['تسجيل الاختبار في بريمير','Recording test in Premier'],route:['التحقق من الطابعة المحفوظة','Resolving saved printer'],start:['تسجيل بدء المحاولة','Recording attempt start'],send:['إرسال الأمر لبرنامج ويندوز','Sending to the Windows app'],verify:['التحقق من جلسة الطباعة','Verifying print session'],printer:['البحث عن الطابعة في ويندوز','Finding the printer in Windows'],queue:['انتظار دور أمر الطباعة','Waiting for print turn'],render:['تجهيز شكل الورقة','Rendering test page'],windows:['في انتظار رد ويندوز','Waiting for the Windows driver'],windows_accepted:['ويندوز قبل الأمر','Windows accepted the job'],confirm:['تسجيل نتيجة ويندوز في بريمير','Recording the Windows result'],done:['تم إرسال الاختبار لويندوز','Test submitted to Windows'],manual:['اختيار الطباعة اليدوية','Manual printing choice']};
  return <section className="space-y-3 rounded-2xl border border-ui-border bg-ui-surface p-4">
    <h2 className="font-bold">{ar?'طابعات هذا الجهاز':'Printers on this device'}</h2>
    {!bridge&&<p role="status">{ar?'افتح Premier Print Portable على ويندوز لإعداد الطابعات.':'Open Premier Print Portable on Windows to configure printers.'}</p>}
    {exact?.enabled&&bridge&&bridge.version<3&&<p role="status">{ar?'حدّث برنامج ويندوز لإدارة طابعة كل محطة.':'Update the Windows app to manage each station printer.'}</p>}
    {bridge&&branch&&rows.map(row=><div key={row.key} className="flex flex-wrap items-center gap-2">
      <strong>{row.label}</strong>
      {!!row.pending&&<span role="status" className="text-xs text-ui-muted">{ar?`أوامر في الانتظار: ${row.pending}`:`Waiting jobs: ${row.pending}`}</span>}
      {row.id&&!routes[row.key]?.name&&<span className="text-xs text-ui-muted">{ar?'مفيش طابعة مختارة على الجهاز ده':'No printer selected on this computer'}</span>}
      <select aria-label={row.label} value={routes[row.key]?.name||''} onChange={e=>setRoutes(old=>({...old,[row.key]:{name:e.target.value,width:old[row.key]?.width||80}}))}>
        <option value="">{ar?'اختر الطابعة':'Select printer'}</option>
        {printers.map(p=><option key={p.name} value={p.name}>{p.name}</option>)}
      </select>
      <select aria-label={ar?'عرض الورق':'Paper width'} value={routes[row.key]?.width||80} onChange={e=>setRoutes(old=>({...old,[row.key]:{name:old[row.key]?.name||'',width:Number(e.target.value) as 58|80|210}}))}>
        <option value={58}>58 mm</option><option value={80}>80 mm</option>{bridge.version>=4&&<option value={210}>A4</option>}
      </select>
      <button type="button" disabled={!contractReady||busy||!routes[row.key]?.name} onClick={()=>void save(row)}>{ar?'حفظ':'Save'}</button>
      <button type="button" disabled={!contractReady||busy} onClick={()=>void test(row)}>{ar?'اختبار الطباعة المحفوظة':'Test saved printer'}</button>
    </div>)}
    <div role="status" aria-live="polite" className="rounded-xl border border-ui-border p-3 text-sm" hidden={!testInfo&&!message}>
      {testInfo&&<><p className="font-bold">{testInfo.station}: {steps[testInfo.stage]?.[ar?0:1]||testInfo.stage}</p><p className="text-xs" dir="ltr">{testInfo.key}</p></>}
      {message&&<p>{message}</p>}
      {testInfo?.diagnostic&&<p className="text-xs break-all" dir="ltr">{testInfo.diagnostic}</p>}
    </div>
  </section>;
}

