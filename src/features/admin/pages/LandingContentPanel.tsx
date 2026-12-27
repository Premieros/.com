import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/Button';
import { Select, Textarea } from '@/components/Input';
import { Card } from '@/components/PageHeader';
import { useLanguage } from '@/context/LanguageContext';
import { CompanyLandingPage } from '@/features/auth/pages/CompanyLandingPage';
import {
  encodeLandingImage, fetchLandingSnapshot, landingFields, landingGroups, landingImages,
  landingImage, landingText, LANDING_MAX_TEXT, parseLandingContent, publishLandingSnapshot,
  type LandingContent, type LandingLanguage, type LandingSnapshot,
} from '@/features/auth/pages/landingContent';

export function LandingContentPanel() {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const [saved,setSaved] = useState<LandingSnapshot|null>(null);
  const [draft,setDraft] = useState<LandingContent>({});
  const [editingLang,setEditingLang] = useState<LandingLanguage>(lang);
  const [group,setGroup] = useState('hero');
  const [status,setStatus] = useState<'loading'|'ready'|'unavailable'|'unknown'>('loading');
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(true);
  const [preview,setPreview] = useState(false);
  const [confirm,setConfirm] = useState(false);
  const load = useCallback(async (reconcile=false)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setStatus('loading');setMessage('');
    try {
      const snapshot=await fetchLandingSnapshot();
      if(!mounted.current)return;
      setSaved(snapshot);if(!reconcile)setDraft(snapshot.content);setConfirm(false);setStatus('ready');
    } catch {
      if(mounted.current)setStatus('unavailable');
    } finally {lock.current=false;if(mounted.current)setBusy(false);}
  },[]);
  useEffect(()=>{mounted.current=true;void load();return()=>{mounted.current=false;};},[load]);

  const dirty=!!saved && (Object.keys(draft).length!==Object.keys(saved.content).length ||
    Object.entries(draft).some(([key,value])=>saved.content[key]!==value));
  const ready=status==='ready' && saved!==null && !busy;
  function setValue(key:string,value:string){
    setConfirm(false);setMessage('');
    setDraft(previous=>({...previous,[key]:value}));
  }
  function resetValue(key:string){
    setConfirm(false);setMessage('');
    setDraft(previous=>{const next={...previous};delete next[key];return next;});
  }
  async function upload(key:string,file:File){
    if(!ready||lock.current)return;
    lock.current=true;setBusy(true);setMessage('');setConfirm(false);
    try {const data=await encodeLandingImage(file);if(mounted.current)setValue('image.'+key,data);}
    catch {if(mounted.current)setMessage(ar?'تعذر تجهيز الصورة. اختر JPG أو PNG أو WebP بحجم أقل من 5 ميجا.':'Unable to prepare image. Choose JPG, PNG or WebP under 5 MB.');}
    finally {lock.current=false;if(mounted.current)setBusy(false);}
  }
  async function publish(){
    if(!ready||!saved||!confirm||!dirty||lock.current)return;
    if(!parseLandingContent(draft)){setMessage(ar?'راجع حجم الصور والنصوص قبل النشر.':'Review image and text sizes before publishing.');return;}
    lock.current=true;setBusy(true);setMessage('');
    const current=draft;
    try {
      const revision=await publishLandingSnapshot(current,saved.revision);
      if(!mounted.current)return;
      setSaved({revision,content:current});setConfirm(false);
      setMessage(ar?'تم نشر المحتوى على صفحة بريمير العامة.':'Content published to the public Premier page.');
    } catch {
      if(mounted.current){setStatus('unknown');setConfirm(false);setMessage(ar?'لم نتأكد من نتيجة النشر. النصوص محفوظة هنا؛ اضغط استرجاع المحتوى المنشور للتحقق قبل إعادة المحاولة.':'Publication outcome could not be confirmed. Reload published content before trying again.');}
    } finally {lock.current=false;if(mounted.current)setBusy(false);}
  }
  return <Card className="space-y-4 p-4" data-testid="company-landing-editor">
    <div className="space-y-1">
      <h2 className="text-lg font-bold text-ui-text">{ar?'تحرير صفحة بريمير الرئيسية':'Edit Premier homepage'}</h2>
      <p className="text-sm text-ui-muted">{ar?'عدّل النصوص والصور بالعربية والإنجليزية. التغييرات تظل مسودة هنا حتى تأكيد النشر؛ المحتوى المنشور يظهر للعامة.':'Edit Arabic and English text and photographs. Changes are an unpublished draft until you confirm publication; published content is public.'}</p>
      {saved && <span className="text-xs text-ui-muted">{ar?'النسخة المنشورة: ':'Published revision: '}{saved.revision}</span>}
    </div>
    {status==='loading' && <p role="status" className="text-ui-muted">{ar?'تحميل المحتوى المنشور…':'Loading published content…'}</p>}
    {status==='unavailable' && <div className="space-y-2"><p role="alert" className="text-ui-danger">{ar?'المحرر غير متاح حاليًا. الصفحة العامة مستمرة بالتصميم الافتراضي.':'The editor is currently unavailable. The default public page still works.'}</p><Button onClick={()=>void load(saved!==null)}>{ar?'إعادة التحميل':'Reload'}</Button></div>}
    {saved && <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label={ar?'القسم':'Section'} value={group} disabled={!ready} onChange={e=>setGroup(e.target.value)} options={landingGroups.map(([key,a,e])=>({value:key,label:ar?a:e}))}/>
        <Select label={ar?'لغة النص':'Text language'} value={editingLang} disabled={!ready} onChange={e=>setEditingLang(e.target.value as LandingLanguage)} options={[{value:'ar',label:'العربية'},{value:'en',label:'English'}]}/>
      </div>
      {landingFields.filter(field=>field.group===group).map(field=><div key={editingLang+field.key} className="space-y-1"><Textarea label={ar?field.labelAr:field.labelEn} dir={editingLang==='ar'?'rtl':'ltr'} maxLength={LANDING_MAX_TEXT} value={landingText(draft,editingLang,field.key)} disabled={!ready} onChange={e=>setValue(editingLang+'.'+field.key,e.target.value)}/><Button variant="outline" size="sm" disabled={!ready||!(editingLang+'.'+field.key in draft)} onClick={()=>resetValue(editingLang+'.'+field.key)}>{ar?'النص الأصلي':'Original text'}</Button></div>)}
      {landingImages.filter(image=>image.group===group).map(image=><div key={image.key} className="grid min-w-0 gap-3 rounded-xl border border-ui-border p-3 sm:grid-cols-[192px_1fr]">
        <img src={landingImage(draft,image.key)} alt={ar?image.ar:image.en} className="aspect-[3/2] w-full rounded-lg object-cover" width={640} height={426}/>
        <div className="space-y-2 min-w-0">
          <label className="block text-sm font-semibold text-ui-text">{ar?image.ar:image.en}
            <input type="file" accept="image/jpeg,image/png,image/webp" className="mt-2 block w-full text-sm" disabled={!ready} onChange={e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value='';if(f)void upload(image.key,f);}}/>
          </label>
          <Button variant="outline" size="sm" disabled={!ready||!draft['image.'+image.key]} onClick={()=>resetValue('image.'+image.key)}>{ar?'استعادة الصورة الأصلية':'Restore original image'}</Button>
        </div>
      </div>)}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={()=>setPreview(v=>!v)}>{preview?(ar?'إخفاء المعاينة':'Hide preview'):(ar?'معاينة المسودة':'Preview draft')}</Button>
        <Button variant="outline" disabled={!ready||!dirty} onClick={()=>{setDraft(saved.content);setConfirm(false);setMessage('');}}>{ar?'إلغاء تغييرات المسودة':'Discard draft changes'}</Button>
        <Button variant="outline" disabled={!ready} onClick={()=>{setDraft({});setConfirm(false);setMessage(ar?'استعدت التصميم الأصلي في المسودة فقط.':'Original content restored in draft only.');}}>{ar?'استعادة المحتوى الأصلي':'Restore defaults'}</Button>
        <Button disabled={!ready||!dirty} onClick={()=>setConfirm(true)}>{ar?'نشر التغييرات':'Publish changes'}</Button>
      </div>
      {confirm && <div className="space-y-3 rounded-xl border border-ui-border p-3">
        <p className="text-sm text-ui-text">{ar?'تأكيد نشر النصوص والصور الحالية للعامة على صفحة بريمير؟':'Confirm publishing these texts and photographs publicly to the Premier homepage?'}</p>
        <div className="flex gap-2"><Button disabled={!ready} onClick={()=>void publish()}>{ar?'تأكيد النشر':'Confirm publish'}</Button><Button variant="outline" disabled={busy} onClick={()=>setConfirm(false)}>{ar?'إلغاء':'Cancel'}</Button></div>
      </div>}
      {status==='unknown' && <Button variant="outline" disabled={busy} onClick={()=>void load(true)}>{ar?'استرجاع المحتوى المنشور':'Reload published content'}</Button>}
      {preview && <div data-testid="landing-draft-preview" className="max-h-[70vh] overflow-auto rounded-xl border border-ui-border" onClickCapture={e=>{if((e.target as Element).closest('a,button')){e.preventDefault();e.stopPropagation();}}} onKeyDownCapture={e=>{if((e.key==='Enter'||e.key===' ')&&(e.target as Element).closest('a,button')){e.preventDefault();e.stopPropagation();}}}>
        <CompanyLandingPage contentOverride={draft} previewLanguage={editingLang}/>
      </div>}
    </>}
    {message && <p role="status" className="text-sm text-ui-muted">{message}</p>}
  </Card>;
}
