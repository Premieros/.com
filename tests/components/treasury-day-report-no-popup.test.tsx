// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PropsWithChildren, ReactNode, ButtonHTMLAttributes } from 'react';
import { TreasuryPage } from '@/features/accounting/pages/TreasuryPage';
import { setActiveBranchId } from '@/lib/activeBranch';
import { formatCurrency } from '@/lib/format';

const m=vi.hoisted(()=>({
 actor:'u1', selected:['a'], canView:true, canReport:true, canDayClose:false, invalidSecond:false, sessions:{u1:{user:{id:'u1'},access_token:'synthetic-u1'},u2:{user:{id:'u2'},access_token:'synthetic-u2'}},
 day:vi.fn(), rawCost:vi.fn(), show:vi.fn(), authEvent:vi.fn(), native:vi.fn(), cloud:vi.fn(), write:vi.fn(), audit:vi.fn(), reload:vi.fn(),
 currencies:{a:'EGP',b:'USD'} as Record<string,string>,
}));
const branches=[{id:'a',name:'Branch A'},{id:'b',name:'Branch B'}];
const date='2026-12-20', secondDate='2026-12-21';
const closeRow=(branch:string,day:string)=>({daily_close_id:m.invalidSecond&&day===secondDate?'':branch+'-'+day,business_date:day,closed_at:day+'T22:00:00Z',
 net_sales:100,credit_sales:0,expenses:10,cash_purchases:5,cash_sales:85,bank_sales:0,total_balance_after_close:85,is_latest:day===secondDate});
const account=(branch:string)=>({id:branch+'-cash',scope:'branch',kind:'cash',branch_id:branch,account_type:'cash',balance:85,account_name:'Cash '+branch});
const report=(branch:string,day:string,amount=123.45)=>({
 success:true,branch_id:branch,branch_name:branch==='a'?'Branch A snapshot':'Branch B snapshot',business_date:day,daily_close_status:'closed',
 snapshot:true,historical_reconciled:false,business_day_mode:'fixed_time',window_start:day+'T00:00:00Z',window_end:day+'T22:00:00Z',
 gross_sales:amount,net_sales:amount,cash_sales:amount,expenses:10,cash_purchases:5,net_after_expenses:amount-10,
 net_after_expenses_and_cash_purchases:amount-15,cash_expenses:10,cash_after_outflows:amount-15,invoice_count:1,shift_count:1,
 payment_methods:[],shifts:[],sales_details:[],expense_details:[],cash_purchase_details:[],users:[],
});
vi.mock('@/api',()=>({
 supabase:{rpc:m.day,auth:{onAuthStateChange:(cb:unknown)=>{m.authEvent(cb);return {data:{subscription:{unsubscribe:vi.fn()}}};}}},
 costing:{getRawConsumptionCostBreakdown:m.rawCost},
 accounting:{
  getAccessibleTreasuryAccounts:async(p:{p_branch_id:string})=>({data:[account(p.p_branch_id)],error:null}),
  getBranchTreasuryDayCloseReconciliation:async(p:{p_branch_id:string})=>({data:{success:true,rows:[closeRow(p.p_branch_id,secondDate),closeRow(p.p_branch_id,date)]},error:null}),
  processTreasuryDeposit:m.write,processTreasuryWithdrawal:m.write,processTreasuryTransfer:m.write,
 },
}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:m.actor,role:'accountant',is_active:true},session:m.sessions[m.actor as 'u1'|'u2'],loading:false})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en',t:(key:string)=>key})}));
vi.mock('@/context/SettingsContext',()=>({useSettings:()=>({effectiveSettings:(id:string)=>({currency:m.currencies[id]})})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:m.show})}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>({selectedBranchIds:m.selected,selectedBranchSet:new Set(m.selected),scopeKey:m.selected.join(','),actionBranchId:m.selected[0],isAggregate:m.selected.length>1,loading:false,organizationBranches:branches,branches})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>((p:string)=>(p==='accounts.view'&&m.canView)||(p==='shifts.report.shift'&&m.canReport)||(p==='shifts.day_close'&&m.canDayClose))}));
vi.mock('@/lib/useHistoryAccess',()=>({useHistoryAccess:()=>({minIso:undefined})}));
vi.mock('@/hooks/usePaginatedRows',()=>({usePaginatedRows:()=>({rows:[],loading:false,error:null,refresh:m.reload})}));
vi.mock('@/hooks/useMovementActors',()=>({useMovementActors:()=>({column:()=>({key:'created_by'})})}));
vi.mock('@/components/design/renderPremierDesktopTable',()=>({renderPremierDesktopTable:()=>null}));
vi.mock('@/lib/audit',()=>({logAudit:m.audit}));
vi.mock('@/features/pos/services/cloudPrint',()=>({enqueueCloudReportPrint:m.cloud}));
vi.mock('@/features/pos/services/printMode',()=>({isCloudPrintConfiguredForBranch:()=>false}));
vi.mock('@/features/pos/services/portablePrint',()=>({portableBridge:()=>undefined,printPortableDocument:m.native}));
vi.mock('@/components/design',()=>({DesignSurface:({children}:PropsWithChildren)=><section>{children}</section>,DesignPanel:({children}:PropsWithChildren)=><div>{children}</div>,DesignPageHeader:({primaryAction}:{primaryAction:ReactNode})=><header>{primaryAction}</header>,DesignPagination:()=>null}));
vi.mock('@/components/PageHeader',()=>({StatCard:({title,value}:{title:string;value:string})=><div>{title}: {value}</div>}));
vi.mock('@/components/Button',()=>({Button:({children,onClick,disabled}:ButtonHTMLAttributes<HTMLButtonElement>)=><button onClick={onClick} disabled={disabled}>{children}</button>}));
vi.mock('@/components/Modal',()=>({Modal:({open,children}:{open:boolean;children:ReactNode})=>open?<div role="dialog">{children}</div>:null}));
type Row=Record<string,ReactNode>;type Column={key:string;render?:(row:Row)=>ReactNode};
vi.mock('@/components/DataTable',()=>({DataTable:({data,columns}:{data:Row[];columns:Column[]})=><table><tbody>{data.map((row,i)=><tr key={i}>{columns.map(c=><td key={c.key} data-column={c.key}>{c.render?c.render(row):row[c.key]}</td>)}</tr>)}</tbody></table>}));

