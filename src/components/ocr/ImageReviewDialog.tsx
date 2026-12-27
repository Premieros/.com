import {useEffect,useRef,useState} from 'react';
import {Camera,X} from 'lucide-react';
import {Button} from '@/components/Button';
import {Modal} from '@/components/Modal';
import {ImageReviewGrid} from '@/components/ocr/ImageReviewGrid';
import {makeImageReviewRows,type ImageCatalogItem,type ImageCatalogCreateInput,type ImageReviewRow} from '@/lib/ocr/imageReviewModel';
import {parseImageReviewRows,type ImageReviewProfile} from '@/lib/ocr/imageReviewRows';
import {readLocalImage,verifyInvoiceImage} from '@/lib/ocr/localImageOcr';

export function ImageReviewDialog({catalog,lang,profile,onCommitRows,trigger,title,rootTestId,popupTestId,canCreateProduct=false,canCreateRaw=false,rawUnits=[],onCreate}:{
  catalog:readonly ImageCatalogItem[];lang:string;profile:ImageReviewProfile;
  onCommitRows:(rows:ImageReviewRow[])=>boolean;
  trigger:string;title:string;rootTestId:string;popupTestId:string;
  canCreateProduct?:boolean;canCreateRaw?:boolean;rawUnits?:readonly {id:string;name:string;symbol?:string|null}[];
  onCreate?:(input:ImageCatalogCreateInput)=>Promise<ImageCatalogItem|null>;
}){
  const ar=lang==='ar',tr=(a:string,e:string)=>ar?a:e;
  const [open,setOpen]=useState(false),[file,setFile]=useState<File|null>(null);
  const [text,setText]=useState(''),[rows,setRows]=useState<ImageReviewRow[]>([]);
  const [omitted,setOmitted]=useState(0),[confidence,setConfidence]=useState<number|null>(null);
  const [progress,setProgress]=useState<number|null>(null),[busy,setBusy]=useState(false),[coding,setCoding]=useState(false),[feedback,setFeedback]=useState('');
  const [usedIds,setUsedIds]=useState<string[]>([]);
  const used=useRef(new Set<string>()),usedImages=useRef(new Set<string>()),imageKey=useRef<string|null>(null);
  const controller=useRef<AbortController|null>(null),fileInput=useRef<HTMLInputElement>(null);
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;controller.current?.abort();controller.current=null;};},[]);
  function loadRows(value:string){
    const parsed=parseImageReviewRows(value,profile);
    setText(value);setRows(makeImageReviewRows(parsed.rows,catalog));setOmitted(parsed.omitted);
    used.current.clear();setUsedIds([]);
  }
  function clear(){
    controller.current?.abort();controller.current=null;imageKey.current=null;
    setFile(null);setText('');setRows([]);setOmitted(0);setConfidence(null);setBusy(false);setProgress(null);
    used.current.clear();setUsedIds([]);setFeedback('');
    if(fileInput.current)fileInput.current.value='';
  }
  function close(){if(coding)return;clear();setOpen(false);}
  async function scan(){
    if(!file||controller.current||coding||used.current.size)return;
    const c=new AbortController();controller.current=c;setBusy(true);setProgress(null);setConfidence(null);setFeedback('');setRows([]);
    try{
      // Only a local digest for the current invoice draft; no image or
      // extracted text goes to storage or any external service.
      verifyInvoiceImage(file);
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
      if(controller.current!==c)return;
      if(usedImages.current.has(hash)){setFeedback(tr('أضيفت بنود من هذه الصورة من قبل. راجع المسودة لتجنب التكرار.','Rows from this image were already added. Review the draft to avoid duplicates.'));return;}
      imageKey.current=hash;
      const result=await readLocalImage(file,c.signal,p=>{if(controller.current===c)setProgress(p);});
      if(controller.current!==c)return;
      loadRows(result.text);setConfidence(result.confidence);
    }catch(error){
      if(controller.current!==c)return;
      const reason=error instanceof Error?error.message:'';
      setFeedback(reason==='OCR_INVALID_IMAGE'?tr('اختر صورة JPG أو PNG أو WebP حتى 8 MB.','Select a JPG, PNG or WebP image up to 8 MB.'):
        reason==='OCR_CANCELLED'?tr('تم إلغاء القراءة.','Scan cancelled.'):
        reason==='OCR_NO_TEXT'?tr('لم يظهر نص واضح. جرّب صورة أوضح.','No readable text found. Try a clearer image.'):
        tr('تعذرت القراءة على هذا الجهاز. جرّب صورة أوضح أو أدخل البنود يدويًا.','Local reading failed. Try a clearer image or enter rows manually.'));
    }finally{if(controller.current===c){controller.current=null;setBusy(false);setProgress(null);}}
  }
  function append(selected:ImageReviewRow[]){
    if(busy||coding||omitted||!selected.length||selected.some(row=>used.current.has(row.id)))return false;
    if(!onCommitRows(selected)){setFeedback(tr('تغير الفرع أو الصلاحية أو بيانات أحد البنود. لم يضف أي بند.','Branch, permissions or row details changed. No rows added.'));return false;}
    selected.forEach(row=>used.current.add(row.id));setUsedIds([...used.current]);if(imageKey.current)usedImages.current.add(imageKey.current);
    setFeedback(tr('أضيفت البنود المحددة للمسودة فقط. راجع البيانات واحفظها بنفسك.','Selected rows added to draft only. Review the details and save them yourself.'));
    return true;
  }
  return <section className="mb-3" data-testid={rootTestId}>
    <Button type="button" variant="outline" size="sm" onClick={()=>setOpen(true)}><Camera size={18}/>{trigger}</Button>
    <Modal open={open} onClose={close} size="xl" title={title} closeDisabled={coding}>
      <div className="space-y-3 min-w-0" data-testid={popupTestId}>
        <p className="text-xs text-ui-muted">{tr('قراءة محلية فقط؛ لا رفع للصورة ولا حفظ تلقائي.','Local reading only; no image upload or automatic save.')}</p>
        <label className="text-sm block">{profile==='purchase'?tr('صورة الفاتورة','Invoice image'):profile==='stock_count'?tr('صورة الجرد','Count image'):tr('صورة الأصناف','Product image')}<input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy||coding||usedIds.length>0} className="block w-full min-w-0 text-sm" onChange={event=>{setFile(event.target.files?.[0]??null);setText('');setRows([]);setOmitted(0);setConfidence(null);setFeedback('');}}/></label>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={!file||busy||coding||usedIds.length>0} onClick={()=>void scan()}>{busy?tr('جارٍ القراءة…','Reading…'):tr('اقرأ الصورة','Read image')}</Button>
          {busy&&<Button type="button" variant="outline" size="sm" onClick={()=>controller.current?.abort()}><X size={16}/>{tr('إلغاء','Cancel')}</Button>}
          {!!usedIds.length&&<Button type="button" variant="outline" size="sm" onClick={clear} disabled={coding}>{tr('صورة أخرى','Another image')}</Button>}
        </div>
        {busy&&<p role="status" className="text-xs">{progress===null?tr('تجهيز القراءة المحلية…','Preparing local recognition…'):tr('القراءة: ','Reading: ')+progress+'%'}</p>}
        {confidence!==null&&<>
          <details className="text-xs text-ui-muted"><summary>{tr('النص المستخرج (للمراجعة عند الحاجة)','Recognized text (optional review)')}</summary>
            <p>{tr('ثقة المحرك؛ ليست دقة مؤكدة: ','Engine confidence; not verified accuracy: ')}{Math.round(confidence)}%</p>
            <label>{tr('النص المستخرج (قابل للتصحيح)','Recognized text (editable)')}<textarea rows={4} dir="auto" className="mt-1 block w-full rounded border border-ui-border bg-ui-surface p-2" value={text} disabled={usedIds.length>0||coding} onChange={event=>loadRows(event.target.value)}/></label>
          </details>
          <ImageReviewGrid rows={rows} catalog={catalog} profile={profile} lang={lang} omitted={omitted} busy={busy}
            onRowsChange={setRows} onCommit={append} usedIds={usedIds} canCreateProduct={canCreateProduct} canCreateRaw={canCreateRaw} rawUnits={rawUnits}
            onCreate={onCreate?async input=>{if(coding)return null;setCoding(true);try{return await onCreate(input);}finally{if(alive.current)setCoding(false);}}:undefined}/>
        </>}
        {feedback&&<p role="status" className="text-sm text-ui-muted">{feedback}</p>}
      </div>
    </Modal>
  </section>;
}
