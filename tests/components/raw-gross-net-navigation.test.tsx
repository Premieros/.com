import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock=vi.hoisted(()=>({
  legacy:vi.fn(), net:vi.fn(), excel:vi.fn().mockResolvedValue(undefined),
  permissions:new Set(['reports.view','reports.costing','reports.export','history.unlimited']),
  scope:{selectedBranchIds:['branch'],scopeKey:'branch'}, active:'branch',
  branchDirectory:{branches:[{id:'branch',name:'Synthetic branch'},{id:'other',name:'Other branch'}]},
  auth:{user:{id:'test-user'}},
  language:{lang:'en',t:(k:string)=>k},
  settings:{effectiveSettings:()=>({currency:'EGP',timezone:'Africa/Cairo'})},
  history:{unlimited:true,clampRange:(from:string,to:string)=>({from,to})},
  toast:{show:vi.fn()},
  modules:{runtime:{capabilities:new Set(['raw_materials']),dashboard:{sections:new Set(['inventory'])}}},
}));
vi.mock('@/api',()=>({supabase:{from:vi.fn()},costing:{},reporting:{
  getRawMaterialConsumptionReport:mock.legacy,getRecordedRawConsumptionReport:mock.net,
}}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>mock.auth}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>mock.language}));
vi.mock('@/context/SettingsContext',()=>({useSettings:()=>mock.settings}));
vi.mock('@/lib/useBranchFilter',()=>({useBranchFilter:()=>mock.active}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>mock.scope}));
vi.mock('@/hooks/useBranches',()=>({useBranches:()=>mock.branchDirectory}));
vi.mock('@/lib/permissions',()=>{const can=(p:string)=>mock.permissions.has(p);return {useCan:()=>can};});
vi.mock('@/lib/useHistoryAccess',()=>({useHistoryAccess:()=>mock.history}));
vi.mock('@/components/Toast',()=>({useToast:()=>mock.toast}));
vi.mock('@/core/modules/OrganizationModulesContext',()=>({useOrganizationModules:()=>mock.modules}));
vi.mock('@/features/reporting/services/exportReportInBackground',()=>({exportReportInBackground:mock.excel}));
vi.mock('@/features/reporting/services/reportInventoryLoaders',()=>({loadSalesByProductItems:async()=>[]}));
vi.mock('@/features/reporting/services/reportFilterOptions',()=>({loadReportFilterOptions:async()=>({warehouses:[],cashiers:[],customers:[],suppliers:[],products:[],categories:[],tables:[]})}));
import { ReportsPage } from '@/features/reporting/pages/ReportsPage';
import { ConsumptionReportPage } from '@/features/reporting/pages/ConsumptionReportPage';

const period={from:'2026-12-01',to:'2026-12-02'};
const legacyRow={raw_material_id:'fixture-raw',raw_material_name:'Tissue fixture',raw_material_code:'T',unit_name:'piece',
 opening_quantity:10,purchase_quantity:0,transfer_in_quantity:0,transfer_out_quantity:0,sales_consumption_quantity:1,sales_consumption_value:4,
 waste_quantity:0,other_net_quantity:1,closing_quantity:10,closing_value:40};
const netRow={raw_material_id:'fixture-raw',raw_material_name:'Tissue fixture',raw_material_code:'T',unit_name:'piece',
 consumed_quantity:1,returned_quantity:1,net_quantity:0,consumption_value:0,zero_cost_movements:0};
const app=()=> <MemoryRouter initialEntries={['/legacy']}><Routes>
  <Route path="/legacy" element={<ReportsPage standalone controlledReportType="raw_material_consumption" controlledFrom={period.from} controlledTo={period.to}/>}/>
  <Route path="/reports/consumption" element={<ConsumptionReportPage/>}/>
