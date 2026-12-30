import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeImageReviewRows, type ImageCatalogItem, type ImageReviewRow } from '@/lib/ocr/imageReviewModel';
import { parseImageReviewRows } from '@/lib/ocr/imageReviewRows';

const m=vi.hoisted(()=>({
 scope:'a', multipleWarehouses:false, actor:'first', allowCreate:true, sessions:{first:{user:{id:'first'}},second:{user:{id:'second'}}}, large:false, failRaw:false, waitA:false, resolveA:null as ((rows:unknown)=>void)|null,
 reads:vi.fn(),show:vi.fn(),create:vi.fn(),apply:vi.fn(),submit:vi.fn(),approve:vi.fn(),reload:vi.fn(),
 snapshot:vi.fn(),exportExcel:vi.fn(),importExcel:vi.fn(),imageCallbacks:vi.fn(),
}));
vi.mock('@/api',()=>{
 const raw=(id:string,name:string,branch_id:string,is_active=true,unit=true)=>({id,name,code:id,branch_id,is_active,
   unit_id:unit?'kg-unit':null,unit:unit?{name:'Kilogram',symbol:'kg'}:null});
 function fixtures(table:string){
   if(table==='branches')return [{id:'a',name:'Branch A',is_active:true},{id:'b',name:'Branch B',is_active:true}];
   if(table==='warehouses')return [
     {id:'wa',branch_id:'a',name:'Real A warehouse',is_active:true,is_default:false},
     {id:'inactive',branch_id:'a',name:'Inactive warehouse',is_active:false,is_default:true},
     {id:'wb',branch_id:'b',name:'Foreign B warehouse',is_active:true,is_default:true},
     ...(m.multipleWarehouses?[{id:'wb-other',branch_id:'b',name:'Second B warehouse',is_active:true,is_default:false}]:[]),
   ];
   if(table==='products')return [];
   if(table==='raw_materials')return [
     raw('zero-a','Zero material','a'),raw('legacy-a','No known unit','a',true,false),raw('unused-a','No warehouse balance','a'),
     ...(m.large?Array.from({length:500},(_,i)=>raw('large-'+i,'Material '+i,'a')):[]),
     raw('foreign-b','Foreign raw B','b'),raw('inactive-a','Inactive raw','a',false),
   ];
   return [];
 }
 function from(table:string){
   let scopeColumn='',ids:string[]=[],active=false;
   const builder={
     select:()=>builder,
     in:(column:string,values:string[])=>{scopeColumn=column;ids=values;return builder;},
     eq:(column:string,value:unknown)=>{if(column==='is_active')active=value===true;return builder;},
     order:()=>builder,
     range:(from:number,to:number)=>{
       m.reads(table,scopeColumn,ids,from,to);
       const rows=fixtures(table).filter(row=>(!ids.length||ids.includes(String((row as Record<string,unknown>)[scopeColumn])))&&(!active||row.is_active===true)).slice(from,to+1);
       if(table==='raw_materials'&&m.failRaw)return Promise.resolve({data:null,error:{message:'fixture read failed'}});
       if(table==='raw_materials'&&m.waitA&&ids.includes('a'))return new Promise(resolve=>{m.resolveA=()=>resolve({data:rows,error:null});});
       return Promise.resolve({data:rows,error:null});
     },
   };
   return builder;
 }
 return {supabase:{from},inventory:{createStockCount:m.create,applyStockCount:m.apply,submitStockCount:m.submit,approveStockCount:m.approve}};
});
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'ar',t:(key:string)=>key})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:m.show})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>((key:string)=>(key==='inventory.count.create'&&m.allowCreate)||key==='inventory.view')}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:m.actor},session:m.sessions[m.actor as 'first'|'second']})}));
vi.mock('@/lib/branchScope',()=>{
 const branches=[{id:'a',name:'Branch A'},{id:'b',name:'Branch B'}];
 const scopes={a:{selectedBranchIds:['a'],selectedBranchSet:new Set(['a'])},b:{selectedBranchIds:['b'],selectedBranchSet:new Set(['b'])},all:{selectedBranchIds:['a','b'],selectedBranchSet:new Set(['a','b'])}};
 return {useBranchScope:()=>({branches,...scopes[m.scope as 'a'|'b'|'all'],scopeKey:m.scope,actionBranchId:m.scope==='all'?'a':m.scope,loading:false})};
});
vi.mock('@/lib/useHistoryAccess',()=>({useHistoryAccess:()=>({minIso:null})}));
vi.mock('@/hooks/useQuickCreateIntent',()=>({useQuickCreateIntent:()=>{}}));
vi.mock('@/hooks/usePaginatedRows',()=>({usePaginatedRows:()=>({rows:[],loading:false,error:null,total:0,hasMore:false,refresh:m.reload})}));
vi.mock('@/hooks/useMovementActors',()=>({useMovementActors:()=>({column:(key:string,title:string)=>({key,header:title,render:()=>'-'})})}));
vi.mock('@/lib/audit',()=>({logAudit:async()=>{}}));
vi.mock('@/components/ocr/ImageReviewDialog',()=>({ImageReviewDialog:(props:{onCommitRows:(rows:ImageReviewRow[])=>boolean;catalog:ImageCatalogItem[]})=>{m.imageCallbacks(props);return null;}}));
vi.mock('@/lib/excel',()=>({exportToExcelAdvanced:m.exportExcel,importFromExcel:m.importExcel}));
vi.mock('@/features/inventory/services/stockCountExcelSnapshot',()=>({loadStockCountExcelSnapshot:m.snapshot}));
import { StockCountsPage } from '@/features/inventory/pages/StockCountsPage';

