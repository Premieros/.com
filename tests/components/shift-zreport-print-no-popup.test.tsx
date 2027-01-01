// @vitest-environment jsdom
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { act,cleanup,fireEvent,render,screen,waitFor,within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { formatCurrency, formatFinancialCurrency } from '@/lib/format';
import type { ShiftClosingSummary } from '@/features/trade/services/shiftClosingReport';
const m=vi.hoisted(()=>({
  report:vi.fn(),day:vi.fn(),close:vi.fn(),active:vi.fn(),cloud:vi.fn(),native:vi.fn(),show:vi.fn(),authEvent:vi.fn(),
  bridge:false,cloudEnabled:false,actor:'cashier1',selected:['branch1'],permissions:():boolean=>true,
}));
const shift={id:'shift1',branch_id:'branch1',cashier_id:'cashier1',opened_at:'2026-12-30T07:00:00Z',closed_at:'2026-12-30T10:00:00Z',
  opening_amount:10,expected_amount:123,actual_amount:123,difference:0,status:'closed',notes:null,created_at:'2026-12-30T07:00:00Z'};
const summary:ShiftClosingSummary={shiftId:'shift1',branchId:'branch1',branchName:'CI Restaurant',cashierName:'CI cashier',
  openedAt:shift.opened_at,closedAt:shift.closed_at,openingAmount:10,expectedAmount:123,actualAmount:123,difference:0,notes:'test snapshot',
  totalInvoices:1,grossSales:113,totalDiscounts:0,returns:0,voids:0,expenses:0,netRevenue:113,totalTaxes:0,netSales:113,avgTicket:113,
  orderTypes:[],paymentMethods:[{method:'cash',label:'Cash',count:1,total:113}],productsSold:[],ingredientsConsumed:[]};
const rows=[shift];const branches=[{id:'branch1',name:'CI Restaurant'}];
vi.mock('@/api',()=>({supabase:{from:()=>({select:async()=>({data:[],error:null})}),auth:{onAuthStateChange:(cb:unknown)=>{m.authEvent(cb);return {data:{subscription:{unsubscribe:vi.fn()}}};}}},
  shifts:{close:m.close,getCurrentBusinessDay:async()=>({data:{success:true,business_date:'2026-12-30'},error:null})},pos:{getActiveShift:m.active}}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:m.actor,is_active:true,branch_id:'branch1'},session:{user:{id:m.actor},access_token:'synthetic'},loading:false})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({t:(k:string)=>k,lang:'en',dir:'ltr'})}));
