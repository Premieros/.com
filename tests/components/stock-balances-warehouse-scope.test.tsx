import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { StockBalancesPage } from '@/features/inventory/pages/StockBalancesPage';

const m=vi.hoisted(()=>({branch:'a',actor:'actor-a',loading:false,selected:['a'] as string[],read:vi.fn(),branches:[{id:'a',name:'Branch A'},{id:'b',name:'Branch B'}]}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:m.actor,is_active:true},session:{user:{id:m.actor}},loading:false})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en'})}));
vi.mock('@/lib/useBranchFilter',()=>({useBranchFilter:()=>m.branch}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>({selectedBranchIds:m.selected})}));
vi.mock('@/hooks/useBranches',()=>({useBranches:()=>({branches:m.branches,loading:m.loading})}));
vi.mock('@/components/RecordFocus',()=>({RecordFocus:()=>null,useRecordFocus:()=>({id:null,clear:vi.fn()})}));
vi.mock('@/features/inventory/components/InventoryRegisterTools',()=>({useDirectInventoryToolbar:()=>false}));
vi.mock('@/api',()=>({supabase:{from:(table:string)=>{
 const q={select:()=>q,in:(_column:string,ids:string[])=>{branches=ids;return q;},eq:()=>q,order:()=>q,range:()=>m.read(table,branches)};
 let branches:string[]=[];return q;
}}}));
const balance=(branch:string,warehouse:string,name:string,quantity:number)=>({item_type:'raw',item_id:name,item_name:name,branch_id:branch,warehouse_id:warehouse,quantity,unit_cost:5,sale_price:0,cost_source:'published'});
const wh=(branch:string,id:string)=>({id,branch_id:branch,name:id});
const data=(rows:unknown[])=>({data:rows,error:null});
const deferred=()=>{let resolve!:(v:unknown)=>void;const promise=new Promise(yes=>{resolve=yes});return {resolve,promise};};
const view=()=> <MemoryRouter><StockBalancesPage/></MemoryRouter>;
beforeEach(()=>{m.branch='a';m.actor='actor-a';m.branches=[{id:'a',name:'Branch A'},{id:'b',name:'Branch B'}];m.loading=false;m.selected=['a'];m.read.mockReset();});
it('external active branch change retires selected warehouse, shows pending and all new branch balances, and preserves new selection on refresh',async()=>{
 const late=deferred(),lateWh=deferred();let waitB=true;
 m.read.mockImplementation((table:string,ids:string[])=>{
  if(ids[0]==='a')return Promise.resolve(data(table==='warehouses'?[wh('a','Warehouse A')]:[balance('a','Warehouse A','Raw A',3)]));
  if(waitB)return table==='warehouses'?lateWh.promise:late.promise;
  return Promise.resolve(data(table==='warehouses'?[wh('b','Warehouse B1'),wh('b','Warehouse B2')]:[balance('b','Warehouse B1','Raw B1',4),balance('b','Warehouse B2','Raw B2',0)]));
 });
 const ui=render(view());await screen.findByText('Raw A',{exact:true});
 const selector=screen.getByLabelText('Warehouse');
 fireEvent.change(selector,{target:{value:'Warehouse A'}});
 expect(selector).toHaveValue('Warehouse A');
 m.branch='b';m.selected=['b'];ui.rerender(view());
 expect(screen.queryByText('Raw A',{exact:true})).not.toBeInTheDocument();
 expect(screen.getByText('Loading balances...')).toBeVisible();
 expect(screen.queryByText('No matching balances')).not.toBeInTheDocument();
 await act(async()=>{late.resolve(data([balance('b','Warehouse B1','Raw B1',4),balance('b','Warehouse B2','Raw B2',0)]));lateWh.resolve(data([wh('b','Warehouse B1'),wh('b','Warehouse B2')]));});
 await screen.findByText('Raw B1',{exact:true});expect(screen.getByText('Raw B2',{exact:true})).toBeVisible();
 expect(selector).toHaveValue('');
 fireEvent.change(selector,{target:{value:'Warehouse B1'}});
 expect(screen.queryByText('Raw B2',{exact:true})).not.toBeInTheDocument();
 waitB=false;fireEvent.click(screen.getByRole('button',{name:'Refresh'}));
 await screen.findByText('Raw B1',{exact:true});expect(selector).toHaveValue('Warehouse B1');
 expect(screen.queryByText('Raw B2',{exact:true})).not.toBeInTheDocument();
});
it('empty branch scope retires pending read and clears previous loader and warehouse',async()=>{
 const late=deferred(),lateWh=deferred();
 m.read.mockImplementation((table:string)=>table==='warehouses'?lateWh.promise:late.promise);
 const ui=render(view());await waitFor(()=>expect(m.read).toHaveBeenCalledTimes(2));
 m.branch='';m.selected=[];m.branches=[];ui.rerender(view());
 await screen.findByText('No matching balances');expect(screen.queryByText('Loading balances...')).not.toBeInTheDocument();
 await act(async()=>{late.resolve(data([balance('a','Warehouse A','Retired Raw',3)]));lateWh.resolve(data([wh('a','Warehouse A')]));});
 expect(screen.queryByText('Retired Raw')).not.toBeInTheDocument();
 expect(screen.getByLabelText('Warehouse')).toHaveValue('');
});