async function openCount(){
 const button=screen.getByRole('button',{name:'newStockCount'});
 await waitFor(()=>expect(button).toBeEnabled());
 fireEvent.click(button);
 return within(await screen.findByRole('dialog'));
}
beforeEach(()=>{
 vi.clearAllMocks();m.scope='a';m.multipleWarehouses=false;m.actor='first';m.allowCreate=true;m.snapshot.mockReset();m.exportExcel.mockReset();m.importExcel.mockReset();m.large=false;m.failRaw=false;m.waitA=false;m.resolveA=null;
 m.create.mockResolvedValue({data:{success:true,stock_count_id:'draft-count'},error:null});
});
describe('actual stock count branch and warehouse draft scope',()=>{
 it('loads all paginated active branch raw options without phantom/inactive/foreign warehouses',async()=>{
   m.large=true;render(<StockCountsPage/>);
   const dialog=await openCount();
   const warehouse=dialog.getByLabelText('warehouse');
   expect(warehouse).toHaveValue('wa');
   expect(within(warehouse).getAllByRole('option').map(o=>(o as HTMLOptionElement).value)).toEqual(['wa']);
   const material=dialog.getByLabelText('الخامة');
   expect(within(material).getByRole('option',{name:/No warehouse balance/})).toBeInTheDocument();
   expect(within(material).getByRole('option',{name:/No known unit.*وحدة غير محددة/})).toBeInTheDocument();
   expect(within(material).getByRole('option',{name:/Material 499/})).toBeInTheDocument();
   expect(within(material).queryByRole('option',{name:/Foreign raw B|Inactive raw/})).not.toBeInTheDocument();
   expect(m.reads).toHaveBeenCalledWith('raw_materials','branch_id',['a'],0,499);
   expect(m.reads).toHaveBeenCalledWith('raw_materials','branch_id',['a'],500,999);
   expect(m.create).not.toHaveBeenCalled();
 });
 it('full count shows every active material with explicit blank quantity; only explicit save creates a draft',async()=>{
   render(<StockCountsPage/>);
   const dialog=await openCount();
   fireEvent.change(dialog.getByLabelText('countType'),{target:{value:'full'}});
   await waitFor(()=>expect(dialog.getAllByPlaceholderText('0')).toHaveLength(3));
   const qty=dialog.getAllByPlaceholderText('0');
   for(const input of qty)expect(input).toHaveValue(null);
   expect(dialog.getByTestId('stock-count-raw-coverage')).toHaveTextContent('3');
   expect(dialog.getAllByTestId('stock-count-full-material')).toHaveLength(3);
   expect(dialog.getByText(/1 خامات بلا وحدة قياس محددة/)).toBeInTheDocument();
   fireEvent.click(dialog.getByRole('button',{name:'save'}));
   expect(m.create).not.toHaveBeenCalled();
   expect(m.show).toHaveBeenCalledWith(expect.stringContaining('كمية جرد'),'error');
   fireEvent.change(qty[0],{target:{value:'0'}});
   fireEvent.change(qty[1],{target:{value:'2'}});
   fireEvent.change(qty[2],{target:{value:'3'}});
   fireEvent.click(dialog.getByRole('button',{name:'save'}));
   await waitFor(()=>expect(m.create).toHaveBeenCalledOnce());
   expect(m.create).toHaveBeenCalledWith(expect.objectContaining({p_branch_id:'a',p_warehouse_id:'wa',p_count_type:'full',p_items:[
    {product_id:null,raw_material_id:'zero-a',counted_quantity:0,reason:null},
    {product_id:null,raw_material_id:'legacy-a',counted_quantity:2,reason:null},
    {product_id:null,raw_material_id:'unused-a',counted_quantity:3,reason:null},
   ]}));
   expect(m.apply).not.toHaveBeenCalled();expect(m.submit).not.toHaveBeenCalled();expect(m.approve).not.toHaveBeenCalled();
 });
 it('does not open a partial metadata result after a read failure; retry loads the complete current branch',async()=>{
   m.failRaw=true;render(<StockCountsPage/>);
   await waitFor(()=>expect(screen.getByTestId('stock-count-meta-status')).toHaveTextContent('تعذر تحميل جميع بيانات الجرد'));
   expect(screen.getByRole('button',{name:'newStockCount'})).toBeDisabled();
   m.failRaw=false;fireEvent.click(screen.getByRole('button',{name:'إعادة المحاولة'}));
   const dialog=await openCount();
   expect(dialog.getByLabelText('warehouse')).toHaveValue('wa');
   expect(m.create).not.toHaveBeenCalled();
 });
 it('ignores a delayed previous branch metadata read after switching authorized scope',async()=>{
   m.waitA=true;
   const view=render(<StockCountsPage/>);
   await waitFor(()=>expect(m.resolveA).toBeTypeOf('function'));
   const finish=m.resolveA!;
   m.waitA=false;m.scope='b';view.rerender(<StockCountsPage/>);
   const dialog=await openCount();
   expect(dialog.getByLabelText('warehouse')).toHaveValue('wb');
   await act(async()=>{finish(null);});
   const material=dialog.getByLabelText('الخامة');
   expect(within(material).getByRole('option',{name:/Foreign raw B/})).toBeInTheDocument();
   expect(within(material).queryByRole('option',{name:/Zero material|No known unit/})).not.toBeInTheDocument();
   expect(m.create).not.toHaveBeenCalled();
 });

 it('discards pending Excel export when create permission is revoked, then accepts a new authorized export',async()=>{
   let finish!:(value:Record<string,number>)=>void;
   m.snapshot.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
   const view=render(<StockCountsPage/>);
   const dialog=await openCount();
   fireEvent.click(dialog.getByRole('button',{name:'تنزيل نموذج الجرد Excel'}));
   expect(m.snapshot).toHaveBeenCalledWith('a','wa');
   m.allowCreate=false;view.rerender(<StockCountsPage/>);
   await act(async()=>{finish({'zero-a':9});});
   expect(m.exportExcel).not.toHaveBeenCalled();
   m.allowCreate=true;view.rerender(<StockCountsPage/>);
   m.snapshot.mockResolvedValueOnce({'zero-a':1});
   fireEvent.click(dialog.getByRole('button',{name:'تنزيل نموذج الجرد Excel'}));
   await waitFor(()=>expect(m.exportExcel).toHaveBeenCalledOnce());
   expect(m.create).not.toHaveBeenCalled();
 });
 it('guards final workbook download if authorization changes after the snapshot',async()=>{
   let guard!:(()=>boolean);
   let finish!:()=>void;
   m.snapshot.mockResolvedValueOnce({'zero-a':9});
   m.exportExcel.mockImplementationOnce((_options:unknown,isCurrent:()=>boolean)=>{guard=isCurrent;return new Promise<void>(resolve=>{finish=resolve;});});
   const view=render(<StockCountsPage/>);const dialog=await openCount();
   fireEvent.click(dialog.getByRole('button',{name:'تنزيل نموذج الجرد Excel'}));
   await waitFor(()=>expect(guard).toBeTypeOf('function'));
   expect(guard()).toBe(true);
   m.actor='second';view.rerender(<StockCountsPage/>);
   expect(guard()).toBe(false);
   await act(async()=>{finish();});
   expect(m.create).not.toHaveBeenCalled();
 });
 it('ignores an old Excel import after closing and reopening the same branch and warehouse',async()=>{
   const file=new File(['fixture'],'count.xlsx');
   const rows=[{'Branch ID (do not edit)':'a','Warehouse ID (do not edit)':'wa','Raw Material ID (do not edit)':'zero-a','Counted Quantity':8}];
   let finish!:(value:typeof rows)=>void;
   m.importExcel.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
   render(<StockCountsPage/>);
   const old=await openCount();
   fireEvent.change(old.getByTestId('stock-count-excel-input'),{target:{files:[file]}});
   expect(m.importExcel).toHaveBeenCalledOnce();
   fireEvent.click(old.getByRole('button',{name:'cancel'}));
   const dialog=await openCount();
   await act(async()=>{finish(rows);});
   expect(dialog.getByPlaceholderText('0')).toHaveValue(null);
   expect(dialog.getByLabelText('الخامة')).toHaveValue('');
   m.importExcel.mockResolvedValueOnce(rows);
   fireEvent.change(dialog.getByTestId('stock-count-excel-input'),{target:{files:[file]}});
   await waitFor(()=>expect(dialog.getByPlaceholderText('0')).toHaveValue(8));
   expect(dialog.getByLabelText('الخامة')).toHaveValue('zero-a');
   expect(m.create).not.toHaveBeenCalled();
 });
 it('rejects stale image callback after same-scope reopen, but current reviewed full-count image fills blank only',async()=>{
   render(<StockCountsPage/>);
   const old=await openCount();
   const prior=m.imageCallbacks.mock.lastCall![0] as {onCommitRows:(rows:ImageReviewRow[])=>boolean;catalog:ImageCatalogItem[]};
   const rows=makeImageReviewRows(parseImageReviewRows('Zero material 2 kg','stock_count').rows,prior.catalog).map(row=>({...row,matchKey:'raw:zero-a',included:true,quantity:'2',unit:'kg'}));
   expect(rows).toHaveLength(1);
   expect(prior.catalog.some(item=>item.key==='raw:zero-a'&&item.units.includes('kg'))).toBe(true);
   fireEvent.click(old.getByRole('button',{name:'cancel'}));
   const dialog=await openCount();
   await act(async()=>{expect(prior.onCommitRows(rows)).toBe(false);});
   expect(dialog.getByPlaceholderText('0')).toHaveValue(null);
   fireEvent.change(dialog.getByLabelText('countType'),{target:{value:'full'}});
   await waitFor(()=>expect(dialog.getAllByPlaceholderText('0')).toHaveLength(3));
   const latest=m.imageCallbacks.mock.lastCall![0] as typeof prior;
   await act(async()=>{expect(latest.onCommitRows(rows)).toBe(true);});
   expect(dialog.getAllByPlaceholderText('0').map(input=>(input as HTMLInputElement).value)).toEqual(['2','','']);
   await act(async()=>{expect(latest.onCommitRows(rows)).toBe(false);});
   expect(dialog.getAllByPlaceholderText('0').map(input=>(input as HTMLInputElement).value)).toEqual(['2','','']);
   expect(m.create).not.toHaveBeenCalled();expect(m.apply).not.toHaveBeenCalled();
 });

 it('keeps the actual branch and warehouse selectors reachable and clears quantities when switching real authorized scope',async()=>{
   m.scope='all';m.multipleWarehouses=true;
   render(<StockCountsPage/>);
   const dialog=await openCount();
   expect(dialog.getByLabelText('branch')).toHaveValue('a');
   expect(dialog.getByLabelText('warehouse')).toHaveValue('wa');
   fireEvent.change(dialog.getByLabelText('الخامة'),{target:{value:'zero-a'}});
   fireEvent.change(dialog.getByPlaceholderText('0'),{target:{value:'5'}});
   fireEvent.change(dialog.getByLabelText('branch'),{target:{value:'b'}});
   expect(dialog.getByLabelText('branch')).toHaveValue('b');
   const warehouse=dialog.getByLabelText('warehouse');
   expect(warehouse).toHaveValue('wb');
   expect(within(warehouse).getAllByRole('option').map(o=>(o as HTMLOptionElement).value)).toEqual(['wb','wb-other']);
   expect(dialog.getByLabelText('الخامة')).toHaveValue('');
   expect(dialog.getByPlaceholderText('0')).toHaveValue(null);
   fireEvent.change(dialog.getByLabelText('الخامة'),{target:{value:'foreign-b'}});
   fireEvent.change(dialog.getByPlaceholderText('0'),{target:{value:'4'}});
   fireEvent.change(warehouse,{target:{value:'wb-other'}});
   expect(warehouse).toHaveValue('wb-other');
   expect(dialog.getByLabelText('الخامة')).toHaveValue('');
   expect(dialog.getByPlaceholderText('0')).toHaveValue(null);
   expect(m.create).not.toHaveBeenCalled();
 });
});