vi.mock('@/context/SettingsContext',()=>({useSettings:()=>({effectiveSettings:()=>({currency:'EGP'}),branchSettingsMap:{},autoCloseReviews:{}})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:m.show})}));
vi.mock('@/lib/useBranchFilter',()=>({useBranchFilter:()=>m.selected[0]}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>({selectedBranchIds:m.selected,branches,selectedBranchSet:new Set(m.selected)})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>m.permissions}));
vi.mock('@/lib/useHistoryAccess',()=>({useHistoryAccess:()=>({minIso:null})}));
vi.mock('@/hooks/useBranches',()=>({useBranches:()=>({branches})}));
vi.mock('@/hooks/useMovementActors',()=>({useMovementActors:()=>({column:()=>({key:'actor',header:'actor',render:()=>''})})}));
vi.mock('@/hooks/usePaginatedRows',()=>({usePaginatedRows:()=>({rows,loading:false,error:null,total:1,hasMore:false,loadMore:vi.fn(),loadingMore:false,refresh:vi.fn()})}));
vi.mock('@/features/trade/services/shiftClosingFinancials',()=>({fetchShiftClosingReportServer:m.report}));
vi.mock('@/features/trade/services/dayClosingReport',()=>({fetchDayClosingReportServer:m.day,buildA4DayClosingReportHtml:()=>'<html><body onload="window.print()">Day snapshot</body></html>'}));
vi.mock('@/features/pos/services/cloudPrint',()=>({enqueueCloudReportPrint:m.cloud}));
vi.mock('@/features/pos/services/printMode',()=>({isCloudPrintConfiguredForBranch:()=>m.cloudEnabled}));
vi.mock('@/features/pos/services/portablePrint',()=>({portableBridge:()=>m.bridge?{}:undefined,printPortableDocument:m.native}));
import { setActiveBranchId } from '@/lib/activeBranch';
import { ShiftsPage } from '@/features/trade/pages/ShiftsPage';
import { ShiftModal } from '@/features/pos/components/shift/ShiftModal';
import { enqueueAutomaticShiftZReport } from '@/features/trade/services/automaticShiftPrint';
import { requestThermalShiftReportPrint } from '@/features/trade/services/shiftReportPrint';
beforeEach(()=>{vi.resetAllMocks();rows.splice(0,rows.length,shift);m.active.mockResolvedValue({data:{open:true,shift:{id:shift.id,expected:123}},error:null});m.bridge=false;m.cloudEnabled=false;m.actor='cashier1';m.selected=['branch1'];m.permissions=()=>true;setActiveBranchId('branch1');m.report.mockResolvedValue(summary);m.close.mockResolvedValue({data:{success:true},error:null});m.day.mockResolvedValue({branchId:'branch1',businessDate:'2026-12-30'});m.native.mockResolvedValue({success:true,state:'accepted'});m.cloud.mockResolvedValue({accepted:true});vi.spyOn(window,'open').mockReturnValue(null);});
afterEach(()=>{cleanup();const modal=document.querySelector('[data-shift-print-preview]');if(modal){fireEvent.click(modal.querySelectorAll('button')[0]);}vi.restoreAllMocks();});
const page=()=>render(<MemoryRouter><ShiftsPage/></MemoryRouter>);
const scope={actorId:'cashier1',current:()=>true};
const openPreview=()=>screen.findByRole('dialog',{name:'Closing report preview'});
const clickPrint=async()=>{
  const overlay=await openPreview();
  const frame=overlay.querySelector('iframe')!;
  fireEvent.load(frame);
  const spy=vi.spyOn(frame.contentWindow!,'print').mockImplementation(()=>{});
  const button=screen.getByRole('button',{name:'Print'});
  fireEvent.click(button);fireEvent.click(button);expect(spy).toHaveBeenCalledOnce();
  return frame;
};
describe('Z report does not require popup permission',()=>{
  it('actual shifts page async thermal Z loads a sandboxed explicit print, never opens popup',async()=>{
    page();fireEvent.click(screen.getAllByTitle('Print Thermal Z-Report')[0]);const frame=await clickPrint();
    expect(frame.srcdoc).toContain('CI Restaurant');expect(frame.srcdoc).toContain('Z-REPORT');expect(frame.srcdoc).not.toContain('onload="window.print');
    expect(frame.getAttribute('sandbox')).toBe('allow-same-origin allow-modals');expect(window.open).not.toHaveBeenCalled();expect(m.native).not.toHaveBeenCalled();expect(m.cloud).not.toHaveBeenCalled();
  });
  it('actual shifts page F2 sends one thermal Z to its mapped cashier even with cloud on',async()=>{
    m.bridge=true;m.cloudEnabled=true;page();fireEvent.click(screen.getAllByTitle('Print Thermal Z-Report')[0]);
    await waitFor(()=>expect(m.native).toHaveBeenCalledOnce());
    expect(m.native).toHaveBeenCalledWith(expect.objectContaining({branchId:'branch1',station:'cashier',key:expect.stringMatching(/^zreport:shift1:/),allowManualPreview:false,html:expect.stringContaining('CI Restaurant')}));
    expect(m.cloud).not.toHaveBeenCalled();expect(window.open).not.toHaveBeenCalled();
  });
  it('actual A4 and day preview never sends thermal native jobs',async()=>{
    m.bridge=true;page();fireEvent.click(screen.getAllByTitle('Print A4 Full Closing Report')[0]);await clickPrint();
    expect(m.native).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Close'}));
    fireEvent.click(screen.getByRole('button',{name:'Full Day Report'}));await clickPrint();
    expect(m.native).not.toHaveBeenCalled();expect(window.open).not.toHaveBeenCalled();
  });
  it('stale branch during async fetch or visible preview cannot request print',async()=>{
    const view=page();let finish!:(v:ShiftClosingSummary)=>void;m.report.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const switchBranch=(id:string)=>{
      act(()=>setActiveBranchId(id));m.selected=[id];
      view.rerender(<MemoryRouter><ShiftsPage/></MemoryRouter>);
    };
    fireEvent.click(screen.getAllByTitle('Print Thermal Z-Report')[0]);switchBranch('branch2');await act(async()=>finish(summary));
    expect(document.querySelector('[data-shift-print-preview]')).toBeNull();
    switchBranch('branch1');fireEvent.click(screen.getAllByTitle('Print Thermal Z-Report')[0]);await openPreview();
    switchBranch('branch2');expect(document.querySelector('[data-shift-print-preview]')).toBeNull();
  });
  it('retires a pending report when the shifts workspace unmounts',async()=>{
    const view=page();let finish!:(v:ShiftClosingSummary)=>void;
    m.report.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    fireEvent.click(screen.getAllByTitle('Print Thermal Z-Report')[0]);
    view.unmount();await act(async()=>finish(summary));
    expect(document.querySelector('[data-shift-print-preview]')).toBeNull();
    expect(m.native).not.toHaveBeenCalled();expect(m.cloud).not.toHaveBeenCalled();
  });
  it('dismisses an existing preview immediately on permission revocation or unmount',async()=>{
    const view=page();fireEvent.click(screen.getAllByTitle('Print Thermal Z-Report')[0]);await openPreview();
    m.permissions=()=>false;
    view.rerender(<MemoryRouter><ShiftsPage/></MemoryRouter>);
    expect(document.querySelector('[data-shift-print-preview]')).toBeNull();
    m.permissions=()=>true;view.rerender(<MemoryRouter><ShiftsPage/></MemoryRouter>);
    fireEvent.click(screen.getAllByTitle('Print Thermal Z-Report')[0]);await openPreview();
    view.unmount();expect(document.querySelector('[data-shift-print-preview]')).toBeNull();
  });
  it('a closed summary never substitutes local counted cash or notes for recorded values',async()=>{
    render(<ShiftModal isOpen onClose={vi.fn()} branchId="branch1" activeShift={{id:'shift1',expected:123,opened_at:shift.opened_at,opening_amount:10}} currency="EGP" onShiftClosed={vi.fn()}/>);
    const btn=await screen.findByRole('button',{name:'Print Thermal Z-Report'});
    fireEvent.change(screen.getByPlaceholderText('0.00'),{target:{value:'987654'}});
    fireEvent.change(screen.getByPlaceholderText('Any closing remarks...'),{target:{value:'local-only-note'}});
    fireEvent.click(btn);const overlay=await openPreview();const frame=overlay.querySelector('iframe')!;
    expect(frame.srcdoc).toContain('Actual recorded cash count');
    expect(frame.srcdoc).toContain(formatFinancialCurrency(summary.actualAmount,'EGP','en'));
    expect(frame.srcdoc).not.toContain(formatFinancialCurrency(987654,'EGP','en'));
    expect(frame.srcdoc).not.toContain('local-only-note');
    fireEvent.click(within(overlay).getByRole('button',{name:'Close'}));
    fireEvent.click(screen.getByRole('button',{name:'Full A4 Closing Report'}));
    const a4=(await openPreview()).querySelector('iframe')!;
    expect(a4.srcdoc).toContain(formatFinancialCurrency(summary.actualAmount,'EGP','en'));
    expect(a4.srcdoc).not.toContain(formatFinancialCurrency(987654,'EGP','en'));
    expect(a4.srcdoc).toContain('test snapshot');expect(a4.srcdoc).not.toContain('local-only-note');
  });
  it('closing the POS dialog retires its manual report preview even without a branch change',async()=>{
    const props={onClose:vi.fn(),branchId:'branch1',activeShift:{id:'shift1',expected:123,opened_at:shift.opened_at,opening_amount:10},currency:'EGP',onShiftClosed:vi.fn()};
    const view=render(<ShiftModal {...props} isOpen/>);
    fireEvent.click(await screen.findByRole('button',{name:'Print Thermal Z-Report'}));await openPreview();
    view.rerender(<ShiftModal {...props} isOpen={false}/>);
    expect(document.querySelector('[data-shift-print-preview]')).toBeNull();
  });
  it('POS shift modal uses same in-app preview with operator-entered values intact',async()=>{
    render(<ShiftModal isOpen onClose={vi.fn()} branchId="branch1" activeShift={{id:'shift1',expected:123,opened_at:shift.opened_at,opening_amount:10}} currency="EGP" onShiftClosed={vi.fn()}/>);
    const btn=await screen.findByRole('button',{name:'Print Thermal Z-Report'});fireEvent.click(btn);const frame=await clickPrint();expect(frame.srcdoc).toContain('CI Restaurant');expect(window.open).not.toHaveBeenCalled();
  });
  it('POS modal directly prints F2 thermal Z when the popup is blocked',async()=>{
    m.bridge=true;
    render(<ShiftModal isOpen onClose={vi.fn()} branchId="branch1" activeShift={{id:'shift1',expected:123,opened_at:shift.opened_at,opening_amount:10}} currency="EGP" onShiftClosed={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('button',{name:'Print Thermal Z-Report'}));
    await waitFor(()=>expect(m.native).toHaveBeenCalledOnce());
    expect(m.native).toHaveBeenCalledWith(expect.objectContaining({branchId:'branch1',station:'cashier',allowManualPreview:false}));
    expect(window.open).not.toHaveBeenCalled();expect(document.querySelector('[data-shift-print-preview]')).toBeNull();
  });
  it('a delayed successful POS close cannot print after leaving and returning to its branch',async()=>{
    m.cloudEnabled=true;
    let finish!:(v:{data:{success:boolean};error:null})=>void;
    m.close.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const props={onClose:vi.fn(),branchId:'branch1',activeShift:{id:'shift1',expected:123,opened_at:shift.opened_at,opening_amount:10},currency:'EGP',onShiftClosed:vi.fn()};
    const view=render(<ShiftModal {...props} isOpen/>);
    await screen.findByRole('button',{name:'Print Thermal Z-Report'});
    fireEvent.change(screen.getByPlaceholderText('0.00'),{target:{value:'123'}});
    fireEvent.click(screen.getByRole('button',{name:'Close Shift'}));
    expect(m.close).toHaveBeenCalledOnce();
    act(()=>setActiveBranchId('branch2'));
    view.rerender(<ShiftModal {...props} branchId="branch2" isOpen/>);
    act(()=>setActiveBranchId('branch1'));
    view.rerender(<ShiftModal {...props} isOpen/>);
    await screen.findByRole('button',{name:'Print Thermal Z-Report'});
    m.report.mockClear();
    await act(async()=>finish({data:{success:true},error:null}));
    await waitFor(()=>expect(props.onShiftClosed).toHaveBeenCalledOnce());
    expect(m.report).not.toHaveBeenCalled();expect(m.cloud).not.toHaveBeenCalled();expect(m.native).not.toHaveBeenCalled();
    expect(document.querySelector('[data-shift-print-preview]')).toBeNull();
  });
  it('a current successful POS close keeps its automatic preview when the closing dialog hides',async()=>{
    m.actor='auto-modal-current';
    const props={onClose:vi.fn(),branchId:'branch1',activeShift:{id:'shift1',expected:123,opened_at:shift.opened_at,opening_amount:10},currency:'EGP',onShiftClosed:vi.fn()};
    const view=render(<ShiftModal {...props} isOpen/>);
    await screen.findByRole('button',{name:'Print Thermal Z-Report'});
    fireEvent.change(screen.getByPlaceholderText('0.00'),{target:{value:'123'}});
    fireEvent.click(screen.getByRole('button',{name:'Close Shift'}));
    await waitFor(()=>expect(props.onClose).toHaveBeenCalledOnce());
    await openPreview();
    view.rerender(<ShiftModal {...props} isOpen={false} activeShift={null}/>);
    expect(document.querySelector('[data-shift-print-preview]')).not.toBeNull();
    view.unmount();expect(document.querySelector('[data-shift-print-preview]')).toBeNull();
  });
  it('a changed authenticated user dismisses the report before any print',async()=>{
    page();fireEvent.click(screen.getAllByTitle('Print Thermal Z-Report')[0]);await openPreview();
    act(()=>m.authEvent.mock.calls[0][0]('SIGNED_OUT',null));
    expect(document.querySelector('[data-shift-print-preview]')).toBeNull();expect(m.native).not.toHaveBeenCalled();
  });
  it('automatic native success is submitted once with the stable close key',async()=>{
    m.bridge=true;
    const args={shiftId:'shift1',branchId:'branch1',currency:'EGP',lang:'en' as const,scope:{...scope,actorId:'auto-ok'}};
    expect((await enqueueAutomaticShiftZReport(args)).accepted).toBe(true);
    expect((await enqueueAutomaticShiftZReport(args)).accepted).toBe(true);
    expect(m.native).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({key:'zreport:auto:shift1',station:'cashier',allowManualPreview:false}));
  });
  it('automatic non-cloud F2 uses stable close intent, unknown native outcome never falls back',async()=>{
    m.bridge=true;m.native.mockResolvedValueOnce({success:false,state:'unknown',error:'PRINT_OUTCOME_UNKNOWN'});
    const call=()=>enqueueAutomaticShiftZReport({shiftId:'shift1',branchId:'branch1',currency:'EGP',lang:'en',scope});
    expect(await call()).toEqual({accepted:false,error:'PRINT_OUTCOME_UNKNOWN'});expect(await call()).toEqual({accepted:false,error:'PRINT_OUTCOME_UNKNOWN'});
    expect(m.native).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({key:'zreport:auto:shift1',allowManualPreview:false}));expect(m.cloud).not.toHaveBeenCalled();expect(window.open).not.toHaveBeenCalled();
  });
  it('ordinary automatic cloud queue keeps stable existing key, no popup',async()=>{
    m.cloudEnabled=true;const res=await enqueueAutomaticShiftZReport({shiftId:'shift1',branchId:'branch1',currency:'EGP',lang:'en',scope:{...scope,actorId:'another'}});
    expect(res.accepted).toBe(true);expect(m.cloud).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({idempotencyKey:'zreport:auto:shift1',branchId:'branch1'}));expect(window.open).not.toHaveBeenCalled();
  });
  it('ordinary auto print exposes the explicit in-app preview and no window',async()=>{
    const res=await enqueueAutomaticShiftZReport({shiftId:'shift1',branchId:'branch1',currency:'EGP',lang:'en',scope:{...scope,actorId:'browser-cashier'}});
    expect(res).toMatchObject({accepted:true,preview:true});await clickPrint();expect(window.open).not.toHaveBeenCalled();
  });
  it('native report cannot target a different active branch',async()=>{
    m.bridge=true;setActiveBranchId('branch2');const res=await requestThermalShiftReportPrint({summary,currency:'EGP',lang:'en',scope:{...scope,actorId:'other'}});
    expect(res.accepted).toBe(false);expect(m.native).not.toHaveBeenCalled();expect(m.cloud).not.toHaveBeenCalled();
  });
});


