import { fireEvent,render,screen,within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe,expect,it,vi } from 'vitest';
const mocked=vi.hoisted(()=>({excel:vi.fn().mockResolvedValue(undefined),from:vi.fn(), branches:[{id:'branch',name:'Branch'}], selected:['branch']}));
vi.mock('@/api',()=>({supabase:{from:mocked.from},costing:{},reporting:{}}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:'test-user'}})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en',t:(k:string)=>k})}));
vi.mock('@/context/SettingsContext',()=>({useSettings:()=>({effectiveSettings:()=>({currency:'EGP',timezone:'Africa/Cairo'})})}));
vi.mock('@/lib/useBranchFilter',()=>({useBranchFilter:()=> 'branch'}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>({selectedBranchIds:mocked.selected,scopeKey:'branch'})}));
vi.mock('@/hooks/useBranches',()=>({useBranches:()=>({branches:mocked.branches})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>()=>true}));
vi.mock('@/lib/useHistoryAccess',()=>({useHistoryAccess:()=>({unlimited:true,clampRange:(from:string,to:string)=>({from,to})})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:vi.fn()})}));
vi.mock('@/features/reporting/services/exportReportInBackground',()=>({exportReportInBackground:mocked.excel}));
vi.mock('@/features/reporting/services/reportInventoryLoaders',()=>({loadSalesByProductItems:async()=>[]}));
vi.mock('@/features/reporting/services/reportFilterOptions',()=>({loadReportFilterOptions:async()=>({warehouses:[],cashiers:[],customers:[],suppliers:[],products:[],categories:[],tables:[]})}));
import { ReportsPage } from '@/features/reporting/pages/ReportsPage';

describe('Sales by Product saved modifier view',()=>{
 it('runs from report filters and exports the displayed saved lines and their source',async()=>{
  const builder={select:vi.fn(),in:vi.fn(),gte:vi.fn(),lt:vi.fn(),order:vi.fn(),limit:vi.fn().mockResolvedValue({
   error:null,data:[{id:'line',product_id:'product',product_name_snapshot:'Original line product',unit_name:'piece',quantity:2,refunded_quantity:1,total:40,refunded_amount:20,sale:{branch_id:'branch'},modifier_option_ids:['option'],modifiers_snapshot:[{group_id:'group',option_id:'option',option_name:'Saved',option_name_en:'Saved cheese',price_delta:0}]}],
  })};
  for(const key of ['select','in','gte','lt','order'] as const) builder[key].mockReturnValue(builder);
  mocked.from.mockReturnValue(builder);
  render(<MemoryRouter><ReportsPage standalone controlledReportType="sales_by_product" controlledFrom="2026-12-01" controlledTo="2026-12-02"/></MemoryRouter>);
  const columns = screen.getByRole('button', { name: 'Columns' });
  expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
  fireEvent.click(columns);
  const columnDialog = screen.getByRole('dialog', { name: 'Columns and output' });
  expect(within(columnDialog).queryByRole('button', { name: /excel/i })).not.toBeInTheDocument();
  fireEvent.keyDown(document,{key:'Escape'});
  expect(screen.queryByRole('dialog',{name:'Columns and output'})).not.toBeInTheDocument();
  const filters=screen.getByRole('button',{name:/filters/i});
  fireEvent.click(filters);
  fireEvent.click(await screen.findByRole('checkbox',{name:'Group by recorded modifiers'}));
  fireEvent.click(screen.getByRole('button',{name:'Apply'}));
  expect((await screen.findAllByText('Saved cheese')).length).toBeGreaterThan(0);
  expect(screen.getByRole('note')).toHaveTextContent('saved invoice lines');
  const exportMenu = screen.getByRole('button', { name: 'Export' });
  expect(exportMenu).toBeEnabled();
  fireEvent.click(exportMenu);
  const exports = screen.getByRole('dialog', { name: 'Export report' });
  expect(within(exports).getAllByRole('button', { name: 'Excel export' })).toHaveLength(1);
  fireEvent.click(within(exports).getByRole('button', { name: 'Excel export' }));
  expect(mocked.excel).toHaveBeenCalledWith(expect.objectContaining({
   data:[expect.objectContaining({Product:'Original line product','Recorded Modifiers':'Saved cheese','Net Quantity':1,'Recorded Line Net':20})],
   sourceNote:expect.stringContaining('saved invoice lines'),
  }), expect.any(AbortSignal));
 });
});
