import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/api';
import { Button } from '@/components/Button';
import { Select } from '@/components/Input';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { useCan } from '@/lib/permissions';
import { saveCloudPrintAgentConfig } from '../../services/cloudPrint';
import { desktopConnectionLabel, desktopPrintEvent, getDesktopConnectionState, subscribeDesktopConnection, supportsDesktopQueue } from '../../services/desktopPrint';
import type { DetectedPrinter } from '../../services/localPrintAgent';

type Station = 'cashier'|'kitchen'|'bar';
type Prep = {id:string;code:string;name_ar:string;name_en?:string|null;is_active?:boolean};

export function DesktopPrintEnrollment(props: {branchId:string; printers:DetectedPrinter[]; stations:Prep[]}) {
  const {lang}=useLanguage();
  const {show}=useToast();
  const can=useCan();
  const {user}=useAuth();
  const connection=useSyncExternalStore(subscribeDesktopConnection,getDesktopConnectionState,getDesktopConnectionState);
  const ar=lang==='ar';
  const [device,setDevice]=useState('');
  const [station,setStation]=useState<Station>('cashier');
  const [prep,setPrep]=useState('');
  const [printer,setPrinter]=useState('');
  const [paper,setPaper]=useState(80);
  const [saving,setSaving]=useState(false);
  const selectedBranchRef=useRef(props.branchId);
  selectedBranchRef.current=props.branchId;
  const [operators,setOperators]=useState<Array<{id:string;display_name:string}>>([]);
  const [staff,setStaff]=useState('');

  useEffect(()=>{
    if (!supportsDesktopQueue()) return;
    let active=true;
    window.electronAPI?.getPrintQueueStatus?.().then(status=>{
      if (active) setDevice(status?.deviceId||'');
    }).catch(()=>{});
    return ()=>{active=false;};
  },[]);
  useEffect(()=>{setPrep('');setPrinter('');setStaff('');setOperators([]);
    if(!supportsDesktopQueue() || !props.branchId || !user?.id) return;
    let active=true;
    void supabase.rpc('desktop_print_enrollable_staff',{p_branch_id:props.branchId}).then(({data,error})=>{
      if(!active||error||!Array.isArray(data)) return;
      const rows=data as Array<{id:string;display_name:string}>;
      setOperators(rows);
      if(rows.some(x=>x.id===user.id)) setStaff(user.id);
    });
    return ()=>{active=false;};
  },[props.branchId,user?.id]);

  if (!supportsDesktopQueue() || !can('settings.manage')) return null;
  const stations = props.stations.filter(s=>s.is_active!==false && s.code.toLowerCase()!=='cashier');
  async function save() {
    if (saving || !props.branchId || !device || !operators.some(x=>x.id===staff) || !props.printers.some(x=>x.name===printer)
      || (station!=='cashier' && !stations.some(x=>x.id===prep))) return;
    setSaving(true);
    try {
      const {data,error}=await supabase.rpc('bind_desktop_print_station',{
        p_branch_id:props.branchId,p_device_id:device,p_station:station,p_printer_name:printer,
        p_staff_id:staff,p_paper_width_mm:paper,p_kitchen_station_id:station==='cashier'?null:prep,
      });
      if (error || !(data as {success?:boolean}|null)?.success) throw Error(error?.message||'DESKTOP_PRINT_BIND_FAILED');
      if(selectedBranchRef.current!==props.branchId) return;
      // Device binding is local; branch-wide kitchen auto-queue remains a separate existing opt-in.
      saveCloudPrintAgentConfig({enabled:true,branchId:props.branchId});
      desktopPrintEvent();
      show(ar?'تم تسجيل الطابعة لهذا الجهاز. طابق معرّف الفرع في F2.':'Printer enrolled for this device. Match the branch ID in F2.','success');
    } catch (error) {
      const reason=error instanceof Error ? error.message : 'DESKTOP_PRINT_BIND_FAILED';
      show((ar?'تعذّر تسجيل الطابعة: ':'Printer enrollment failed: ')+reason,'error');
    } finally {setSaving(false);}
  }
  return <section className="space-y-3 rounded-2xl border border-ui-border p-4">
    <h3 className="font-bold">{ar?'تسجيل جهاز ويندوز للطباعة':'Enroll Windows print station'}</h3>
    <p className="text-sm">{ar?'انسخ معرّف الفرع إلى F2. اختار حساب الموظف اللي هيشغّل الجهاز.':'Copy the branch ID into F2. Select the staff account that will operate this device.'}</p>
    <p role="status" className="text-sm">{desktopConnectionLabel(connection,ar)}</p>
    <div className="flex flex-wrap items-center gap-2">
      <span>{ar?'معرّف الفرع':'Branch ID'}</span>
      <code className="break-all" dir="ltr">{props.branchId || '—'}</code>
      <Button type="button" disabled={!props.branchId} onClick={()=>void navigator.clipboard.writeText(props.branchId).catch(()=>show(ar?'تعذّر النسخ':'Copy failed','error'))}>{ar?'نسخ':'Copy'}</Button>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <span>{ar?'معرّف جهاز ويندوز':'Windows device ID'}</span>
      <code className="break-all" dir="ltr">{device || '—'}</code>
      <Button type="button" disabled={!device} onClick={()=>void navigator.clipboard.writeText(device).catch(()=>show(ar?'تعذّر النسخ':'Copy failed','error'))}>{ar?'نسخ':'Copy'}</Button>
    </div>
    <div className="grid gap-2 sm:grid-cols-2">
      <Select aria-label={ar?'الموظف المسجل':'Enrolled staff operator'} value={staff} onChange={e=>setStaff(e.target.value)}>
        <option value="">{ar?'اختر موظفًا من الفرع':'Choose an in-branch staff operator'}</option>
        {operators.map(u=><option key={u.id} value={u.id}>{u.display_name}</option>)}
      </Select>
      <Select aria-label={ar?'نوع المحطة':'Station type'} value={station} onChange={e=>{setStation(e.target.value as Station);setPrep('');}}>
        <option value="cashier">{ar?'الكاشير':'Cashier'}</option>
        <option value="kitchen">{ar?'المطبخ':'Kitchen'}</option>
        <option value="bar">{ar?'البار':'Bar'}</option>
      </Select>
      {station!=='cashier' && <Select aria-label={ar?'محطة التحضير':'Preparation station'} value={prep} onChange={e=>setPrep(e.target.value)}>
        <option value="">{ar?'اختر محطة التحضير':'Choose the exact preparation station'}</option>
        {stations.map(s=><option key={s.id} value={s.id}>{ar?s.name_ar:s.name_en||s.name_ar}</option>)}
      </Select>}
      <Select aria-label={ar?'اسم طابعة ويندوز':'Windows printer name'} value={printer} onChange={e=>setPrinter(e.target.value)}>
        <option value="">{ar?'اختر اسم الطابعة':'Choose the exact printer'}</option>
        {props.printers.map(p=><option key={p.name} value={p.name}>{p.name}</option>)}
      </Select>
      <Select aria-label={ar?'عرض الورق':'Paper width'} value={paper} onChange={e=>setPaper(Number(e.target.value))}>
        <option value={80}>80 mm</option><option value={58}>58 mm</option>
      </Select>
    </div>
    <Button type="button" disabled={saving||!props.branchId||!device||!printer||!staff||(station!=='cashier'&&!prep)} onClick={()=>void save()}>
      {ar?'سجّل الطابعة المحددة':'Enroll the selected printer'}
    </Button>
  </section>;
}