it('does not use stale stored/opening cash or open a close form when live shift verification fails',async()=>{
  rows.splice(0,rows.length,{...shift,status:'open',closed_at:null,actual_amount:null} as unknown as typeof shift);
  m.active.mockResolvedValue({data:null,error:{message:'fixture read failure'}});
  page();
  fireEvent.click((await screen.findAllByTitle('closeShift'))[0]);
  await waitFor(()=>expect(m.show).toHaveBeenCalledWith(expect.stringContaining('verify the current shift'),'error'));
  expect(screen.queryByRole('dialog',{name:'closeShift'})).toBeNull();
  expect(m.close).not.toHaveBeenCalled();
});
it('manual close requires an explicitly entered actual amount, preserves valid zero expected and negative counted cash',async()=>{
  rows.splice(0,rows.length,{...shift,status:'open',closed_at:null,actual_amount:null} as unknown as typeof shift);
  m.active.mockResolvedValue({data:{open:true,shift:{id:shift.id,expected:0}},error:null});
  page();fireEvent.click((await screen.findAllByTitle('closeShift'))[0]);
  const dialog=await screen.findByRole('dialog',{name:'closeShift'});
  const input=within(dialog).getByLabelText(/Actual drawer balance/i);
  expect(input).toHaveValue(null);
  const confirm=within(dialog).getByRole('button',{name:'closeShift'});
  expect(confirm).toBeDisabled();
  fireEvent.change(input,{target:{value:'-5'}});
  fireEvent.click(confirm);
  await waitFor(()=>expect(m.close).toHaveBeenCalledWith(expect.objectContaining({p_shift_id:shift.id,p_actual_amount:-5})));
});
it('POS close shows verified expected zero rather than nonzero opening if detailed report is unavailable',async()=>{
 m.report.mockRejectedValueOnce(new Error('fixture report unavailable'));
 render(<ShiftModal isOpen onClose={vi.fn()} branchId="branch1" activeShift={{id:'shift1',expected:0,opened_at:shift.opened_at,opening_amount:10}} currency="EGP" onShiftClosed={vi.fn()}/>);
 const label=await screen.findByText('Expected Cash');
 expect(label.parentElement?.textContent).toBe('Expected Cash'+formatCurrency(0,'EGP','en'));
});

