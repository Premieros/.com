import {useMemo,useRef,useState} from 'react';
import {Plus,X,Search} from 'lucide-react';
import {Button} from '@/components/Button';
import {CATALOG_IMAGE_UNITS,catalogImageUnit} from '@/lib/ocr/catalogImageUnits';
import {normalizeInvoiceText,type ImageReviewProfile} from '@/lib/ocr/imageReviewRows';

import {isReviewRowValid,type ImageCatalogItem,type ImageReviewRow,type ImageCatalogCreateInput} from '@/lib/ocr/imageReviewModel';
export type {ImageCatalogItem,ImageReviewRow,ImageCatalogCreateInput} from '@/lib/ocr/imageReviewModel';
type Creation={rowId:string;value:ImageCatalogCreateInput};
const validNumber=(value:string,positive=false)=>/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim())&&Number.isFinite(Number(value))&&(positive?Number(value)>0:Number(value)>=0);
const cell='w-full min-w-0 rounded-md border border-ui-border bg-ui-surface px-2 py-2 text-sm';
export function ImageReviewGrid({rows,catalog,profile,lang,omitted,busy=false,onRowsChange,onCommit,usedIds=[],canCreateProduct=false,canCreateRaw=false,rawUnits=[],onCreate}:{
  rows:readonly ImageReviewRow[];catalog:readonly ImageCatalogItem[];profile:ImageReviewProfile;lang:string;omitted?:number;busy?:boolean;
  onRowsChange:(rows:ImageReviewRow[])=>void;onCommit:(rows:ImageReviewRow[])=>boolean;usedIds?:readonly string[];
  canCreateProduct?:boolean;canCreateRaw?:boolean;rawUnits?:readonly {id:string;name:string;symbol?:string|null}[];
  onCreate?:(input:ImageCatalogCreateInput)=>Promise<ImageCatalogItem|null>;
}){
  const ar=lang==='ar',tr=(a:string,e:string)=>ar?a:e;
  const [creation,setCreation]=useState<Creation|null>(null),[saving,setSaving]=useState(false),[notice,setNotice]=useState('');
  const [openSearch,setOpenSearch]=useState<string[]>([]);
  const lock=useRef(false),appendLock=useRef(false),localCatalog=useRef(new Map<string,ImageCatalogItem>());
  const catalogIndex=useMemo(()=>new Map(catalog.map(item=>[item.key,item])),[catalog]);
  const searchableCatalog=useMemo(()=>catalog.map(item=>({item,fields:[item.name,item.code,item.barcode].filter((value):value is string=>!!value).map(normalizeInvoiceText)})),[catalog]);
  const searchOptions=(query:string)=>{
    if(!query)return catalog.slice(0,30);
    const options:ImageCatalogItem[]=[];
    for(const {item,fields} of searchableCatalog){if(fields.some(value=>value.includes(query)))options.push(item);if(options.length>=30)break;}
    return options;
  };
  const disabled=busy||saving;
  const used=new Set(usedIds);
  const included=rows.filter(row=>row.included&&row.kind!=='summary'&&!used.has(row.id));
  const invalid=included.filter(row=>!isReviewRowValid(row,catalog,profile));
  const visible=rows.filter(row=>row.kind!=='summary');
  const excludedSummary=rows.length-visible.length;
  function change(id:string,patch:Partial<ImageReviewRow>){if(disabled||used.has(id))return;onRowsChange(rows.map(row=>row.id===id?{...row,...patch}:row));}
  function startCreate(row:ImageReviewRow){
    if(disabled||used.has(row.id)||!onCreate||!(canCreateProduct||canCreateRaw))return;
    const type=canCreateProduct?'product':'raw';
    setNotice('');setCreation({rowId:row.id,value:{type,name:row.name,code:row.code,unit:row.unit,unitId:'',salePrice:''}});
  }
  async function create(){
    if(lock.current||!creation||!onCreate||disabled)return;
    const {value,rowId}=creation;
    if(!value.name.trim()||!value.code.trim()||(value.type==='product'?(!canCreateProduct||!value.unit.trim()||!validNumber(value.salePrice)):(!canCreateRaw||!rawUnits.some(unit=>unit.id===value.unitId)))){
      setNotice(tr('أكمل الاسم والكود والوحدة والسعر المطلوب.','Complete name, code, unit and required price.'));return;
    }
    lock.current=true;setSaving(true);setNotice('');
    try{
      const created=await onCreate(value);
      if(!created){setNotice(tr('لم يتأكد إنشاء الصنف؛ راجع الكتالوج قبل إعادة المحاولة.','Creation not confirmed; review catalogue before retrying.'));return;}
      localCatalog.current.set(created.key,created);
      const unit=created.units.length===1?created.units[0]:value.unit;
      onRowsChange(rows.map(row=>row.id===rowId?{...row,name:created.name,matchKey:created.key,query:created.name,unit}:row));
      setCreation(null);
      setNotice(tr('تم ربط الصنف الجديد؛ راجع بقية البنود.','New item linked; review remaining rows.'));
    }catch{setNotice(tr('لم يتأكد إنشاء الصنف؛ راجع الكتالوج.','Creation not confirmed; review the catalogue.'));}
    finally{lock.current=false;setSaving(false);}
  }
  function commit(){
    if(disabled||appendLock.current||included.length===0||invalid.length>0||!!omitted)return;
    appendLock.current=true;
    try{onCommit(included);}finally{appendLock.current=false;}
  }
  const renderCreation=()=>creation&&<section data-testid="ocr-create-item" className="rounded-lg border border-ui-border p-3 space-y-2">
      <div className="flex justify-between"><strong>{tr('تكويد صنف جديد','Create missing item')}</strong><button type="button" disabled={saving} aria-label={tr('إلغاء التكويد','Cancel item creation')} onClick={()=>setCreation(null)}><X size={18}/></button></div>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs">{tr('النوع','Type')}<select className={cell} disabled={saving} value={creation.value.type} onChange={e=>setCreation({...creation,value:{...creation.value,type:e.target.value as 'product'|'raw',unitId:'',unit:''}})}>{canCreateProduct&&<option value="product">{tr('منتج جاهز','Ready product')}</option>}{canCreateRaw&&<option value="raw">{tr('خامة','Raw material')}</option>}</select></label>
        <label className="text-xs">{tr('الكود الجديد','New code')}<input className={cell} value={creation.value.code} disabled={saving} onChange={e=>setCreation({...creation,value:{...creation.value,code:e.target.value}})}/></label>
        <label className="col-span-2 text-xs">{tr('الاسم الجديد','New name')}<input className={cell} value={creation.value.name} disabled={saving} onChange={e=>setCreation({...creation,value:{...creation.value,name:e.target.value}})}/></label>
        {creation.value.type==='raw'?<label className="col-span-2 text-xs">{tr('وحدة التخزين','Stock unit')}<select className={cell} value={creation.value.unitId} disabled={saving} onChange={e=>setCreation({...creation,value:{...creation.value,unitId:e.target.value,unit:rawUnits.find(unit=>unit.id===e.target.value)?.symbol||rawUnits.find(unit=>unit.id===e.target.value)?.name||''}})}><option value="">—</option>{rawUnits.map(unit=><option key={unit.id} value={unit.id}>{unit.symbol||unit.name}</option>)}</select></label>:<>
          <label className="text-xs">{tr('وحدة المنتج','Product unit')}<input className={cell} value={creation.value.unit} disabled={saving} onChange={e=>setCreation({...creation,value:{...creation.value,unit:e.target.value}})}/></label>
          <label className="text-xs">{tr('سعر البيع (وليس الشراء)','Selling price (not cost)')}<input type="number" step="any" min="0" className={cell} value={creation.value.salePrice} disabled={saving} onChange={e=>setCreation({...creation,value:{...creation.value,salePrice:e.target.value}})}/></label>
        </>}
      </div>
      <p className="text-xs text-ui-muted">{tr('هذا الزر يحفظ صنفًا جديدًا فورًا في الكتالوج، مستقلًا عن حفظ الفاتورة.','This button saves a new catalogue item now, independently of saving the invoice.')}</p>
      <Button type="button" disabled={saving} onClick={()=>void create()}>{tr('إنشاء الصنف وربطه','Create and link item')}</Button>
    </section>;
  return <section className="space-y-2" data-testid="ocr-review-grid">
    <p className="text-xs text-ui-muted">{tr('راجع البيانات الناقصة أو غير الواضحة قبل الاعتماد. الاقتراحات لا تحفظ المسودة.','Review missing or unclear values before confirming. Suggestions do not save the draft.')}</p>
    {!!omitted&&<p role="alert" className="text-sm text-ui-warning">{tr('تجاوزت الصورة الحد المتاح؛ قسّمها إلى صور أصغر.','Image exceeds the row limit; split it into smaller images.')}</p>}
    <div className="space-y-2" data-testid="ocr-review-rows">
      {visible.map((row,i)=>{
        const isUsed=used.has(row.id),match=catalogIndex.get(row.matchKey)??localCatalog.current.get(row.matchKey);
        const query=normalizeInvoiceText(row.query);
        const options=searchOptions(query);
        const selectedInOptions=options.some(item=>item.key===row.matchKey);
        return <article key={row.id} data-testid={'ocr-review-row-'+row.id} className="rounded-lg border border-ui-border p-2">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <label className="flex min-w-0 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={row.included&&!isUsed} disabled={disabled||isUsed} onChange={e=>change(row.id,{included:e.target.checked})}/><span className="truncate" title={row.source}>{i+1}. {row.name||row.code||tr('سطر يحتاج مراجعة','Row needs review')}</span></label>
            {isUsed?<span className="text-xs text-ui-muted">{tr('أضيف للمسودة','Added to draft')}</span>:row.included&&!isReviewRowValid(row,catalog,profile)?<span className="text-xs text-ui-warning">{tr('ناقص','Incomplete')}</span>:null}
          </div>
          {row.kind==='unresolved'&&<p className="mt-1 break-words text-xs text-ui-muted" dir="auto">{row.source}</p>}
          {!isUsed&&row.included&&<div className="mt-2 grid min-w-0 grid-cols-3 gap-2 sm:grid-cols-12">
            {profile==='catalog'?<>
              <label className="col-span-3 text-xs sm:col-span-5">{tr('اسم الصنف','Item')}<input className={cell} value={row.name} disabled={disabled} onChange={e=>change(row.id,{name:e.target.value})}/></label>
              <label className="col-span-3 text-xs sm:col-span-3">{tr('كود الصنف (SKU)','Item code (SKU)')}<input className={cell} value={row.code} disabled={disabled} onChange={e=>change(row.id,{code:e.target.value})}/></label>
            </>:<div className="col-span-3 min-w-0 sm:col-span-5">
              {(!match||openSearch.includes(row.id))&&<>
                <label className="sr-only" htmlFor={'ocr-search-'+row.id}>{tr('بحث الصنف','Search item')}</label>
                <input id={'ocr-search-'+row.id} className={cell} placeholder={tr('اسم أو كود الصنف','Item name or code')} value={row.query} disabled={disabled} onChange={e=>change(row.id,{query:e.target.value,matchKey:''})}/>
              </>}
              <div className="mt-1 flex items-center gap-1">
                <select aria-label={tr('اختر الصنف المطابق','Select matching item')} className={cell+' flex-1'} value={row.matchKey} disabled={disabled} onChange={e=>change(row.id,{matchKey:e.target.value,unit:''})}>
                  <option value="">{tr('اختر الصنف','Select item')}</option>{options.map(item=><option key={item.key} value={item.key}>{item.name}{item.code?' · '+item.code:''}</option>)}
                  {match&&!selectedInOptions&&<option value={match.key}>{match.name}</option>}
                </select>
                {match&&<button type="button" aria-label={tr('بحث عن صنف آخر','Search another item')} disabled={disabled} className="h-10 w-10 shrink-0 rounded-md border border-ui-border flex items-center justify-center text-ui-muted" onClick={()=>setOpenSearch(current=>current.includes(row.id)?current.filter(id=>id!==row.id):[...current,row.id])}><Search size={16}/></button>}
                {!match&&onCreate&&(canCreateProduct||canCreateRaw)&&<button type="button" title={tr('تكويد صنف جديد','Create missing item')} aria-label={tr('تكويد صنف جديد','Create missing item')} className="h-10 w-10 shrink-0 rounded-md border border-ui-border flex items-center justify-center text-ui-info" disabled={disabled} onClick={()=>startCreate(row)}><Plus size={20}/></button>}
              </div>
            </div>}
            {profile!=='catalog'&&<label className="text-xs sm:col-span-2">{tr('الكمية','Quantity')}<input type="number" step="any" min="0" className={cell} value={row.quantity} placeholder="—" disabled={disabled} onChange={e=>change(row.id,{quantity:e.target.value})}/></label>}
            <label className="text-xs sm:col-span-2">{tr('الوحدة','Unit')}{profile==='catalog'?<select className={cell} value={catalogImageUnit(row.unit)} disabled={disabled} onChange={e=>change(row.id,{unit:e.target.value})}><option value="">—</option>{CATALOG_IMAGE_UNITS.map((unit,index)=><option key={unit} value={unit}>{ar?['قطعة','كرتونة','علبة','عبوة','كيلو','لتر','متر','جرام'][index]:unit}</option>)}</select>:match?.type==='raw'?<select className={cell} value={row.unit} disabled={disabled} onChange={e=>change(row.id,{unit:e.target.value})}><option value="">—</option>{match.units.map(unit=><option key={unit} value={unit}>{unit}</option>)}</select>:<input className={cell} maxLength={50} placeholder="—" value={row.unit} disabled={disabled} onChange={e=>change(row.id,{unit:e.target.value})}/>}</label>
            {profile!=='stock_count'&&<label className="text-xs sm:col-span-3">{profile==='catalog'?tr('سعر البيع','Selling price'):tr('سعر الوحدة','Unit price')}<input type="number" min="0" step="any" className={cell} placeholder="—" value={row.price} disabled={disabled} onChange={e=>change(row.id,{price:e.target.value})}/></label>}
          </div>}
          {creation?.rowId===row.id&&renderCreation()}
        </article>
      })}
    </div>
    {!!excludedSummary&&<p className="text-xs text-ui-muted">{tr('تم استبعاد عناوين وإجماليات واضحة: ','Recognized headers and totals excluded: ')}{excludedSummary}</p>}
    {notice&&<p role="status" className="text-xs">{notice}</p>}
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ui-border pt-2">
      <span className="text-xs text-ui-muted">{tr('المحدد: ','Selected: ')}{included.length} · {tr('ناقص: ','Incomplete: ')}{invalid.length}</span>
      <Button type="button" disabled={disabled||included.length===0||invalid.length>0||!!omitted||!!creation} onClick={commit}>{tr('اعتماد المحدد وإضافته للمسودة فقط','Confirm selected rows to draft only')}</Button>
    </div>
  </section>;
}