beforeEach(()=>{
 vi.resetAllMocks();m.actor='u1';m.selected=['a'];m.canView=true;m.canReport=true;m.canDayClose=false;m.invalidSecond=false;m.currencies={a:'EGP',b:'USD'};
 setActiveBranchId('a');
 m.day.mockImplementation(async (name:string,p:{p_branch_id:string;p_day:string})=>{expect(name).toBe('get_day_closing_report');return {data:report(p.p_branch_id,p.p_day),error:null};});
 m.rawCost.mockResolvedValue({data:[],error:null});
 vi.spyOn(window,'open').mockReturnValue(null);
});
afterEach(()=>{cleanup();const overlay=document.querySelector('[data-shift-print-preview]');if(overlay)fireEvent.click(overlay.querySelector('button')!);vi.restoreAllMocks();});
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes;});return {promise,resolve};}
async function dayButton(day:string,branchName?:string){
 await screen.findAllByText(day);
 const rows=screen.getAllByRole('row').filter(row=>within(row).queryByText(day)&&(!branchName||within(row).queryByText(branchName)));
 return within(rows[0]).getByRole('button',{name:'Day report'});
}
const preview=()=>screen.findByRole('dialog',{name:'Closing report preview'});
const noWrites=()=>{expect(m.write).not.toHaveBeenCalled();expect(m.audit).not.toHaveBeenCalled();expect(m.native).not.toHaveBeenCalled();expect(m.cloud).not.toHaveBeenCalled();};

