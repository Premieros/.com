// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({
  rpc:vi.fn(), branch:'branch-a', can:()=>true, printers:vi.fn(), routes:vi.fn(), saveRoute:vi.fn(),
  from:vi.fn(), upsert:vi.fn(), select:vi.fn(), single:vi.fn(),
  bridge: null as null | object,
}));
vi.mock('@/lib/useBranchFilter',()=>({useBranchFilter:()=>m.branch}));
vi.mock('@/lib/permissions',()=>({useCan:()=>m.can}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en'})}));
vi.mock('@/api/rpc',()=>({rpc:m.rpc}));
vi.mock('@/api',()=>({supabase:{from:m.from}}));
vi.mock('@/features/pos/services/portablePrint',()=>({
  portableBridge:()=>m.bridge,
  portableScope:async(branchId:string,station:string,stationId?:string)=>({branchId,station,...(stationId?{stationId}:{})}),
  printPortableDocument:vi.fn(),
}));
import { PortablePrinterSettings } from '@/features/pos/components/settings/PortablePrinterSettings';
beforeEach(()=>{
  vi.resetAllMocks();
  m.rpc.mockResolvedValue({data:null,error:{code:'PGRST202'}});
  m.bridge={printers:m.printers,routes:m.routes,saveRoute:m.saveRoute};
  m.printers.mockResolvedValue({success:true,printers:[{name:'Printer 1'}]});
  m.routes.mockResolvedValue({success:true,routes:{
    kitchen:{name:'Printer 1',width:80},cashier:{name:'Printer 1',width:80},
  }});
  m.saveRoute.mockResolvedValue({success:true});
  m.from.mockReturnValue({upsert:m.upsert});m.upsert.mockReturnValue({select:m.select});
  m.select.mockReturnValue({single:m.single});
  m.single.mockResolvedValue({data:{remote_kitchen_print_enabled:true},error:null});
});
afterEach(cleanup);
async function save(station:string){
  render(<PortablePrinterSettings />);
  const row=screen.getByLabelText(station).parentElement!;
  const button=within(row).getByRole('button',{name:'Save'}) as HTMLButtonElement;
  await waitFor(()=>expect(button.disabled).toBe(false));
  fireEvent.click(button);
}
describe('automatic remote kitchen printing',()=>{
  it('enables only the active branch after its kitchen route is saved',async()=>{
    await save('Kitchen');
    await screen.findByText('Kitchen printer saved. Phone printing is enabled for this branch.');
    expect(m.saveRoute).toHaveBeenCalledWith(expect.objectContaining({branchId:'branch-a',station:'kitchen'}));
    expect(m.from).toHaveBeenCalledWith('branch_settings');
    expect(m.upsert).toHaveBeenCalledExactlyOnceWith(
      {branch_id:'branch-a',remote_kitchen_print_enabled:true},{onConflict:'branch_id'},
    );
    expect(m.saveRoute.mock.invocationCallOrder[0]).toBeLessThan(m.upsert.mock.invocationCallOrder[0]);
  });
  it('does not enable phone printing for cashier routes',async()=>{
    await save('Cashier');
    await screen.findByText('Printer saved on this device for the active branch.');
    expect(m.from).not.toHaveBeenCalled();
  });
  it('does not enable phone printing when Windows rejects saving the route',async()=>{
    m.saveRoute.mockResolvedValue({success:false,error:'PRINTER_NOT_FOUND'});
    await save('Kitchen');await screen.findByText('PRINTER_NOT_FOUND');
    expect(m.from).not.toHaveBeenCalled();
  });
  it('reports partial failure rather than claiming remote printing is enabled',async()=>{
    m.single.mockResolvedValue({data:null,error:{code:'42501'}});
    await save('Kitchen');await screen.findByText(/Phone printing could not be confirmed/i);
    expect(m.saveRoute).toHaveBeenCalledOnce();
  });
});

it('shows separate real station names and saves the selected station UUID on bridge v3',async()=>{
  const grill='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const prep='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  Object.assign(m.bridge!,{version:3});
  m.rpc.mockResolvedValueOnce({data:{version:1,enabled:false,stations:[
    {id:grill,station:'kitchen',code:'grill',nameEn:'Grill',nameAr:'المشويات'},
    {id:prep,station:'kitchen',code:'kit',nameEn:'Prep',nameAr:'المطبخ'},
  ]},error:null}).mockResolvedValue({data:{success:true},error:null});
  render(<PortablePrinterSettings />);
  const field=await screen.findByLabelText('Grill');
  expect(await screen.findByLabelText('Prep')).toBeTruthy();
  fireEvent.change(field,{target:{value:'Printer 1'}});
  fireEvent.click(within(field.parentElement!).getByRole('button',{name:'Save'}));
  await screen.findByText(/Station printer saved/);
  expect(m.saveRoute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({branchId:'branch-a',station:'kitchen',stationId:grill}));
  expect(m.rpc).toHaveBeenCalledWith('desktop_portable_enable_exact_station',{p_branch_id:'branch-a',p_station_id:grill});
});

it('shows waiting and deferred cancellation review as separate exact-station counts',async()=>{
  const grill='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  Object.assign(m.bridge!,{version:3});
  m.rpc.mockResolvedValueOnce({data:{version:1,enabled:true,stations:[
    {id:grill,station:'kitchen',code:'grill',nameEn:'Grill',nameAr:'المشويات',pending:2,review:3},
  ]},error:null}).mockResolvedValue({data:{success:true},error:null});
  render(<PortablePrinterSettings />);
  const row=(await screen.findByLabelText('Grill')).parentElement!;
  expect(within(row).getByText('Waiting jobs: 2')).toBeTruthy();
  expect(within(row).getByText('Void review: 3')).toBeTruthy();
  expect(m.saveRoute).not.toHaveBeenCalled();
});
