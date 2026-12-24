import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/api';
import { useBranches } from '@/hooks/useBranches';
import { Card } from '@/components/PageHeader';
import { Button } from '@/components/Button';

type Doc = {id:string;title:string;version:number;published:boolean;body?:string};
type Editor = {id:string;title:string;version:number;body:string;publish:boolean};
const fresh=():Editor=>({id:crypto.randomUUID(),title:'',version:0,body:'',publish:false});
const field='w-full min-w-0 rounded-lg border border-ui-border bg-ui-page-alt p-2 text-sm';
async function manage(branch:string,action:string,args:Record<string,unknown>={}){
  const {data,error}=await supabase.rpc('premier_company_knowledge_manage',{p_branch_id:branch,p_action:action,p_args:args});
  if(error||!data?.success||data.branch_id!==branch)throw Error(data?.error==='STALE_DOCUMENT'?'STALE_DOCUMENT':'UNCONFIRMED');
  return data;
}
export function CompanyKnowledgePanel({ar}:{ar:boolean}){
  const {branches}=useBranches();
  const [selected,setSelected]=useState('');
  const branch=branches.find(b=>b.id===selected&&b.is_active);
  return <Card className="min-w-0 space-y-3 p-4">
    <h2 className="font-bold">{ar?'معرفة الشركة للمساعد':'Company knowledge for AI'}</h2>
    <p className="text-sm text-ui-muted">{ar?'نصوص اختيارية خاصة بالفرع، يديرها السوبر أدمن فقط، والنص المنشور متاح لمستخدمي الفرع المصرّح لهم. لا تُرسل مسودة إلى المساعد. لا تضف كلمات مرور أو معلومات شخصية أو سرية.':'Optional branch text, managed only by the super admin; shared text is available to authorized branch users. Drafts never go to the assistant. Do not add passwords, personal or confidential information.'}</p>
    <label className="block text-sm">{ar?'حدد الفرع':'Select branch'}
      <select className={field} value={branch?.id??''} onChange={e=>setSelected(e.target.value)}>
        <option value="">{ar?'اختر الفرع':'Choose branch'}</option>
        {branches.filter(b=>b.is_active).map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </label>
    {branch&&<KnowledgeWorkspace key={branch.id} branch={branch.id} ar={ar}/>}
  </Card>;
}
function KnowledgeWorkspace({branch,ar}:{branch:string;ar:boolean}){
  const [docs,setDocs]=useState<Doc[]|null>(null);
  const [editor,setEditor]=useState<Editor|null>(null);
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    let alive=true;
    setDocs(null);
    void manage(branch,'list').then(d=>{if(alive)setDocs(d.documents);}).catch(()=>{
      if(alive)setNotice(ar?'تعذر تحميل مصادر الفرع. الميزة قد تكون غير مفعّلة.':'Could not load branch sources. The feature may not be active.');
    });
    return()=>{alive=false;};
  },[branch,ar,revision]);
  async function execute(action:string,args:Record<string,unknown>){
    if(lock.current)return;
    lock.current=true;setBusy(true);setNotice('');
    try{
      const data=await manage(branch,action,args);
      if(action==='get'){
        const d=data.document as Doc;
        setEditor({id:d.id,title:d.title,body:d.body??'',version:d.version,publish:false});
      }else{
        setEditor(null);setRevision(x=>x+1);
        setNotice(ar?'تم تأكيد حفظ التغيير.':'Change confirmed.');
      }
    }catch(e){
      setNotice(e instanceof Error&&e.message==='STALE_DOCUMENT'
        ?(ar?'تغيّر المصدر. حدّث القائمة وافتحه مجددًا.':'Source changed. Refresh and reopen it.')
        :(ar?'لم تتأكد النتيجة. حدّث القائمة قبل إعادة المحاولة.':'Result not confirmed. Refresh the list before retrying.'));
    }finally{lock.current=false;setBusy(false);}
  }
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={busy} onClick={()=>{setEditor(null);setNotice('');setRevision(x=>x+1);}}>{ar?'تحديث المصادر':'Refresh sources'}</Button>
      <Button disabled={busy||!docs||docs.length>=24||!!editor} onClick={()=>setEditor(fresh())}>{ar?'مصدر نصي جديد':'New text source'}</Button>
    </div>
    {notice&&<p role="status" className="text-sm">{notice}</p>}
    {docs?.map(d=><div key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ui-border p-2">
      <div className="min-w-0 break-words"><p className="font-medium">{d.title}</p><p className="text-xs text-ui-muted">{ar?'إصدار':'Version'} {d.version} · {d.published?(ar?'منشور للمساعد':'Shared with AI'):(ar?'مسودة':'Draft')}</p></div>
      <div className="flex flex-wrap gap-1">
        <Button variant="secondary" disabled={busy||!!editor} onClick={()=>void execute('get',{id:d.id})}>{ar?'فتح':'Open'}</Button>
        {d.published&&<Button variant="secondary" disabled={busy||!!editor} onClick={()=>void execute('withdraw',{id:d.id,version:d.version})}>{ar?'إيقاف المشاركة':'Stop sharing'}</Button>}
        <Button variant="secondary" disabled={busy||!!editor} onClick={()=>{if(window.confirm(ar?'حذف النص نهائيًا من معرفة الفرع؟':'Permanently remove this text from branch knowledge?'))void execute('delete',{id:d.id,version:d.version});}}>{ar?'حذف المصدر':'Delete source'}</Button>
      </div>
    </div>)}
    {editor&&<form className="space-y-2 rounded-lg border border-ui-border p-3" onSubmit={e=>{e.preventDefault();void execute('save',editor);}}>
      <label className="block text-sm">{ar?'عنوان المصدر':'Source title'}<input required maxLength={160} className={field} value={editor.title} disabled={busy} onChange={e=>setEditor({...editor,title:e.target.value})}/></label>
      <label className="block text-sm">{ar?'نص المصدر':'Source text'}<textarea required maxLength={12000} rows={7} className={field} value={editor.body} disabled={busy} onChange={e=>setEditor({...editor,body:e.target.value})}/></label>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={editor.publish} disabled={busy} onChange={e=>setEditor({...editor,publish:e.target.checked})}/>{ar?'أوافق على مشاركة هذا النص مع أدوات الذكاء الاصطناعي لكل المستخدمين المصرّح لهم في هذا الفرع.':'I explicitly approve sharing this text with all authorized users’ AI tools for this branch.'}</label>
      <div className="flex flex-wrap gap-2"><Button type="submit" disabled={busy||!editor.title.trim()||!editor.body.trim()}>{busy?(ar?'جاري الحفظ…':'Saving…'):(ar?'حفظ المصدر':'Save source')}</Button><Button variant="secondary" type="button" disabled={busy} onClick={()=>setEditor(null)}>{ar?'إلغاء':'Cancel'}</Button></div>
    </form>}
    {docs?.length===0&&<p className="text-sm text-ui-muted">{ar?'لا توجد مصادر.':'No sources.'}</p>}
  </div>;
}
