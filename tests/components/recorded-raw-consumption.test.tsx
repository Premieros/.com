import { act,fireEvent,render,screen,waitFor } from '@testing-library/react';
import { beforeEach,describe,expect,it,vi } from 'vitest';
const state=vi.hoisted(()=>({branch:'a',query:vi.fn(),excel:vi.fn(),permissions:new Set(['reports.view','reports.costing','history.unlimited','reports.export'])}));
vi.mock('@/api',()=>({reporting:{getRecordedRawConsumptionReport:state.query}}));
vi.mock('@/lib/excel',()=>({exportToExcelAdvanced:state.excel}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:'qa'}})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en'})}));
vi.mock('@/context/SettingsContext',()=>({useSettings:()=>({effectiveSettings:()=>({currency:'EGP'})})}));
vi.mock('@/lib/useBranchFilter',()=>({useBranchFilter:()=>state.branch}));
vi.mock('@/hooks/useBranches',()=>({useBranches:()=>({branches:[{id:'a',name:'Pilot Branch'}]})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>(permission:string)=>state.permissions.has(permission)}));
import { RecordedRawConsumptionPage } from '@/features/reporting/pages/RecordedRawConsumptionPage';

const row={raw_material_id:'raw',raw_material_name:'Flour',raw_material_code:'F',unit_name:'kg',consumed_quantity:4,returned_quantity:3,net_quantity:1,consumption_value:22,zero_cost_movements:1};
const value={from:'2026-11-01',to:'2026-11-30',branch_id:'a',history_unlimited:true,pricing_basis:'recorded_ledger',rows:[row],summary:{count:1,total:22,zero_cost_movements:1,fingerprint:'0'.repeat(32)}};
const view=()=> <RecordedRawConsumptionPage initialFrom="2026-11-01" initialTo="2026-11-30" />;
beforeEach(()=>{
 state.branch='a';state.query.mockReset().mockResolvedValue({data:value,error:null});state.excel.mockReset();
 state.permissions=new Set(['reports.view','reports.costing','history.unlimited','reports.export']);
});

describe('Premier recorded raw report and Excel',()=>{
 it('does not fetch until requested, reads period from the link, and exports matching saved numeric rows',async()=>{
  render(view());expect(state.query).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Run report'}));await screen.findByText('Flour');
  expect(state.query).toHaveBeenNthCalledWith(1,{p_branch_id:'a',p_from_date:'2026-11-01',p_to_date:'2026-11-30',p_page:0,p_page_size:100});
  expect(screen.getByText(/Movements recorded at zero cost/)).toBeTruthy();
  expect(screen.getByText('Pilot Branch')).toBeVisible();
  expect(screen.getAllByText('22.00')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button',{name:'Excel'}));await waitFor(()=>expect(state.excel).toHaveBeenCalledOnce());
  expect(state.query).toHaveBeenNthCalledWith(2,{p_branch_id:'a',p_from_date:'2026-11-01',p_to_date:'2026-11-30',p_page:0,p_page_size:1});
  expect(state.excel.mock.calls[0][0]).toMatchObject({subtitle:'Pilot Branch · 2026-11-01 — 2026-11-30 · EGP',totalRow:{Material:'Total','Net recorded cost':22}});
  expect(state.excel.mock.calls[0][0].data).toEqual([{Material:'Flour',Code:'F',Unit:'kg','Issued quantity':4,'Returned and voided quantity':3,'Net quantity':1,'Net recorded cost':22}]);
  state.query.mockResolvedValueOnce({data:{...value,rows:[{...row,raw_material_name:'Different'}],summary:{...value.summary,fingerprint:'1'.repeat(32)}},error:null});
  fireEvent.click(screen.getByRole('button',{name:'Excel'}));await screen.findByRole('alert');expect(state.excel).toHaveBeenCalledOnce();
 });
 it('keeps recorded zero distinct from an unavailable row value', async()=>{
  state.query.mockResolvedValueOnce({data:{...value,rows:[{...row,consumption_value:null}]},error:null});
  render(view());
  const run=screen.getByRole('button',{name:'Run report'});
  fireEvent.click(run);
  await screen.findByRole('alert');
  expect(screen.queryByText('Flour')).not.toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Excel'})).toBeDisabled();
  state.query.mockResolvedValueOnce({data:{...value,rows:[{...row,consumption_value:0}],summary:{...value.summary,total:0}},error:null});
  fireEvent.click(run);
  const flour=await screen.findByText('Flour');
  expect(flour.closest('tr')).toHaveTextContent('0.00');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
 });
 it('will not display a prior branch late response or export it',async()=>{
  let deliver!:(response:unknown)=>void;
  state.query.mockReturnValue(new Promise(resolve=>{deliver=resolve;}));
  const tree=render(view());fireEvent.click(screen.getByRole('button',{name:'Run report'}));
  state.branch='b';tree.rerender(view());
  await act(async()=>deliver({data:value,error:null}));
  expect(screen.queryByText('Flour')).toBeNull();expect(screen.getByRole('button',{name:'Excel'})).toBeDisabled();
 });
 it('fails closed without costing permission and does not read the ledger',()=>{
  state.permissions.delete('reports.costing');render(view());
  expect(screen.getByRole('alert')).toHaveTextContent('permissions');expect(state.query).not.toHaveBeenCalled();
 });
});