</Routes></MemoryRouter>;
beforeEach(()=>{
  mock.scope={selectedBranchIds:['branch'],scopeKey:'branch'};mock.active='branch';
  mock.permissions=new Set(['reports.view','reports.costing','reports.export','history.unlimited']);
  mock.legacy.mockReset().mockResolvedValue({data:[legacyRow],error:null});
  mock.net.mockReset().mockResolvedValue({data:{...period,branch_id:'branch',history_unlimited:true,pricing_basis:'recorded_ledger',rows:[netRow],summary:{count:1,total:0,zero_cost_movements:0,fingerprint:'0'.repeat(32)}},error:null});
  mock.excel.mockClear();
});
describe('Raw movement gross versus recorded net report',()=>{
  it('keeps gross issue 1 and closing stock 10, then navigates the same authorized period to net 0 after a returned unit',async()=>{
    render(app());
    await waitFor(()=>{
      expect(screen.getByTestId('report-source-summary')).toHaveTextContent('Gross consumption value before returns and voids');
      expect(screen.getByTestId('report-source-summary')).toHaveTextContent('Sales Consumption Qty is gross issued quantity');
      expect(screen.getByTestId('raw-consumption-net-link')).toBeVisible();
    });
    const legacy=within(screen.getByTestId('reports-mobile-results'));
    const legacyRaw=await legacy.findByText('Tissue fixture');
    const legacyCells=within(legacyRaw.closest('tr')!).getAllByRole('cell');
    const headers=legacy.getAllByRole('columnheader');
    const grossIndex=headers.findIndex(header=>header.textContent?.includes('Sales Consumption Qty'));
    expect(grossIndex).toBeGreaterThanOrEqual(0);
    expect(legacyCells[grossIndex]).toHaveTextContent(/^1$/);
    expect(mock.legacy).toHaveBeenCalledTimes(1);
    expect(mock.legacy).toHaveBeenCalledWith({p_branch_id:'branch',p_from_date:period.from,p_to_date:period.to});
    expect(mock.net).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Export'}));
    fireEvent.click(within(screen.getByRole('dialog',{name:'Export report'})).getByRole('button',{name:'Excel export'}));
    await waitFor(()=>expect(mock.excel).toHaveBeenCalledWith(expect.objectContaining({
      data:[expect.objectContaining({'Sales Consumption Qty':1,'Other Net Qty':1,'Closing Qty':10})],
      sourceNote:expect.stringContaining('gross issues before returns and voids'),
    }),expect.any(AbortSignal)));
    expect(mock.legacy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('raw-consumption-net-link'));
    await waitFor(()=>expect(mock.net).toHaveBeenCalledWith({p_branch_id:'branch',p_from_date:period.from,p_to_date:period.to,p_page:0,p_page_size:100}));
    const net=within(await screen.findByTestId('recorded-raw-consumption'));
    const raw=await net.findByText('Tissue fixture');
    const cells=within(raw.closest('tr')!).getAllByRole('cell');
    expect(cells.map(cell=>cell.textContent)).toEqual(['Tissue fixture','T','piece','1','1','0','0.00']);
    expect(net.getByRole('columnheader',{name:'Net quantity'})).toBeVisible();
    expect(mock.net).toHaveBeenCalledTimes(1);
    expect(mock.legacy).toHaveBeenCalledTimes(1);
  });
  it('does not offer a single-branch net report shortcut for a multi-branch selection',async()=>{
    mock.scope={selectedBranchIds:['branch','other'],scopeKey:'branch,other'};render(app());
    await waitFor(()=>{
      expect(screen.getByTestId('report-source-summary')).toHaveTextContent('Sales Consumption Qty is gross issued quantity');
      expect(within(screen.getByTestId('reports-mobile-results')).getAllByText('Tissue fixture')).toHaveLength(2);
    });
    expect(mock.legacy).toHaveBeenCalledTimes(2);
    expect(mock.legacy).toHaveBeenCalledWith({p_branch_id:'branch',p_from_date:period.from,p_to_date:period.to});
    expect(mock.legacy).toHaveBeenCalledWith({p_branch_id:'other',p_from_date:period.from,p_to_date:period.to});
    expect(screen.queryByTestId('raw-consumption-net-link')).toBeNull();
    expect(mock.net).not.toHaveBeenCalled();
  });
  it('withholds the recorded net report when independent costing permission is absent',()=>{
    mock.permissions.delete('reports.costing');
    render(<MemoryRouter initialEntries={['/reports/consumption?type=recorded_raw_consumption&from=2026-12-01&to=2026-12-02&autorun=1']}><ConsumptionReportPage/></MemoryRouter>);
    expect(screen.getByRole('alert')).toHaveTextContent('No consumption reports are available');
    expect(screen.queryByTestId('recorded-raw-consumption')).toBeNull();
    expect(mock.net).not.toHaveBeenCalled();
    expect(mock.legacy).not.toHaveBeenCalled();
  });
});
