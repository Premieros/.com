import { act,fireEvent,render,screen,waitFor } from '@testing-library/react';
import { beforeEach,describe,expect,it,vi } from 'vitest';
import { ErpAgentReadinessPanel } from '@/features/accounting/components/ErpAgentReadinessPanel';

const f=vi.hoisted(()=>({branch:'a',user:'reviewer',session:'reviewer',allowed:true,read:vi.fn()}));
vi.mock('@/api/domains/accounting',()=>({accounting:{getErpAgentReadinessContext:f.read}}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>({actionBranchId:f.branch})}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:f.user},session:{user:{id:f.session}},loading:false})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en'})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>()=>f.allowed}));

const valid=(branch:string,count=47)=>({success:true,branch_id:branch,organization_id:'org',
 read_only:true,agent_execution_enabled:false,journal_lines_with_identity_evidence:count,
 unmapped_journal_lines_at_posting:0,procurement_receipt_discrepancies:0,
 pending_or_failed_domain_events:0,domain_events_created_since_activation:0,
 next_review:'NO_BLOCKING_ISSUES'});
describe('ERP-008 read-only scoped diagnostics',()=>{
 beforeEach(()=>{f.branch='a';f.user='reviewer';f.session='reviewer';f.allowed=true;f.read.mockReset()});
 it('clears old branch metrics immediately and ignores a late response after scope changes',async()=>{
  f.read.mockResolvedValueOnce({data:valid('a')});
  const mounted=render(<ErpAgentReadinessPanel/>);
  expect(await screen.findByText('47')).toBeVisible();
  let resolveOld:(value:unknown)=>void=()=>{};
  let resolveNew:(value:unknown)=>void=()=>{};
  f.read.mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve}));
  fireEvent.click(screen.getByRole('button',{name:'Refresh'}));
  expect(screen.queryByText('47')).not.toBeInTheDocument();
  f.read.mockImplementationOnce(()=>new Promise(resolve=>{resolveNew=resolve}));
  f.branch='b';mounted.rerender(<ErpAgentReadinessPanel/>);
  await act(async()=>{resolveNew({data:valid('b',81)})});
  expect(await screen.findByText('81')).toBeVisible();
  await act(async()=>{resolveOld({data:valid('a',999)})});
  expect(screen.queryByText('999')).not.toBeInTheDocument();
  expect(screen.getByText('81')).toBeVisible();
  f.branch='';mounted.rerender(<ErpAgentReadinessPanel/>);
  expect(screen.queryByText('81')).not.toBeInTheDocument();
  expect(f.read.mock.calls).toEqual([[{p_branch_id:'a'}],[{p_branch_id:'a'}],[{p_branch_id:'b'}]]);
 });
 it.each([
  {branch_id:'wrong'}, {read_only:false}, {agent_execution_enabled:true},
  {journal_lines_with_identity_evidence:undefined}, {journal_lines_with_identity_evidence:-1},
  {pending_or_failed_domain_events:2}, {next_review:'ACCOUNT_MAPPING_REVIEW'}
 ])('rejects invalid or unsafe context %o',async patch=>{
  f.read.mockResolvedValue({data:{...valid('a'),...patch}});
  render(<ErpAgentReadinessPanel/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not verify readiness');
  expect(screen.queryByTestId('erp-readiness-metrics')).not.toBeInTheDocument();
 });
 it('does not show data when the session and profile disagree or permission is lost',async()=>{
  f.read.mockResolvedValue({data:valid('a')});
  const mounted=render(<ErpAgentReadinessPanel/>);
  expect(await screen.findByText('47')).toBeVisible();
  f.session='another';mounted.rerender(<ErpAgentReadinessPanel/>);
  expect(screen.queryByTestId('erp-readiness-metrics')).not.toBeInTheDocument();
  f.user='another';f.allowed=false;mounted.rerender(<ErpAgentReadinessPanel/>);
  expect(f.read).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('erp-readiness-metrics')).not.toBeInTheDocument();
 });
 it('clears metrics on a transport exception rather than displaying zeros or stale success',async()=>{
  f.read.mockRejectedValue(new Error('offline'));
  render(<ErpAgentReadinessPanel/>);
  await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Could not load diagnostics'));
  expect(screen.queryByTestId('erp-readiness-metrics')).not.toBeInTheDocument();
 });
});