it('same branch actor change immediately retires prior actor results and scopes the next read',async()=>{
 const nextBalance=deferred(),nextWh=deferred();
 m.read.mockImplementation((table:string)=>m.actor==='actor-a'?Promise.resolve(data(table==='warehouses'?[wh('a','Warehouse A')]:[balance('a','Warehouse A','Previous actor result',3)])):table==='warehouses'?nextWh.promise:nextBalance.promise);
 const ui=render(view());await screen.findByText('Previous actor result',{exact:true});
 fireEvent.change(screen.getByLabelText('Warehouse'),{target:{value:'Warehouse A'}});
 m.actor='actor-b';ui.rerender(view());
 expect(screen.queryByText('Previous actor result',{exact:true})).not.toBeInTheDocument();
 expect(screen.getByText('Loading balances...')).toBeVisible();
 await act(async()=>{nextBalance.resolve(data([balance('a','Warehouse A','Current actor result',5)]));nextWh.resolve(data([wh('a','Warehouse A')]));});
 await screen.findByText('Current actor result',{exact:true});
 expect(screen.getByLabelText('Warehouse')).toHaveValue('');
});
it('manual branch A then fixed B exposes the real B warehouse option, not a stale A filter',async()=>{
 m.branch='';
 m.read.mockImplementation((table:string,ids:string[])=>Promise.resolve(data(table==='warehouses'
   ? ids.map(id=>wh(id,'Warehouse '+id.toUpperCase()))
   : ids.map(id=>balance(id,'Warehouse '+id.toUpperCase(),'Raw '+id.toUpperCase(),4)))));
 const ui=render(view());await screen.findByText('Raw A',{exact:true});
 fireEvent.change(screen.getByLabelText('Branch'),{target:{value:'a'}});
 await waitFor(()=>expect(screen.getByRole('option',{name:'Warehouse A',exact:true})).toBeInTheDocument());
 fireEvent.change(screen.getByLabelText('Warehouse'),{target:{value:'Warehouse A'}});
 m.branch='b';m.selected=['b'];ui.rerender(view());
 await screen.findByText('Raw B',{exact:true});
 expect(screen.getByRole('option',{name:'Warehouse B',exact:true})).toBeInTheDocument();
 expect(screen.queryByRole('option',{name:'Warehouse A',exact:true})).not.toBeInTheDocument();
 fireEvent.change(screen.getByLabelText('Warehouse'),{target:{value:'Warehouse B'}});
 expect(screen.getByLabelText('Warehouse')).toHaveValue('Warehouse B');
 expect(screen.getByText('Raw B',{exact:true})).toBeVisible();
});
