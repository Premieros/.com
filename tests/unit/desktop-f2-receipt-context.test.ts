// @vitest-environment jsdom
import { afterEach,describe,expect,it,vi } from 'vitest';
const request=vi.hoisted(()=>vi.fn());
vi.mock('@/api/rpc',()=>({rpc:request}));
import { printAuthorizedDesktopReceipt, printDesktopReceipt } from '@/features/pos/services/desktopPrint';

const receipt = { branchId:'A',ticketId:'receipt:sale:1',html:'<b>فاتورة</b>',paperWidthMm:80 };

describe('F2 direct receipt contract',()=>{
  afterEach(()=>{ Reflect.deleteProperty(window,'electronAPI');request.mockReset(); });
  function bridge(deviceBranch:string,result:object) {
    const printSilent=vi.fn().mockResolvedValue(result);
    Object.defineProperty(window,'electronAPI',{configurable:true,value:{supportsPrintQueue:true,
      printSilent,getPrintQueueStatus:async()=>({active:true,branchId:deviceBranch,deviceId:'test'}),
    }});
    return printSilent;
  }
  it('uses the exact authorized branch and cashier role, with no default printer override',async()=>{
    const send=bridge('A',{success:true,state:'accepted'});
    expect(await printDesktopReceipt(receipt)).toEqual({success:true,state:'accepted'});
    expect(send).toHaveBeenCalledExactlyOnceWith({...receipt,station:'cashier',copies:1});
  });
  it('rejects a different branch before invoking Windows',async()=>{
    const send=bridge('B',{success:true,state:'accepted'});
    expect(await printDesktopReceipt(receipt)).toMatchObject({success:false,error:'PRINT_CONTEXT_NOT_AUTHORIZED'});
    expect(send).not.toHaveBeenCalled();
  });
  it('does not confuse named printer errors with an unknown result, or retry either',async()=>{
    const send=bridge('A',{success:false,error:'PRINTER_NOT_FOUND: XP-80'});
    expect(await printDesktopReceipt(receipt)).toMatchObject({state:'failed',error:'PRINTER_NOT_FOUND: XP-80'});
    expect(send).toHaveBeenCalledOnce();
    send.mockResolvedValueOnce({success:false,state:'unknown',error:'PRINT_LEDGER_WRITE_FAILED'});
    expect(await printDesktopReceipt(receipt)).toMatchObject({state:'unknown',error:'PRINT_OUTCOME_UNKNOWN'});
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('reserves an approved paid receipt before IPC and records after native acknowledgement only',async()=>{
    const send=bridge('A',{success:true,state:'accepted'});
    request.mockResolvedValueOnce({data:{success:true,recorded:false}})
      .mockResolvedValueOnce({data:{success:true,recorded:true}});
    const paid={branchId:'A',saleId:'sale',printNumber:1,approvalRequestId:null,html:'<b>فاتورة</b>',paperWidthMm:80};
    expect(await printAuthorizedDesktopReceipt(paid)).toMatchObject({success:true});
    expect(send).toHaveBeenCalledExactlyOnceWith({...receipt,station:'cashier',copies:1});
    expect(request.mock.calls.map((x)=>x[1].p_record)).toEqual([false,true]);
    request.mockResolvedValueOnce({data:{success:true,recorded:true}});
    expect(await printAuthorizedDesktopReceipt(paid)).toMatchObject({success:true,duplicate:true});
    expect(send).toHaveBeenCalledOnce();
  });
});
