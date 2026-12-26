import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import type { ReactNode, PropsWithChildren, ButtonHTMLAttributes, InputHTMLAttributes, SelectHTMLAttributes } from 'react';
import { JournalPage } from '@/features/accounting/pages/JournalPage';

const m=vi.hoisted(()=>({
  userId:'actor-a', selected:['a'], action:'a', canView:true, canPost:true, canReverse:true,
  journals:[] as Array<{branch:string;resolve:(x:unknown)=>void}>,
  accounts:[] as Array<{branch:string;resolve:(x:unknown)=>void}>,
  statuses:[] as Array<{branch:string;id:string;resolve:(x:unknown)=>void}>,
  post:vi.fn(),reverse:vi.fn(),toast:vi.fn(),
}));
vi.mock('@/api',()=>({
  accounting:{
    getJournals:(p:{p_branch_id:string})=>new Promise(resolve=>m.journals.push({branch:p.p_branch_id,resolve})),
    postManualJournal:m.post,reverseJournalEntry:m.reverse,
  },
  supabase:{from:(table:string)=>{
    const filters:Record<string,string>={};
    const q={select:()=>q,eq:(key:string,value:string)=>{filters[key]=value;return q;},
      order:()=>new Promise(resolve=>{if(table!=='chart_of_accounts')throw new Error('unexpected query');m.accounts.push({branch:filters.branch_id,resolve});}),
      maybeSingle:()=>new Promise(resolve=>{if(table!=='journal_entries')throw new Error('unexpected query');m.statuses.push({branch:filters.branch_id,id:filters.id,resolve});})};
    return q;
  }},
}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:m.userId,branch_id:'a',role:'accountant'}})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({t:(key:string)=>key,lang:'en'})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:m.toast})}));
vi.mock('@/lib/useBranchFilter',()=>({useBranchFilter:()=>m.action}));
vi.mock('@/hooks/useBranches',()=>({useBranches:()=>({branches:[{id:'a'},{id:'b'}]})}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>({selectedBranchIds:m.selected,scopeKey:m.selected.join(','),actionBranchId:m.action,loading:false})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>((p:string)=>p==='accounts.view'?m.canView:p==='accounting.journal.post'?m.canPost:p==='accounting.reconciliation.manage'?m.canReverse:false)}));
vi.mock('@/lib/useHistoryAccess',()=>({useHistoryAccess:()=>({unlimited:true,clampRange:(from:string,to:string)=>({from,to})})}));
vi.mock('@/context/SettingsContext',()=>({useSettings:()=>({effectiveSettings:()=>({currency:'EGP'})})}));
vi.mock('@/hooks/useMovementActors',()=>({useMovementActors:()=>({column:()=>({key:'actor',header:'Actor',render:()=>'-'})})}));
vi.mock('@/components/design/renderPremierDesktopTable',()=>({renderPremierDesktopTable:()=>null}));
// Render table actions deterministically in jsdom; the JournalPage owns all
// data, authorization, async and dialog behavior exercised here.
vi.mock('@/components/design',()=>({
  DesignSurface:({children}:PropsWithChildren)=><section>{children}</section>,
  DesignPageHeader:({title,actions}:{title:ReactNode;actions:ReactNode})=><header><h1>{title}</h1>{actions}</header>,
  DesignSearch:({label,value,onChange}:{label:string;value:string;onChange:(value:string)=>void})=><label>{label}<input value={value} onChange={e=>onChange(e.target.value)}/></label>,
  DesignPanel:({children}:PropsWithChildren)=><div>{children}</div>,
}));
vi.mock('@/components/PageHeader',()=>({StatCard:({title,value}:{title:ReactNode;value:ReactNode})=><div>{title}: {value}</div>}));
vi.mock('@/components/WorkspaceToolbar',()=>({WorkspaceControls:({children}:PropsWithChildren)=><div>{children}</div>}));
vi.mock('@/components/Modal',()=>({Modal:({open,title,children}:PropsWithChildren<{open:boolean;title:string}>)=>open?<div role="dialog"><h2>{title}</h2>{children}</div>:null}));
vi.mock('@/components/Button',()=>({Button:({children,onClick,disabled,type,className}:ButtonHTMLAttributes<HTMLButtonElement>)=><button onClick={onClick} disabled={disabled} type={type} className={className}>{children}</button>}));
vi.mock('@/components/Input',()=>({
  Input:({label,...props}:InputHTMLAttributes<HTMLInputElement>&{label?:string})=><label>{label}<input {...props}/></label>,
  Select:({label,children,...props}:SelectHTMLAttributes<HTMLSelectElement>&{label?:string})=><label>{label}<select {...props}>{children}</select></label>,
}));
type FixtureRow = Record<string, ReactNode> & { id: string };
type FixtureColumn<T extends FixtureRow> = {key:string;render?:(row:T)=>ReactNode};
vi.mock('@/components/DataTable',()=>({DataTable:({columns,data}:{columns:FixtureColumn<FixtureRow>[];data:FixtureRow[]})=><table><tbody>{data.map(row=><tr key={row.id}>{columns.map(c=><td key={c.key}>{c.render?c.render(row):row[c.key]}</td>)}</tr>)}</tbody></table>}));
vi.mock('@/lib/format',()=>({formatCurrency:(v:unknown)=>String(v),formatDateTime:(v:unknown)=>String(v)}));
vi.mock('@/lib/audit',()=>({logAudit:vi.fn()}));

