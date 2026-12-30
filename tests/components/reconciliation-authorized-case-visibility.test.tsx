import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({rpc:vi.fn(),show:vi.fn(),role:'cashier',active:true,sessionId:'operator',canManage:true,branch:'branch-a'}));
vi.mock('@/api',()=>({supabase:{rpc:m.rpc,from:()=>{const q={select:()=>q,eq:()=>q,order:()=>Promise.resolve({data:[],error:null})};return q;}},accounting:{}}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en',t:(key:string)=>key})}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:'operator',role:m.role,is_active:m.active},session:{user:{id:m.sessionId}}})}));
vi.mock('@/context/SettingsContext',()=>({useSettings:()=>({effectiveSettings:()=>({currency:'EGP'})})}));
vi.mock('@/lib/useHistoryAccess',()=>({useHistoryAccess:()=>({minIso:null})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>((p:string)=>m.canManage&&p==='accounting.reconciliation.manage')}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:m.show})}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>({actionBranchId:m.branch,scopeKey:m.branch,loading:false,branches:[],organizationBranches:[{id:'branch-a',name:'A'},{id:'branch-b',name:'B'}],selectedBranchIds:[m.branch],selectedBranchSet:new Set([m.branch]),selectOnlyBranch:vi.fn()})}));
vi.mock('@/hooks/usePaginatedRows',()=>({usePaginatedRows:()=>({rows:[],loading:false,error:null,total:0,hasMore:false,loadMore:vi.fn(),loadingMore:false,refresh:vi.fn()})}));
import {ReconciliationPage} from '@/features/accounting/pages/ReconciliationPage';
const page=()=> <MemoryRouter><ReconciliationPage/></MemoryRouter>;
describe('authorized case button is exact native platform/scope availability',()=>{
 beforeEach(()=>{m.rpc.mockReset();m.role='cashier';m.active=true;m.sessionId='operator';m.canManage=true;m.branch='branch-a';});
 it.each(['cashier','owner','branch_manager'])('does not even check availability for %s',async(role)=>{
  m.role=role;render(page());await act(async()=>{});
  expect(m.rpc).not.toHaveBeenCalled();expect(screen.queryByRole('button',{name:'Review authorized test case'})).not.toBeInTheDocument();
 });
 it('does not check for invalid actor session or missing permission',async()=>{
  m.role='super_admin';m.sessionId='other';const v=render(page());await act(async()=>{});expect(m.rpc).not.toHaveBeenCalled();
  m.sessionId='operator';m.canManage=false;v.rerender(page());await act(async()=>{});expect(m.rpc).not.toHaveBeenCalled();
 });
 it('only exposes configured branch and no mutation on opening the modal',async()=>{
  m.role='super_admin';m.rpc.mockResolvedValueOnce({data:true,error:null});const v=render(page());
  const button=await screen.findByRole('button',{name:'Review authorized test case'});
  expect(m.rpc).toHaveBeenCalledExactlyOnceWith('has_authorized_test_sale_case',{p_branch:'branch-a'});
  fireEvent.click(button);expect(await screen.findByRole('dialog')).toBeInTheDocument();expect(m.rpc).toHaveBeenCalledTimes(1);
  m.branch='branch-b';m.rpc.mockResolvedValueOnce({data:false,error:null});v.rerender(page());
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Review authorized test case'})).not.toBeInTheDocument());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(m.rpc).toHaveBeenLastCalledWith('has_authorized_test_sale_case',{p_branch:'branch-b'});
 });
 it('ignores late availability from an obsolete selected branch',async()=>{
  m.role='super_admin';let finish!:(value:unknown)=>void;
  m.rpc.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));const v=render(page());
  await waitFor(()=>expect(m.rpc).toHaveBeenCalledWith('has_authorized_test_sale_case',{p_branch:'branch-a'}));
  m.branch='branch-b';m.rpc.mockResolvedValueOnce({data:false,error:null});v.rerender(page());
  await waitFor(()=>expect(m.rpc).toHaveBeenCalledWith('has_authorized_test_sale_case',{p_branch:'branch-b'}));
  await act(async()=>finish({data:true,error:null}));
  expect(screen.queryByRole('button',{name:'Review authorized test case'})).not.toBeInTheDocument();
 });
});
