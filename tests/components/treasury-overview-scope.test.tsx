import { act,cleanup,fireEvent,render,screen,within } from '@testing-library/react';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import type { PropsWithChildren,ReactNode,ButtonHTMLAttributes,InputHTMLAttributes,SelectHTMLAttributes } from 'react';
import { TreasuryPage } from '@/features/accounting/pages/TreasuryPage';
const m=vi.hoisted(()=>({user:'u1',selected:['a'],canView:true,transfer:true,show:vi.fn(),audit:vi.fn(),reload:vi.fn(),posting:[] as Array<(v:unknown)=>void>,requests:[] as Array<{branch:string;kind:string;resolve:(v:unknown)=>void}>}));
const request=(kind:string,branch:string)=>new Promise(resolve=>m.requests.push({kind,branch,resolve}));
vi.mock('@/api',()=>({accounting:{getAccessibleTreasuryAccounts:(p:{p_branch_id:string})=>request('accounts',p.p_branch_id),getBranchTreasuryDayCloseReconciliation:(p:{p_branch_id:string})=>request('close',p.p_branch_id),processTreasuryDeposit:()=>new Promise(resolve=>m.posting.push(resolve))}}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:m.user,role:'accountant'}})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en',t:(key:string)=>key})}));
vi.mock('@/context/SettingsContext',()=>({useSettings:()=>({effectiveSettings:()=>({currency:'EGP'})})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:m.show})}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>({selectedBranchIds:m.selected,selectedBranchSet:new Set(m.selected),scopeKey:m.selected.join(','),actionBranchId:m.selected[0],isAggregate:m.selected.length>1,loading:false,organizationBranches:[{id:'a',name:'A'},{id:'b',name:'B'}]})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>((p:string)=>p==='accounts.view'?m.canView:p==='accounting.treasury.transfer'?m.transfer:p==='accounting.treasury.deposit')}));
vi.mock('@/lib/useHistoryAccess',()=>({useHistoryAccess:()=>({minIso:undefined})}));
vi.mock('@/hooks/usePaginatedRows',()=>({usePaginatedRows:()=>({rows:[],loading:false,error:null,refresh:m.reload})}));
vi.mock('@/hooks/useMovementActors',()=>({useMovementActors:()=>({column:()=>({key:'created_by'})})}));
vi.mock('@/components/design/renderPremierDesktopTable',()=>({renderPremierDesktopTable:()=>null}));
vi.mock('@/features/trade/services/shiftReportPrint',()=>({dismissInvalidInlineShiftReportPreview:vi.fn(),openInlineShiftReportPreview:vi.fn()}));
vi.mock('@/features/trade/services/dayClosingReport',()=>({fetchDayClosingReportServer:vi.fn(),buildA4DayClosingReportHtml:vi.fn()}));
vi.mock('@/lib/format',()=>({formatCurrency:(v:unknown)=>String(v),formatDateTime:(v:unknown)=>String(v)}));
vi.mock('@/lib/audit',()=>({logAudit:m.audit}));
vi.mock('@/components/design',()=>({DesignSurface:({children}:PropsWithChildren)=><section>{children}</section>,DesignPanel:({children}:PropsWithChildren)=><div>{children}</div>,DesignPageHeader:({primaryAction}:{primaryAction:ReactNode})=><header>{primaryAction}</header>,DesignPagination:()=>null}));
vi.mock('@/components/PageHeader',()=>({StatCard:({title,value}:{title:string;value:string})=><div>{title}: {value}</div>}));
vi.mock('@/components/Button',()=>({Button:({children,onClick,disabled}:ButtonHTMLAttributes<HTMLButtonElement>)=><button onClick={onClick} disabled={disabled}>{children}</button>}));
vi.mock('@/components/Input',()=>({Input:({label,...props}:InputHTMLAttributes<HTMLInputElement>&{label:string})=><input aria-label={label} {...props}/>,Select:({label,children,...props}:SelectHTMLAttributes<HTMLSelectElement>&{label:string})=><select aria-label={label} {...props}>{children}</select>,Textarea:()=>null}));
vi.mock('@/components/Modal',()=>({Modal:({open,children}:{open:boolean;children:ReactNode})=>open?<div role='dialog'>{children}</div>:null}));
type Row=Record<string,ReactNode>; type Column={key:string;render?:(row:Row)=>ReactNode};
vi.mock('@/components/DataTable',()=>({DataTable:({data,columns}:{data:Row[];columns:Column[]})=><table><tbody>{data.map((row,i)=><tr key={i}>{columns.map(c=><td key={c.key} data-column={c.key}>{c.render?c.render(row):row[c.key]}</td>)}</tr>)}</tbody></table>}));
const finish=async(index:number,branch:string,balance:number,date:string)=>act(async()=>{m.requests[index].resolve({data:[{id:'main-'+branch,branch_id:branch,scope:'organization',kind:'main_cash',balance,account_name:'Main '+branch},{id:branch,branch_id:branch,scope:'branch',account_type:'cash',balance,account_name:'Cash '+branch}],error:null});m.requests[index+1].resolve({data:{success:true,rows:[{business_date:date,closed_at:date,net_sales:0,credit_sales:0,expenses:0,cash_purchases:0,total_balance_after_close:balance,is_latest:true}]},error:null});});
beforeEach(()=>{m.user='u1';m.selected=['a'];m.canView=true;m.transfer=true;m.requests=[];m.posting=[];m.show.mockClear();m.audit.mockClear();m.reload.mockClear()});
afterEach(cleanup);
it('retires previous branch main cash and daily close immediately while new branch loads',async()=>{const root=render(<TreasuryPage/>);await finish(0,'a',99,'2026-12-20');expect(screen.getByText('Main Treasury: 99')).toBeInTheDocument();m.selected=['b'];root.rerender(<TreasuryPage/>);expect(screen.queryByText('Main Treasury: 99')).not.toBeInTheDocument();expect(screen.queryByText('2026-12-20')).not.toBeInTheDocument();await finish(2,'b',45,'2026-12-21');expect(screen.getByText('Main Treasury: 45')).toBeInTheDocument();});
it('retires old actor same branch overview and fresh request',async()=>{const root=render(<TreasuryPage/>);await finish(0,'a',99,'2026-12-20');m.user='u2';root.rerender(<TreasuryPage/>);expect(screen.queryByText('Main Treasury: 99')).not.toBeInTheDocument();expect(m.requests).toHaveLength(4);await finish(2,'a',12,'2026-12-21');expect(screen.getByText('Main Treasury: 12')).toBeInTheDocument();});
it('retires pending result after permission revoke',async()=>{const root=render(<TreasuryPage/>);m.canView=false;root.rerender(<TreasuryPage/>);await finish(0,'a',99,'2026-12-20');expect(screen.queryByText('Main Treasury: 99')).not.toBeInTheDocument();expect(screen.queryByText('2026-12-20')).not.toBeInTheDocument();});
it('retires main cash on transfer grant loss',async()=>{const root=render(<TreasuryPage/>);await finish(0,'a',99,'2026-12-20');m.transfer=false;root.rerender(<TreasuryPage/>);expect(screen.queryByText('Main Treasury: 99')).not.toBeInTheDocument();expect(m.requests).toHaveLength(4);});

