// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({rpc:vi.fn(),session:vi.fn()}));
vi.mock('@/lib/activeBranch',()=>({getActiveBranchId:()=> '11111111-1111-4111-8111-111111111111'}));
vi.mock('@/api/rpc',()=>({rpc:mocks.rpc}));
vi.mock('@/api',()=>({supabase:{auth:{getSession:mocks.session}}}));
import { printPortableDocument, withPortableInvoiceBarcode } from '@/features/pos/services/portablePrint';

const job={branchId:'11111111-1111-4111-8111-111111111111',station:'kitchen' as const,key:'order:1',html:'<body dir="rtl">اختبار</body>'};
afterEach(()=>{
  delete (window as Window & {premierPortable?:unknown}).premierPortable;
  document.body.innerHTML='';vi.clearAllMocks();
});
function bridge(print:ReturnType<typeof vi.fn>,resolve=vi.fn().mockResolvedValue({success:true,route:{name:'XP-80',width:80}})) {
  (window as Window & {premierPortable?:unknown}).premierPortable={version:1,resolve,print};
}
describe('portable printing',()=>{
  it('reserves, marks started, sends exact printer and records acceptance once',async()=>{
    mocks.rpc.mockResolvedValueOnce({data:{success:true,attemptId:'attempt'}})
      .mockResolvedValue({data:{success:true}});
    mocks.session.mockResolvedValue({data:{session:{access_token:'staff'}}});
    const print=vi.fn().mockResolvedValue({success:true,state:'accepted'});bridge(print);
    expect(await printPortableDocument(job)).toMatchObject({success:true,state:'accepted'});
    expect(print).toHaveBeenCalledTimes(1);
    expect(print).toHaveBeenCalledWith(expect.objectContaining({printerName:'XP-80',ticketId:'order:1',branchId:job.branchId}));
    expect(mocks.rpc.mock.calls.map(c=>c[0])).toEqual(['desktop_portable_print_reserve','desktop_portable_print_transition','desktop_portable_print_transition']);
    expect(mocks.rpc.mock.calls[1][1].p_next).toBe('started');
    expect(mocks.rpc.mock.calls[2][1].p_next).toBe('accepted');
  });
  it('never opens manual printing after an ambiguous IPC result',async()=>{
    mocks.rpc.mockResolvedValue({data:{success:true,attemptId:'attempt'}});
    mocks.session.mockResolvedValue({data:{session:{access_token:'staff'}}});
    bridge(vi.fn().mockRejectedValue(Error('IPC disconnected')));
    expect(await printPortableDocument(job)).toMatchObject({success:false,state:'unknown'});
    expect(document.querySelector('[role=dialog]')).toBeNull();
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });
  it('does not invoke the bridge when the reservation is already started',async()=>{
    mocks.rpc.mockResolvedValue({data:{success:false,state:'started',error:'PRINT_ALREADY_STARTED'}});
    const print=vi.fn();bridge(print);
    expect(await printPortableDocument(job)).toMatchObject({success:false,state:'unknown'});
    expect(print).not.toHaveBeenCalled();
  });
  it('offers a manual dialog when the program is absent and records the choice',async()=>{
    mocks.rpc.mockResolvedValue({data:{success:true,attemptId:'attempt'}});
    const pending=printPortableDocument({...job,allowManual:true});
    await vi.waitFor(()=>expect(document.querySelector('[role=dialog]')).not.toBeNull());
    const frame=document.querySelector('iframe')!;
    frame.dispatchEvent(new Event('load'));
    const printSpy=vi.spyOn(frame.contentWindow!,'print').mockImplementation(()=>{});
    (document.querySelector('[role=dialog] button') as HTMLButtonElement).click();
    expect(await pending).toMatchObject({success:true,state:'manual_requested'});
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(mocks.rpc.mock.calls[1][1].p_next).toBe('manual_started');
  });
});

it('embeds a local Code 128 barcode in the receipt',async()=>{
  const html=await withPortableInvoiceBarcode('<html><body>فاتورة</body></html>','#101');
  expect(html).toContain('<svg');expect(html).toContain('فاتورة');
});

it('reports diagnostics without retry or manual fallback when Windows did not confirm',async()=>{
  mocks.rpc.mockResolvedValue({data:{success:true,attemptId:'attempt'}});
  mocks.session.mockResolvedValue({data:{session:{access_token:'staff'}}});
  const key='test:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const remove=vi.fn();
  const stage=vi.fn();
  let emit:(event:{ticketId:string;stage:string})=>void=()=>{};
  const print=vi.fn().mockImplementation(async()=>{
    emit({ticketId:'test:other',stage:'render'});
    emit({ticketId:key,stage:'windows'});
    return {success:false,state:'unknown',error:'PRINT_OUTCOME_UNKNOWN',stage:'windows',diagnostic:'Invalid printer settings'};
  });
  bridge(print);
  Object.assign((window as Window & {premierPortable?:unknown}).premierPortable as object,{
    onTestProgress:(fn:typeof emit)=>{emit=fn;return remove;},
  });
  expect(await printPortableDocument({...job,key},stage)).toMatchObject({state:'unknown',stage:'windows',diagnostic:'Invalid printer settings'});
  expect(stage.mock.calls.flat()).toEqual(['reserve','route','start','send','windows']);
  expect(remove).toHaveBeenCalledOnce();
  expect(print).toHaveBeenCalledOnce();
  expect(document.querySelector('[role=dialog]')).toBeNull();
});



it('v4 retains a durable pending ticket without manual preview or cloud reset',async()=>{
  mocks.rpc.mockResolvedValue({data:{success:true,attemptId:'attempt'}});
  mocks.session.mockResolvedValue({data:{session:{access_token:'staff'}}});
  const print=vi.fn().mockResolvedValue({success:false,state:'pending',error:'PRINTER_NOT_FOUND: XP-80'});
  const resolve=vi.fn().mockResolvedValue({success:false,route:{name:'XP-80',width:80},error:'PRINTER_NOT_FOUND: XP-80'});
  bridge(print,resolve);
  Object.assign((window as Window & {premierPortable?:unknown}).premierPortable as object,{version:4,sync:vi.fn()});
  expect(await printPortableDocument(job)).toMatchObject({success:false,state:'pending'});
  expect(print).toHaveBeenCalledWith(expect.objectContaining({ack:{attemptId:'attempt',mobile:undefined}}));
  expect(mocks.rpc.mock.calls.map(c=>c[0])).toEqual(['desktop_portable_print_reserve','desktop_portable_print_transition']);
  expect(document.querySelector('[role=dialog]')).toBeNull();
});
it('automatic print does not open a manual preview when the native agent is absent',async()=>{
  mocks.rpc.mockResolvedValue({data:{success:true,attemptId:'attempt'}});
  expect(await printPortableDocument(job)).toMatchObject({success:false,state:'failed'});
  expect(document.querySelector('[role=dialog]')).toBeNull();
});
