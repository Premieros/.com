import { act,cleanup,render,screen,within } from '@testing-library/react';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import type { ReactNode,PropsWithChildren } from 'react';
import { AccountsPage } from '@/features/accounting/pages/AccountsPage';

const m=vi.hoisted(()=>({
 user:'actor-a',selected:['a'],action:'a',canView:true, requests:[] as Array<{ branch:string;resolve:(value:unknown)=>void }>,
 rows:[{id:'a-account',branch_id:'a',code:'101',name:'Account A',account_type:'asset',is_active:true},
 {id:'b-account',branch_id:'b',code:'101',name:'Account B',account_type:'asset',is_active:true}],
}));
vi.mock('@/api',()=>({supabase:{},accounting:{getTrialBalance:(p:{p_branch_id:string})=>new Promise(resolve=>m.requests.push({branch:p.p_branch_id,resolve}))}}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:m.user,role:'accountant'}})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en',t:(key:string)=>key})}));
vi.mock('@/context/SettingsContext',()=>({useSettings:()=>({effectiveSettings:()=>({currency:'EGP'})})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:vi.fn()})}));
vi.mock('@/lib/useBranchFilter',()=>({useBranchFilter:()=>m.action}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>({selectedBranchIds:m.selected,scopeKey:m.selected.join(','),actionBranchId:m.action,loading:false,branches:[{id:'a',name:'Branch A'},{id:'b',name:'Branch B'}]})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>((p:string)=>p==='accounts.view'?m.canView:false)}));
vi.mock('@/hooks/usePaginatedRows',()=>({usePaginatedRows:()=>({rows:m.rows.filter(r=>m.selected.includes(r.branch_id)),loading:false,error:null,hasMore:false,refresh:vi.fn()})}));
vi.mock('react-router-dom',()=>({useNavigate:()=>vi.fn()}));
vi.mock('@/components/design/renderPremierDesktopTable',()=>({renderPremierDesktopTable:()=>null}));
vi.mock('@/features/accounting/pages/OrganizationAccountSyncWorkbench',()=>({OrganizationAccountSyncWorkbench:()=>null}));
vi.mock('@/lib/format',()=>({formatCurrency:(v:unknown)=>String(v)}));
vi.mock('@/lib/audit',()=>({logAudit:vi.fn()}));
vi.mock('@/components/design',()=>({
 DesignSurface:({children}:PropsWithChildren)=><section>{children}</section>,
 DesignPanel:({children}:PropsWithChildren)=><div>{children}</div>,
 DesignPageHeader:({title,actions}:{title:ReactNode;actions:ReactNode})=><header><h1>{title}</h1>{actions}</header>,
 DesignSearch:()=>null,DesignPagination:()=>null,
}));
vi.mock('@/components/PageHeader',()=>({StatCard:()=>null}));
vi.mock('@/components/Button',()=>({Button:()=>null}));
vi.mock('@/components/Input',()=>({Input:()=>null,Select:()=>null}));
vi.mock('@/components/Modal',()=>({Modal:()=>null}));
vi.mock('@/components/ConfirmDialog',()=>({ConfirmDialog:()=>null}));
type Row=Record<string,ReactNode>&{id:string};
type Column={key:string;render?:(row:Row)=>ReactNode};
vi.mock('@/components/DataTable',()=>({DataTable:({data,columns}:{data:Row[];columns:Column[]})=><table><tbody>{data.map(row=><tr key={row.id}>{columns.map(c=><td key={c.key}>{c.render?c.render(row):row[c.key]}</td>)}</tr>)}</tbody></table>}));
const finish=async(i:number,balance:number)=>act(async()=>{m.requests[i].resolve({data:[{code:'101',balance}],error:null});});
const record=(name:string)=>within(screen.getByRole('row',{name:new RegExp(name)}));
beforeEach(()=>{m.user='actor-a';m.selected=['a'];m.action='a';m.canView=true;m.requests=[];});
afterEach(()=>cleanup());

it('shows each branch account balance once, not the combined balance repeated on each equal-code row',async()=>{
 m.selected=['a','b'];render(<AccountsPage/>);
 expect(m.requests.map(r=>r.branch)).toEqual(['a','b']);
 await finish(0,10);await finish(1,25);
 expect(record('Account A').getByText('10')).toBeInTheDocument();
 expect(record('Account A').getByText('Branch A')).toBeInTheDocument();
 expect(record('Account B').getByText('Branch B')).toBeInTheDocument();
 expect(record('Account B').getByText('25')).toBeInTheDocument();
 expect(screen.queryByText('35')).not.toBeInTheDocument();
});
it('does not render a late retired branch balance on the same-code current branch row',async()=>{
 const root=render(<AccountsPage/>);
 m.selected=['b'];m.action='b';root.rerender(<AccountsPage/>);
 await finish(1,25);await finish(0,10);
 expect(record('Account B').getByText('25')).toBeInTheDocument();
 expect(record('Account B').queryByText('10')).not.toBeInTheDocument();
});
it('retires previous actor balance and requests a fresh same-branch balance',async()=>{
 const root=render(<AccountsPage/>);await finish(0,99);
 m.user='actor-b';root.rerender(<AccountsPage/>);
 expect(screen.queryByText('99')).not.toBeInTheDocument();
 expect(m.requests.map(r=>r.branch)).toEqual(['a','a']);
 await finish(1,12);expect(record('Account A').getByText('12')).toBeInTheDocument();
});

it('shows an explicit returned zero without passing another branch failure off as zero',async()=>{
 m.selected=['a','b'];render(<AccountsPage/>);
 await finish(0,0);
 await act(async()=>{m.requests[1].resolve({data:null,error:{code:'57014',message:'timeout'}});});
 expect(record('Account A').getByText('0')).toBeInTheDocument();
 expect(record('Account B').getByText('Unavailable')).toBeInTheDocument();
 expect(record('Account B').queryByText('0')).not.toBeInTheDocument();
});
it('retires pending reads on view permission revoke and fetches only after regrant',async()=>{
 const root=render(<AccountsPage/>);
 m.canView=false;root.rerender(<AccountsPage/>);
 await finish(0,77);
 expect(screen.queryByText('77')).not.toBeInTheDocument();
 expect(screen.queryByText('Account A')).not.toBeInTheDocument();
 expect(m.requests).toHaveLength(1);
 m.canView=true;root.rerender(<AccountsPage/>);
 expect(m.requests.map(r=>r.branch)).toEqual(['a','a']);
 await finish(1,22);expect(record('Account A').getByText('22')).toBeInTheDocument();
});

vi.mock('@/core/modules/OrganizationModulesContext', () => ({useOrganizationModules: () => ({canAccessModule: () => true, canAccessPath: () => true})}));