describe('Treasury exact closed day report without popup',()=>{
 it('uses the real row action, canonical saved date and branch currency, then explicit print/close only',async()=>{
  m.selected=['a','b'];render(<TreasuryPage/>);
  fireEvent.click(await dayButton(date,'Branch B'));
  await waitFor(()=>expect(m.day).toHaveBeenCalledWith('get_day_closing_report',{p_branch_id:'b',p_day:date}));
  await waitFor(()=>expect(m.rawCost).toHaveBeenCalledWith({p_branch_id:'b',p_from:date+'T00:00:00Z',p_to:date+'T22:00:00Z'}));
  await act(async()=>{});
  expect(window.open).not.toHaveBeenCalled();
  const overlay=await preview(),frame=overlay.querySelector('iframe')!;
  expect(frame.srcdoc).toContain('Branch B snapshot');
  expect(frame.srcdoc).toContain(date);
  expect(frame.srcdoc).toContain('Immutable closing snapshot');
  expect(frame.srcdoc).toContain(formatCurrency(123.45,'USD','en'));
  expect(frame.srcdoc).toContain('Display currency (current branch settings): USD. Original recorded currency is unavailable; amounts have not been converted.');
  expect(frame.srcdoc).not.toContain('Branch A snapshot');
  expect(frame.srcdoc).not.toContain('onload="window.print');
  expect(frame.getAttribute('sandbox')).toBe('allow-same-origin allow-modals');
  expect(window.open).not.toHaveBeenCalled();
  expect(within(overlay).getByRole('button',{name:'Close'})).toHaveFocus();
  fireEvent.load(frame);
  const print=vi.spyOn(frame.contentWindow!,'print').mockImplementation(()=>{});
  expect(print).not.toHaveBeenCalled();
  fireEvent.click(within(overlay).getByRole('button',{name:'Print'}));
  fireEvent.click(within(overlay).getByRole('button',{name:'Print'}));
  expect(print).toHaveBeenCalledOnce();
  fireEvent.click(within(overlay).getByRole('button',{name:'Close'}));
  expect(screen.queryByRole('dialog',{name:'Closing report preview'})).not.toBeInTheDocument();
  noWrites();
 });
 it('keeps only the most recently selected day, ignoring delayed previous-day data',async()=>{
  const late=deferred<{data:ReturnType<typeof report>;error:null}>();
  m.day.mockImplementationOnce(()=>late.promise);
  render(<TreasuryPage/>);
  fireEvent.click(await dayButton(date));
  fireEvent.click(await dayButton(secondDate));
  const overlay=await preview();expect(overlay.querySelector('iframe')!.srcdoc).toContain(secondDate);
  await act(async()=>{late.resolve({data:report('a',date,999),error:null});});
  expect(overlay.querySelector('iframe')!.srcdoc).not.toContain(formatCurrency(999,'EGP','en'));
  expect(overlay.querySelector('iframe')!.srcdoc).toContain(secondDate);
  expect(window.open).not.toHaveBeenCalled();noWrites();
 });
 it('retires previous loading when a newly selected row has no verifiable saved closing',async()=>{
  m.invalidSecond=true;
  const late=deferred<{data:ReturnType<typeof report>;error:null}>();
  m.day.mockImplementationOnce(()=>late.promise);
  render(<TreasuryPage/>);
  fireEvent.click(await dayButton(date));
  fireEvent.click(await dayButton(secondDate));
  expect(m.show).toHaveBeenCalledWith(expect.stringContaining('saved closing or branch currency'), 'error');
  expect(await dayButton(date)).toBeEnabled();
  await act(async()=>{late.resolve({data:report('a',date),error:null});});
  expect(m.day).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog',{name:'Closing report preview'})).not.toBeInTheDocument();
  noWrites();
 });
 it('retires a pending report on branch and account change, and closes an open preview on permission loss',async()=>{
  const late=deferred<{data:ReturnType<typeof report>;error:null}>();
  m.day.mockImplementationOnce(()=>late.promise);
  const root=render(<TreasuryPage/>);
  fireEvent.click(await dayButton(date));
  m.selected=['b'];setActiveBranchId('b');root.rerender(<TreasuryPage/>);
  await act(async()=>{late.resolve({data:report('a',date),error:null});});
  expect(screen.queryByRole('dialog',{name:'Closing report preview'})).not.toBeInTheDocument();
  fireEvent.click(await dayButton(date));await preview();
  m.canReport=false;root.rerender(<TreasuryPage/>);
  expect(screen.queryByRole('dialog',{name:'Closing report preview'})).not.toBeInTheDocument();
  expect(await dayButton(date)).toBeDisabled();
  m.canView=false;root.rerender(<TreasuryPage/>);
  m.canView=true;m.canReport=true;m.actor='u2';root.rerender(<TreasuryPage/>);
  fireEvent.click(await dayButton(date));await preview();
  fireEvent.click(screen.getByRole('button',{name:'Close'}));
  expect(window.open).not.toHaveBeenCalled();noWrites();
 });
 it('requires the current report/day-close grant rather than accounts view alone, including pending revocation',async()=>{
  const late=deferred<{data:ReturnType<typeof report>;error:null}>();
  m.day.mockImplementationOnce(()=>late.promise);
  const root=render(<TreasuryPage/>);
  fireEvent.click(await dayButton(date));
  m.canReport=false;root.rerender(<TreasuryPage/>);
  expect(await dayButton(date)).toBeDisabled();
  await act(async()=>{late.resolve({data:report('a',date),error:null});});
  expect(screen.queryByRole('dialog',{name:'Closing report preview'})).not.toBeInTheDocument();
  expect(m.day).toHaveBeenCalledOnce();
  m.canDayClose=true;root.rerender(<TreasuryPage/>);
  fireEvent.click(await dayButton(date));await preview();
  expect(m.day).toHaveBeenCalledTimes(2);
  expect(window.open).not.toHaveBeenCalled();noWrites();
 });
 it('retires late reports when leaving the branch view or switching actor in the same branch',async()=>{
  const first=deferred<{data:ReturnType<typeof report>;error:null}>();
  const second=deferred<{data:ReturnType<typeof report>;error:null}>();
  m.day.mockImplementationOnce(()=>first.promise).mockImplementationOnce(()=>second.promise);
  const root=render(<TreasuryPage/>);
  fireEvent.click(await dayButton(date));
  fireEvent.click(screen.getByRole('button',{name:'Main Treasury'}));
  await act(async()=>{first.resolve({data:report('a',date),error:null});});
  expect(screen.queryByRole('dialog',{name:'Closing report preview'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Branch Treasury'}));
  fireEvent.click(await dayButton(date));
  m.actor='u2';root.rerender(<TreasuryPage/>);
  await act(async()=>{second.resolve({data:report('a',date),error:null});});
  expect(screen.queryByRole('dialog',{name:'Closing report preview'})).not.toBeInTheDocument();
  fireEvent.click(await dayButton(date));await preview();
  expect(window.open).not.toHaveBeenCalled();noWrites();
 });
 it('shows a genuine failure and keeps retry available rather than substituting an open or different-day report',async()=>{
  m.day.mockResolvedValueOnce({data:{...report('a',date),snapshot:false,daily_close_status:'open'},error:null});
  render(<TreasuryPage/>);fireEvent.click(await dayButton(date));
  await waitFor(()=>expect(m.show).toHaveBeenCalledWith(expect.stringContaining('saved closing report'), 'error'));
  expect(screen.queryByRole('dialog',{name:'Closing report preview'})).not.toBeInTheDocument();
  m.day.mockResolvedValueOnce({data:report('a',secondDate),error:null});
  fireEvent.click(await dayButton(date));
  await waitFor(()=>expect(m.show).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('dialog',{name:'Closing report preview'})).not.toBeInTheDocument();
  fireEvent.click(await dayButton(date));await preview();
  expect(window.open).not.toHaveBeenCalled();noWrites();
 });
});
