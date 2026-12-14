import { useEffect,useState,useCallback,useRef } from 'react';
import { inventory,supabase } from '@/api';
import { useLanguage } from '@/context/LanguageContext';

type Option={id:string;name:string};
type Order={id:string;order_number:string;product_name:string;planned_quantity:number;actual_quantity:number|null;total_cost:number;phase:string;status:string};
type Waste={raw_material_id:string;quantity:number;reason:string};

export function CartonProductionPanel({branch}:{branch:string}) {
 const {lang}=useLanguage();
 const ar=lang==='ar';
 const tr=(a:string,e:string)=>ar?a:e;
 const [products,setProducts]=useState<Option[]>([]);
 const [warehouses,setWarehouses]=useState<Option[]>([]);
 const [materials,setMaterials]=useState<Option[]>([]);
 const [orders,setOrders]=useState<Order[]>([]);
 const [product,setProduct]=useState('');
 const [warehouse,setWarehouse]=useState('');
 const [quantity,setQuantity]=useState('1');
 const [selected,setSelected]=useState('');
 const [output,setOutput]=useState('');
 const [raw,setRaw]=useState('');
 const [wasteQty,setWasteQty]=useState('');
 const [reason,setReason]=useState('');
 const [waste,setWaste]=useState<Waste[]>([]);
 const [busy,setBusy]=useState(false);
 const busyRef=useRef(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const loaded=useRef(true);
 const active=orders.find(order=>order.id===selected&&order.status!=='completed');
 const loadOrders=useCallback(async()=>{
  const q=await inventory.manageCartonProduction({p_branch_id:branch,p_action:'list'});
  if(q.error||q.data?.success!==true||!Array.isArray(q.data.orders)) throw new Error(q.error?.message||'ORDER_LIST_UNAVAILABLE');
  if(loaded.current)setOrders(q.data.orders as Order[]);
 },[branch]);
 useEffect(()=>{
  loaded.current=true;
  let cancelled=false;
  void Promise.all([
   supabase.from('products').select('id,name').eq('branch_id',branch).eq('is_active',true).order('name'),
   supabase.from('warehouses').select('id,name').eq('branch_id',branch).eq('is_active',true).order('name'),
   supabase.from('raw_materials').select('id,name').eq('branch_id',branch).eq('is_active',true).order('name'),
   loadOrders(),
  ]).then(([p,w,m])=>{
   if(cancelled)return;
   if(p.error||w.error||m.error)throw new Error('CARTON_CATALOG_UNAVAILABLE');
   setProducts(p.data||[]);setWarehouses(w.data||[]);setMaterials(m.data||[]);
  }).catch(()=>{if(!cancelled)setError(ar?'تعذر تحميل بيانات أوامر الكراتين.':'Could not load carton production data.');});
  return()=>{cancelled=true;loaded.current=false;};
 },[ar,branch,loadOrders]);

 async function act(action:Parameters<typeof inventory.manageCartonProduction>[0]['p_action'],args:Partial<Parameters<typeof inventory.manageCartonProduction>[0]>) {
  if(busyRef.current)return;
  busyRef.current=true;setBusy(true);setError('');setNotice('');
  try {
   const q=await inventory.manageCartonProduction({p_branch_id:branch,p_action:action,...args});
   if(q.error||q.data?.success!==true)throw new Error(q.error?.message||'CARTON_NOT_SAVED');
   if(!loaded.current)return;
   if(action==='complete'){setSelected('');setWaste([]);}
   setNotice(action==='complete'?tr('تم ترحيل الإنتاج.','Production posted.'):tr('تم حفظ أمر الإنتاج.','Order saved.'));
   try { await loadOrders(); } catch { setError(tr('تم الحفظ؛ تعذر تحديث القائمة.','Saved; could not refresh the list.')); }
  } catch(err) {
   if(loaded.current)setError(err instanceof Error&&err.message.includes('INSUFFICIENT_RAW')
    ?tr('الخامات غير كافية. لم يتم الترحيل.','Insufficient raw materials. Nothing was posted.')
    :tr('تعذر الحفظ. راجع حالة الأمر والقيم ثم أعد المحاولة.','Could not save. Check the order status and inputs, then try again.'));
  } finally {busyRef.current=false;if(loaded.current)setBusy(false);}
 }
 function addWaste(){
  const q=Number(wasteQty);
  if(!raw||!reason.trim()||!Number.isFinite(q)||q<=0||waste.length>=50)return;
  setWaste(prev=>[...prev,{raw_material_id:raw,quantity:q,reason:reason.trim()}]);
  setRaw('');setWasteQty('');setReason('');
 }
 const labels:Record<string,string>={planned:tr('مخطط','Planned'),printed:tr('تمت الطباعة','Printed'),cut:tr('تم القص','Cut'),completed:tr('مرحل','Posted'),cancelled:tr('ملغي','Cancelled')};
 return <section aria-label={tr('أوامر تصنيع الكراتين','Carton production orders')} className="space-y-4 rounded-2xl border border-ui-border bg-ui-surface p-4">
  <h2 className="text-base font-bold">{tr('أوامر تصنيع الكراتين','Carton production orders')}</h2>
  <p className="text-sm text-ui-muted">{tr('تُحفظ الوصفة عند إنشاء الأمر. سجّل اكتمال الطباعة ثم القص. المخزون والتكلفة يتحدثان عند ترحيل الناتج الفعلي فقط.','The recipe is frozen on creation. Record printing, then cutting. Stock and cost update only when actual output is posted.')}</p>
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
  <form onSubmit={e=>{e.preventDefault();void act('create',{p_product_id:product,p_warehouse_id:warehouse,p_quantity:Number(quantity)});}} className="flex flex-wrap items-end gap-3">
   <label>{tr('المنتج','Product')}<select required value={product} onChange={e=>setProduct(e.target.value)}><option value="">—</option>{products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
   <label>{tr('المخزن','Warehouse')}<select required value={warehouse} onChange={e=>setWarehouse(e.target.value)}><option value="">—</option>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
   <label>{tr('الكمية المخططة','Planned quantity')}<input required type="number" value={quantity} min="0.0001" step="0.0001" onChange={e=>setQuantity(e.target.value)}/></label>
   <button type="submit" disabled={busy}>{tr('إنشاء أمر تصنيع','Create production order')}</button>
  </form>
  <ul className="space-y-2">{orders.map(o=><li key={o.id} className="flex flex-wrap gap-3 rounded border border-ui-border p-2">
   <strong>{o.order_number}</strong><span>{o.product_name}</span><span>{labels[o.status==='cancelled'?'cancelled':o.phase]||o.phase}</span>
   <span>{tr('المخطط','Planned')}: {o.planned_quantity}</span>
   {o.status==='completed'&&<><span>{tr('الناتج','Output')}: {o.actual_quantity}</span><span>{tr('التكلفة','Cost')}: {o.total_cost}</span></>}
   {o.status!=='cancelled'&&o.status!=='completed'&&o.phase==='planned'&&<button disabled={busy} onClick={()=>void act('print',{p_order_id:o.id})}>{tr('تسجيل اكتمال الطباعة','Mark printing complete')}</button>}
   {o.status!=='cancelled'&&o.status!=='completed'&&o.phase==='printed'&&<button disabled={busy} onClick={()=>void act('cut',{p_order_id:o.id})}>{tr('تسجيل اكتمال القص','Mark cutting complete')}</button>}
   {o.status!=='cancelled'&&o.status!=='completed'&&o.phase==='cut'&&<button disabled={busy} onClick={()=>{setSelected(o.id);setOutput(String(o.planned_quantity));setWaste([]);setRaw('');setWasteQty('');setReason('');}}>{tr('تسجيل الناتج والهالك','Record output and waste')}</button>}
  </li>)}</ul>
  {active&&<form className="space-y-2 rounded border border-ui-border p-3" onSubmit={e=>{e.preventDefault();void act('complete',{p_order_id:active.id,p_quantity:Number(output),p_waste:waste});}}>
   <h3>{active.order_number}</h3>
   <label>{tr('الناتج الصالح الفعلي','Actual good output')}<input type="number" required min="0.0001" step="0.0001" value={output} onChange={e=>setOutput(e.target.value)}/></label>
   <p>{tr('الهالك الإضافي من الخام (اختياري). الوصفة المجمدة تُحتسب على الكمية المخططة.','Additional raw waste (optional). The frozen recipe uses the planned quantity.')}</p>
   <label>{tr('الخامة','Material')}<select value={raw} onChange={e=>setRaw(e.target.value)}><option value="">—</option>{materials.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
   <label>{tr('كمية الهالك','Waste quantity')}<input value={wasteQty} type="number" min="0.0001" step="0.0001" onChange={e=>setWasteQty(e.target.value)}/></label>
   <label>{tr('سبب الهالك','Waste reason')}<input value={reason} maxLength={240} onChange={e=>setReason(e.target.value)}/></label>
   <button type="button" disabled={busy||!raw||!reason.trim()||!(Number(wasteQty)>0)||waste.length>=50} onClick={addWaste}>{tr('إضافة هالك','Add waste')}</button>
   <ul>{waste.map((w,i)=><li key={i}>{materials.find(m=>m.id===w.raw_material_id)?.name} · {w.quantity} · {w.reason} <button type="button" disabled={busy} onClick={()=>setWaste(v=>v.filter((_,index)=>i!==index))}>{tr('إزالة','Remove')}</button></li>)}</ul>
   <button type="submit" disabled={busy||!!raw||!!wasteQty||!!reason}>{tr('ترحيل الناتج الفعلي','Post actual output')}</button>
  </form>}
 </section>;
}