const entry=(id:string)=>({id,entry_number:id,description:'description-'+id,entry_date:'2026-12-27',reference_type:'manual',debit_total:10,credit_total:10,lines:[]});
const finishJournal=async(i:number,id:string)=>act(async()=>{m.journals[i].resolve({data:[entry(id)],error:null});});
const finishAccounts=async(i:number,label:string)=>act(async()=>{m.accounts[i].resolve({data:[{id:label+'-debit',code:'101',name:label+' Debit'},{id:label+'-credit',code:'201',name:label+' Credit'}],error:null});});
const switchBranch=(root:ReturnType<typeof render>,branch:string)=>{m.selected=[branch];m.action=branch;root.rerender(<JournalPage/>);};
beforeEach(()=>{m.userId='actor-a';m.selected=['a'];m.action='a';m.canView=true;m.canPost=true;m.canReverse=true;m.journals=[];m.accounts=[];m.statuses=[];vi.clearAllMocks();m.post.mockResolvedValue({data:{success:true,entry_number:'FAKE'},error:null});});
afterEach(()=>cleanup());

it('ignores a late journal result for the retired selected branch',async()=>{
 const root=render(<JournalPage/>);switchBranch(root,'b');
 expect(m.journals.map(r=>r.branch)).toEqual(['a','b']);
 await finishJournal(1,'journal-b');await finishJournal(0,'journal-a');
 expect(screen.getByText('journal-b')).toBeInTheDocument();
 expect(screen.queryByText('journal-a')).not.toBeInTheDocument();
});
it('invalidates visible journals and rechecks the same branch when actor changes',async()=>{
 const root=render(<JournalPage/>);await finishJournal(0,'previous-actor');
 m.userId='actor-b';root.rerender(<JournalPage/>);
 expect(screen.queryByText('previous-actor')).not.toBeInTheDocument();
 expect(m.journals.map(r=>r.branch)).toEqual(['a','a']);
 await finishJournal(1,'current-actor');expect(screen.getByText('current-actor')).toBeInTheDocument();
});
it('closes a retired journal detail and never enables reversal on a late status result',async()=>{
 const root=render(<JournalPage/>);await finishJournal(0,'journal-a');
 fireEvent.click(screen.getByRole('button',{name:'view'}));
 expect(screen.getByRole('dialog')).toHaveTextContent('journal-a');
 expect(m.statuses[0]).toMatchObject({branch:'a',id:'journal-a'});
 switchBranch(root,'b');
 await act(async()=>{m.statuses[0].resolve({data:{posting_status:'POSTED',reversal_of:null},error:null});});
 expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'Reverse entry'})).not.toBeInTheDocument();
 expect(m.reverse).not.toHaveBeenCalled();
});
it('closes a manual posting draft rather than rebinding old account codes to a new branch',async()=>{
 const root=render(<JournalPage/>);
 await finishJournal(0,'journal-a');
 fireEvent.click(screen.getByRole('button',{name:'postManualJournal'}));
 await finishAccounts(0,'branch-a');
 const modal=screen.getByRole('dialog');
 fireEvent.change(within(modal).getByRole('textbox',{name:'description'}),{target:{value:'draft intended for A'}});
 fireEvent.change(within(modal).getAllByRole('combobox',{name:'accountName'})[0],{target:{value:'branch-a-debit'}});
 fireEvent.change(within(modal).getAllByRole('spinbutton',{name:'debit'})[0],{target:{value:'10'}});
 fireEvent.click(within(modal).getByRole('button',{name:'addLine'}));
 fireEvent.change(within(modal).getAllByRole('combobox',{name:'accountName'})[1],{target:{value:'branch-a-credit'}});
 fireEvent.change(within(modal).getAllByRole('spinbutton',{name:'credit'})[1],{target:{value:'10'}});
 switchBranch(root,'b');
 // Current code allows a draft from branch A to be sent with branch B.
 const retired=screen.queryByRole('dialog');
 if(retired)fireEvent.click(within(retired).getByRole('button',{name:'postManualJournal'}));
 expect(m.post).not.toHaveBeenCalled();
 expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
 expect(m.toast).toHaveBeenCalledWith(expect.stringContaining('closed without posting'),'warning');
});

