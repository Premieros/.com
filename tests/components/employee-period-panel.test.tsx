import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect,it,vi } from 'vitest';
const fake=vi.hoisted(()=>({rpc:vi.fn(),allow:true}));
vi.mock('@/api',()=>({reporting:{getEmployeeReceivablesRecordedPeriod:fake.rpc}}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:'employee-report-test'}})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en'})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>()=>fake.allow}));
vi.mock('@/lib/businessTime',()=>({businessDateISO:()=> '2026-12-03'}));
import { EmployeeReceivablesPeriodPanel } from '@/features/accounting/components/EmployeeReceivablesPeriodPanel';

it('shows recorded period lines, separates zero from undocumented and opens the employee statement',async()=>{
 const statement=vi.fn();
 fake.rpc.mockResolvedValue({error:null,data:{branch_id:'a',from_date:'2026-12-01',to_date:'2026-12-03',basis:'posted_customer_movements_and_legacy_principal',rows:[
  {customer_id:'staff',name:'First staff',recorded_opening:null,period_debit:0,period_credit:20,period_net:-20,recorded_closing:null},
 ]}});
 render(<EmployeeReceivablesPeriodPanel branchId="a" currency="EGP" onStatement={statement}/>);
 fireEvent.click(screen.getByRole('button',{name:'Run period report'}));
 const employee=await screen.findByRole('button',{name:'First staff'});
 const row=employee.closest('tr')!;
 expect(within(row).getAllByText('Not documented')).toHaveLength(2);
 expect(row).toHaveTextContent('0.00');
 fireEvent.click(employee);
 expect(statement).toHaveBeenCalledWith('staff');
 expect(fake.rpc).toHaveBeenLastCalledWith({p_branch_id:'a',p_from_date:'2026-12-01',p_to_date:'2026-12-03'});
});

it('never applies a response from a previous branch or after history permission is lost',async()=>{
 let resolve: (response:unknown)=>void=()=>undefined;
 fake.rpc.mockImplementation(()=>new Promise(r=>{resolve=r;}));
 const noop=()=>undefined;
 const {rerender}=render(<EmployeeReceivablesPeriodPanel branchId="a" currency="EGP" onStatement={noop}/>);
 fireEvent.click(screen.getByRole('button',{name:'Run period report'}));
 rerender(<EmployeeReceivablesPeriodPanel branchId="b" currency="EGP" onStatement={noop}/>);
 await act(async()=>{resolve({error:null,data:{branch_id:'a',from_date:'2026-12-01',to_date:'2026-12-03',basis:'posted_customer_movements_and_legacy_principal',rows:[
  {customer_id:'staff',name:'Previous branch only',recorded_opening:0,period_debit:0,period_credit:0,period_net:0,recorded_closing:0},
 ]}});});
 expect(screen.queryByText('Previous branch only')).not.toBeInTheDocument();
 fake.allow=false;
 rerender(<EmployeeReceivablesPeriodPanel branchId="b" currency="EGP" onStatement={noop}/>);
 expect(screen.queryByRole('button',{name:'Run period report'})).not.toBeInTheDocument();
 fake.allow=true;
});
