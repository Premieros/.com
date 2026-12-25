import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/Button';
import {getOrgAddons,setOrgAddon,type AddonCatalogRow} from '@/core/modules/organizationAddons';
import {notifyOrganizationRuntimeChanged} from '@/core/modules/OrganizationModulesContext';

export function OrganizationAddonSettings({organizationId,ar}:{organizationId:string;ar:boolean}){
  const [rows,setRows]=useState<AddonCatalogRow[]|null>(null);
  const [error,setError]=useState(false);
  const [loading,setLoading]=useState(true);
  const [revision,retry]=useState(0);
  const [busy,setBusy]=useState('');
  const generation=useRef(0);
  const lock=useRef(false);
  useEffect(()=>{
    const epoch=++generation.current;
    setLoading(true);setError(false);setRows(null);
    void getOrgAddons(organizationId).then(next=>{if(generation.current===epoch)setRows(next)})
      .catch(()=>{if(generation.current===epoch)setError(true)})
      .finally(()=>{if(generation.current===epoch)setLoading(false)});
    return()=>{generation.current++};
  },[organizationId,revision]);
  const toggle=async(row:AddonCatalogRow)=>{
    if(lock.current||!row.admitted||!row.active)return;
    lock.current=true;setBusy(row.feature_key+':'+row.branch_id);setError(false);
    const epoch=generation.current;
    try{
      await setOrgAddon(organizationId,row,!row.enabled);
      // Do not display a success from an echoed result; read actual saved state.
      const next=await getOrgAddons(organizationId);
      if(generation.current===epoch){
        setRows(next);
        if(next.find(r=>r.feature_key===row.feature_key&&r.branch_id===row.branch_id)?.enabled!==!row.enabled)setError(true);
        notifyOrganizationRuntimeChanged();
      }
    }catch{
      if(generation.current===epoch){
        setError(true);setRows(null); // unknown state: refresh before another write
      }
    }finally{lock.current=false;if(generation.current===epoch)setBusy('')}
  };
  const t=(a:string,b:string)=>ar?a:b;
  return <section className="border-t border-ui-border pt-3 space-y-2" aria-label={t('ميزات إضافية حسب الفرع','Optional features by branch')}>
    <h3 className="font-bold text-ui-text">{t('ميزات إضافية حسب الفرع','Optional features by branch')}</h3>
    <p className="text-xs text-ui-muted">{t('فعّل الميزات المعتمدة للفروع المطلوبة. الإيقاف لا يحذف السجل التاريخي.','Enable approved features for selected branches. Pausing preserves history.')}</p>
    {loading&&<p role="status">{t('جاري تحميل الميزات…','Loading features…')}</p>}
    {error&&<p role="alert">{t('تعذر تأكيد حالة الميزة. حدّث القائمة قبل التكرار.','Feature status is unverified. Refresh before retrying.')}</p>}
    {(error||!loading)&&<Button size="sm" variant="outline" disabled={loading||!!busy} onClick={()=>retry(x=>x+1)}>{t('تحديث الميزات','Refresh features')}</Button>}
    {rows?.map(row=>{
      const key=row.feature_key+':'+row.branch_id;
      return <div key={key} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ui-border p-3">
        <span><strong>{ar?row.name_ar:row.name_en}</strong><span className="block text-xs text-ui-muted">{row.branch_name}</span></span>
        <Button size="sm" variant={row.enabled?'primary':'outline'} disabled={loading||!!busy||!row.admitted||!row.active}
          onClick={()=>void toggle(row)} aria-label={(ar?row.name_ar:row.name_en)+' — '+row.branch_name}>
          {busy===key?t('جاري الحفظ…','Saving…'):!row.admitted?t('غير معتمدة','Not admitted'):!row.active?t('فرع متوقف','Inactive branch'):
            row.enabled?t('مفعّلة','Enabled'):t('متوقفة','Paused')}
        </Button>
      </div>
    })}
  </section>;
}