it('retires pending reads when view permission is lost and does not read again until restored',async()=>{
 const root=render(<JournalPage/>);
 m.canView=false;root.rerender(<JournalPage/>);
 await finishJournal(0,'retired-permission-journal');
 await finishAccounts(0,'retired-permission-account');
 expect(screen.queryByText('retired-permission-journal')).not.toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'postManualJournal'})).not.toBeInTheDocument();
 expect(m.journals).toHaveLength(1);expect(m.accounts).toHaveLength(1);
 m.canView=true;root.rerender(<JournalPage/>);
 expect(m.journals).toHaveLength(2);
 await finishJournal(1,'fresh-authorized-journal');expect(screen.getByText('fresh-authorized-journal')).toBeInTheDocument();
});

it('does not send a reversal after its permission is revoked while confirmation is open',async()=>{
 const root=render(<JournalPage/>);await finishJournal(0,'journal-a');
 fireEvent.click(screen.getByRole('button',{name:'view'}));
 await act(async()=>{m.statuses[0].resolve({data:{posting_status:'POSTED',reversal_of:null},error:null});});
 fireEvent.click(screen.getByRole('button',{name:'Reverse entry'}));
 fireEvent.change(screen.getByRole('textbox',{name:'Reversal reason'}),{target:{value:'test reason'}});
 m.canReverse=false;root.rerender(<JournalPage/>);
 const retired=screen.queryByRole('button',{name:'Confirm reversal'});
 if(retired)fireEvent.click(retired);
 expect(m.reverse).not.toHaveBeenCalled();expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
 expect(m.toast).toHaveBeenCalledWith(expect.stringContaining('closed without posting'),'warning');
});