it('ignores late retired branch response while current branch loads and then displays the current result',async()=>{const root=render(<TreasuryPage/>);m.selected=['b'];root.rerender(<TreasuryPage/>);await finish(0,'a',99,'2026-12-20');expect(screen.queryByText('Main Treasury: 99')).not.toBeInTheDocument();expect(screen.queryByText('2026-12-20')).not.toBeInTheDocument();expect(screen.getByText('Main Treasury: -')).toBeInTheDocument();await finish(2,'b',0,'2026-12-21');expect(screen.getByText('Main Treasury: 0')).toBeInTheDocument();});

const deposit=async()=>{fireEvent.click(screen.getByRole('button',{name:'deposit'}));const dialog=within(screen.getByRole('dialog'));fireEvent.change(dialog.getByLabelText('accountName'),{target:{value:'a'}});fireEvent.change(dialog.getByLabelText('amount'),{target:{value:'12'}});fireEvent.click(dialog.getByRole('button',{name:'deposit'}));expect(m.posting).toHaveLength(1);};
it('warns about sent request on scope retirement, never audits or reloads it as the next actor',async()=>{const root=render(<TreasuryPage/>);await finish(0,'a',99,'2026-12-20');await deposit();m.user='u2';root.rerender(<TreasuryPage/>);await act(async()=>{m.posting[0]({data:{success:true,reference_number:'old'},error:null});});expect(m.audit).not.toHaveBeenCalled();expect(m.reload).not.toHaveBeenCalled();expect(m.show).not.toHaveBeenCalledWith(expect.stringContaining('(old)'),'success');expect(m.requests).toHaveLength(4);expect(m.show).toHaveBeenCalledWith(expect.stringContaining('Verify the transaction in the original branch'),'error');});
it('preserves confirmed same-workspace success and audit',async()=>{render(<TreasuryPage/>);await finish(0,'a',99,'2026-12-20');await deposit();await act(async()=>{m.posting[0]({data:{success:true,reference_number:'new'},error:null});});expect(m.show).toHaveBeenCalledWith('12 (new)','success');expect(m.audit).toHaveBeenCalledWith('create','treasury_transactions',undefined,expect.objectContaining({reference:'new'}),expect.objectContaining({actorId:'u1'}));expect(m.reload).toHaveBeenCalledOnce();});
it('renders failed overview balance as unavailable, not confirmed zero',async()=>{render(<TreasuryPage/>);await act(async()=>{m.requests[0].resolve({data:null,error:{message:'timeout'}});m.requests[1].resolve({data:{success:true,rows:[]},error:null});});expect(screen.getByText('Main Treasury: Unavailable')).toBeInTheDocument();expect(screen.getByText('Branch treasury total: Unavailable')).toBeInTheDocument();expect(screen.queryByText('Main Treasury: 0')).not.toBeInTheDocument();});

