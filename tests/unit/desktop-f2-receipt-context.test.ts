// @vitest-environment jsdom
import { afterEach,describe,expect,it,vi } from 'vitest';
const request=vi.hoisted(()=>vi.fn());
vi.mock('@/api/rpc',()=>({rpc:request}));
import { desktopStationTestFailureMessage, printAuthorizedDesktopReceipt, printDesktopReceipt, printDesktopStationTest, resolveNativeStationForTest, shouldRetryDesktopQueueStart } from '@/features/pos/services/desktopPrint';

const receipt = { branchId:'A',ticketId:'receipt:sale:1',html:'<b>فاتورة</b>',paperWidthMm:80 };

describe('F2 station test and startup recovery',()=>{
  afterEach(()=>Reflect.deleteProperty(window,'electronAPI'));
  it('maps La Grill kit to the enrolled kitchen route and sends one scoped test',async()=>{
    const send=vi.fn().mockResolvedValue({success:true,state:'accepted'});
    Object.defineProperty(window,'electronAPI',{configurable:true,value:{supportsPrintQueue:true,printStationTest:send,
      getPrintQueueStatus:async()=>({active:true,branchId:'A',deviceId:'test'}),
    }});
    expect(resolveNativeStationForTest('kit')).toBe('kitchen');
    expect(await printDesktopStationTest({branchId:'A',stationCode:'kit',printerName:'Xprinter XP-80',text:'test only',paperWidthMm:80,testId:'one'}))
      .toMatchObject({success:true,state:'accepted'});
    expect(send).toHaveBeenCalledExactlyOnceWith({branchId:'A',station:'kitchen',printerName:'Xprinter XP-80',
      text:'test only',copies:1,paperWidthMm:80,testId:'one'});
  });
  it('passes the configured branch to F2 and preserves its authorization refusal',async()=>{
    const send=vi.fn().mockResolvedValue({success:false,error:'PRINT_CONTEXT_NOT_AUTHORIZED'});
    Object.defineProperty(window,'electronAPI',{configurable:true,value:{supportsPrintQueue:true,printStationTest:send}});
    expect(await printDesktopStationTest({branchId:'A',stationCode:'kit',printerName:'XP-80',text:'test',paperWidthMm:80,testId:'two'}))
      .toMatchObject({success:false,error:'PRINT_CONTEXT_NOT_AUTHORIZED'});
    expect(send).toHaveBeenCalledExactlyOnceWith({branchId:'A',station:'kitchen',printerName:'XP-80',text:'test',copies:1,paperWidthMm:80,testId:'two'});
    expect(resolveNativeStationForTest('unknown-station')).toBeNull();
  });
  it('preserves the authorized 1.1.2 fallback during a mixed-version deployment',async()=>{
    const printSilent=vi.fn().mockResolvedValue({success:true,state:'accepted'});
    const getPrintQueueStatus=vi.fn().mockResolvedValue({active:true,branchId:'A',deviceId:'test'});
    Object.defineProperty(window,'electronAPI',{configurable:true,value:{supportsPrintQueue:true,printSilent,getPrintQueueStatus}});
    const test={branchId:'A',stationCode:'kit',printerName:'XP-80',text:'test',paperWidthMm:80,testId:'old'};
    expect(await printDesktopStationTest(test)).toMatchObject({success:true,state:'accepted'});
    expect(printSilent).toHaveBeenCalledExactlyOnceWith({branchId:'A',station:'kitchen',printerName:'XP-80',
      text:'test',copies:1,paperWidthMm:80,ticketId:'settings-test:old'});
    getPrintQueueStatus.mockResolvedValueOnce({active:true,branchId:'B',deviceId:'test'});
    expect(await printDesktopStationTest(test)).toMatchObject({success:false,error:'PRINT_CONTEXT_NOT_AUTHORIZED'});
    expect(printSilent).toHaveBeenCalledTimes(1);
  });
  it('retries only transient context startup failures',()=>{
    expect(shouldRetryDesktopQueueStart('PRINT_API_CONTEXT_HTTP_502')).toBe(true);
    expect(shouldRetryDesktopQueueStart('PRINT_API_CONTEXT_HTTP_503')).toBe(true);
    expect(shouldRetryDesktopQueueStart('PRINT_CONTEXT_UNAVAILABLE')).toBe(true);
    expect(shouldRetryDesktopQueueStart('PRINT_API_CONTEXT_HTTP_403')).toBe(false);
    expect(shouldRetryDesktopQueueStart('DEVICE_BRANCH_NOT_CONFIGURED_OR_MISMATCH')).toBe(false);
  });
});

describe('F2 website test error messages',()=>{
  it('explains a missing Premier staff session',()=>{
    expect(desktopStationTestFailureMessage('PRINT_API_CONTEXT_HTTP_401',true)).toContain('جلسة Premier غير متاحة');
  });
  it('explains branch or device authorization failures',()=>{
    expect(desktopStationTestFailureMessage('DEVICE_BRANCH_NOT_CONFIGURED_OR_MISMATCH',true)).toContain('الفرع أو حساب الموظف أو الجهاز غير مصرح');
  });
  it('treats 502 as temporary service unavailability, not a printer failure',()=>{
    expect(desktopStationTestFailureMessage('PRINT_API_CONTEXT_HTTP_502',true)).toContain('خدمة الطباعة لم ترد');
  });
  it('warns not to retry when the print outcome is unknown',()=>{
    expect(desktopStationTestFailureMessage('PRINT_OUTCOME_UNKNOWN',true)).toContain('افحص الورقة وسجل الطباعة قبل إعادة المحاولة');
  });
  it('does not expose unknown backend details in the user message',()=>{
    const message=desktopStationTestFailureMessage('internal secret database error',true);
    expect(message).toContain('سبب غير مصنف');
    expect(message).not.toContain('secret');
  });
});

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