it('preserves an authorized manual draft within the same scope and posts only the original branch',async()=>{
 const root=render(<JournalPage/>);await finishJournal(0,'journal-a');
 fireEvent.click(screen.getByRole('button',{name:'postManualJournal'}));
 await finishAccounts(0,'branch-a');
 const modal=screen.getByRole('dialog');
 expect(modal).toHaveTextContent('Posting branch: a');
 fireEvent.change(within(modal).getByRole('textbox',{name:'description'}),{target:{value:'Authorized A'}});
 fireEvent.change(within(modal).getAllByRole('combobox',{name:'accountName'})[0],{target:{value:'branch-a-debit'}});
 fireEvent.change(within(modal).getAllByRole('spinbutton',{name:'debit'})[0],{target:{value:'10'}});
 fireEvent.click(within(modal).getByRole('button',{name:'addLine'}));
 fireEvent.change(within(modal).getAllByRole('combobox',{name:'accountName'})[1],{target:{value:'branch-a-credit'}});
 fireEvent.change(within(modal).getAllByRole('spinbutton',{name:'credit'})[1],{target:{value:'10'}});
 root.rerender(<JournalPage/>);
 expect(within(screen.getByRole('dialog')).getByRole('textbox',{name:'description'})).toHaveValue('Authorized A');
 await act(async()=>{fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'postManualJournal'}));});
 expect(m.post).toHaveBeenCalledExactlyOnceWith({p_branch_id:'a',p_description:'Authorized A',p_lines:[{account_code:'101',debit:10,credit:0,note:null},{account_code:'201',debit:0,credit:10,note:null}]});
});

it('does not display an empty-success journal result when the current branch read fails',async()=>{
 render(<JournalPage/>);
 await act(async()=>{m.journals[0].resolve({data:null,error:{code:'57014',message:'timeout'}});});
 expect(screen.getByRole('alert')).toHaveTextContent('Could not load journals');
 fireEvent.click(screen.getByRole('button',{name:'Retry'}));
 expect(m.journals.map(r=>r.branch)).toEqual(['a','a']);
 await finishJournal(1,'recovered-journal');expect(screen.getByText('recovered-journal')).toBeInTheDocument();
});

it('ignores an old branch account SELECT after switching to another authorized posting branch',async()=>{
 const root=render(<JournalPage/>);switchBranch(root,'b');
 fireEvent.click(screen.getByRole('button',{name:'postManualJournal'}));
 await finishAccounts(1,'branch-b');await finishAccounts(0,'branch-a');
 expect(screen.getByRole('dialog')).toHaveTextContent('branch-b Debit');
 expect(screen.getByRole('dialog')).not.toHaveTextContent('branch-a Debit');
 expect(m.post).not.toHaveBeenCalled();
});

it('allows a verified current-branch reversal when the existing permission is granted',async()=>{
 m.reverse.mockResolvedValue({data:{success:true},error:null});
 render(<JournalPage/>);await finishJournal(0,'journal-a');
 fireEvent.click(screen.getByRole('button',{name:'view'}));
 await act(async()=>{m.statuses[0].resolve({data:{posting_status:'POSTED',reversal_of:null},error:null});});
 fireEvent.click(screen.getByRole('button',{name:'Reverse entry'}));
 fireEvent.change(screen.getByRole('textbox',{name:'Reversal reason'}),{target:{value:'authorized fixture'}});
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Confirm reversal'}));});
 expect(m.reverse).toHaveBeenCalledExactlyOnceWith({p_entry_id:'journal-a',p_reason:'authorized fixture'});
});

it('invalidates a manual draft and hides posting when the action permission is lost',async()=>{
 const root=render(<JournalPage/>);
 fireEvent.click(screen.getByRole('button',{name:'postManualJournal'}));
 await finishAccounts(0,'branch-a');
 fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox',{name:'description'}),{target:{value:'not authorized after revocation'}});
 m.canPost=false;root.rerender(<JournalPage/>);
 expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'postManualJournal'})).not.toBeInTheDocument();
 expect(m.post).not.toHaveBeenCalled();
 expect(m.accounts).toHaveLength(1);
 expect(m.toast).toHaveBeenCalledWith(expect.stringContaining('closed without posting'),'warning');
});