it('retires delayed close verification after ordinary branch selection changes',async()=>{
 rows.splice(0,rows.length,{...shift,status:'open',closed_at:null,actual_amount:null} as unknown as typeof shift);
 const view=page();await waitFor(()=>expect(m.active).toHaveBeenCalled());
 let finish!:(value:unknown)=>void;
 m.active.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 fireEvent.click((await screen.findAllByTitle('closeShift'))[0]);
 act(()=>{m.selected=['branch2'];setActiveBranchId('branch2');});
 view.rerender(<MemoryRouter><ShiftsPage/></MemoryRouter>);
 act(()=>{m.selected=['branch1'];setActiveBranchId('branch1');});
 view.rerender(<MemoryRouter><ShiftsPage/></MemoryRouter>);
 await act(async()=>finish({data:{open:true,shift:{id:shift.id,expected:0}},error:null}));
 expect(screen.queryByRole('dialog',{name:'closeShift'})).toBeNull();expect(m.close).not.toHaveBeenCalled();
});
it('rejects mismatched active shift response instead of using stored expected',async()=>{
 rows.splice(0,rows.length,{...shift,status:'open',closed_at:null,actual_amount:null} as unknown as typeof shift);
 m.active.mockResolvedValue({data:{open:true,shift:{id:'other-fixture',expected:0}},error:null});
 page();fireEvent.click((await screen.findAllByTitle('closeShift'))[0]);
 await waitFor(()=>expect(m.show).toHaveBeenCalledWith(expect.stringContaining('verify the current shift'),'error'));
 expect(screen.queryByRole('dialog',{name:'closeShift'})).toBeNull();expect(m.close).not.toHaveBeenCalled();
});