const daily=(date:string,closing:number,net:number,latest:boolean,closedAt=date)=>({business_date:date,closed_at:closedAt,net_sales:net,credit_sales:0,expenses:0,cash_purchases:0,cash_sales:net,bank_sales:0,total_balance_after_close:closing,is_latest:latest});
const treasuryRead=async(index:number,branch:string,live:number,rows:unknown[])=>act(async()=>{m.requests[index].resolve({data:[{id:branch+'-cash',branch_id:branch,scope:'branch',account_type:'cash',balance:live-5,account_name:'Cash '+branch},{id:branch+'-bank',branch_id:branch,scope:'branch',account_type:'bank',balance:5,account_name:'Bank '+branch}],error:null});m.requests[index+1].resolve({data:{success:true,rows},error:null});});
const todayRows=()=>screen.getAllByRole('row').filter(row=>within(row).queryByText('2026-12-26'));
const cell=(row:HTMLElement,key:string)=>row.querySelector('[data-column="'+key+'"]')?.textContent;
const todayValues=()=>todayRows().map(row=>({opening:cell(row,'opening_balance'),closing:cell(row,'closing_balance')}));
it('keeps branch-specific daily opening and live closing with multiple branches selected, labels each row and keeps aggregate card',async()=>{
 m.selected=['a','b'];render(<TreasuryPage/>);
 await treasuryRead(0,'a',105,[daily('2026-12-26',100,20,true),daily('2026-12-25',80,10,false)]);
 await treasuryRead(2,'b',255,[daily('2026-12-26',250,30,true),daily('2026-12-25',220,10,false)]);
 expect(screen.getByText('Branch treasury total: 360')).toBeInTheDocument();
 expect(todayValues()).toEqual([{opening:'80',closing:'105'},{opening:'220',closing:'255'}]);
 expect(todayRows().map(row=>cell(row,'branch_id'))).toEqual(['A','B']);
});
it('preserves previous-day opening and live latest closing for single branch without redundant branch column',async()=>{
 render(<TreasuryPage/>);
 await treasuryRead(0,'a',105,[daily('2026-12-26',100,20,true),daily('2026-12-25',80,10,false)]);
 expect(todayValues()).toEqual([{opening:'80',closing:'105'}]);
 expect(todayRows()[0].querySelector('[data-column="branch_id"]')).toBeNull();
});
it('keeps the existing day-net fallback when a branch has no predecessor despite another branch having a prior row',async()=>{
 m.selected=['a','b'];render(<TreasuryPage/>);
 await treasuryRead(0,'a',105,[daily('2026-12-26',100,20,true)]);
 await treasuryRead(2,'b',255,[daily('2026-12-26',250,30,true),daily('2026-12-25',220,10,false)]);
 expect(todayValues()).toEqual([{opening:'80',closing:'105'},{opening:'220',closing:'255'}]);
});
it('hides incomplete daily summary after any branch accounts failure rather than display partial combined balances',async()=>{
 m.selected=['a','b'];render(<TreasuryPage/>);
 await treasuryRead(0,'a',105,[daily('2026-12-26',100,20,true)]);
 await act(async()=>{m.requests[2].resolve({data:null,error:{message:'timeout'}});m.requests[3].resolve({data:{success:true,rows:[daily('2026-12-26',250,30,true)]},error:null});});
 expect(screen.getByText('Branch treasury total: Unavailable')).toBeInTheDocument();
 expect(todayRows()).toHaveLength(0);
});
it('uses chronological business day predecessor despite late closing timestamp',async()=>{
 render(<TreasuryPage/>);
 await treasuryRead(0,'a',105,[daily('2026-12-26',100,20,true,'2026-12-26T00:00:00Z'),daily('2026-12-25',73,10,false,'2026-12-26T01:00:00Z')]);
 expect(todayValues()).toEqual([{opening:'73',closing:'105'}]);
});
