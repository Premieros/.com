import { beforeEach, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({write:vi.fn()}));
vi.mock('xlsx',async(importOriginal)=>({...await importOriginal<typeof import('xlsx')>(),writeFile:m.write}));
import { exportToExcelAdvanced } from '@/lib/excel';

const options={data:[{material:'fixture',quantity:1}],filename:'fixture-count'};
beforeEach(()=>m.write.mockClear());
it('does not write a workbook if its caller becomes stale before the awaited Excel module is ready',async()=>{
 let current=true;
 const pending=exportToExcelAdvanced(options,()=>current);
 current=false;
 await pending;
 expect(m.write).not.toHaveBeenCalled();
});
it('writes one valid workbook for current callers and retains the existing unguarded export contract',async()=>{
 await exportToExcelAdvanced(options,()=>true);
 expect(m.write).toHaveBeenCalledTimes(1);
 expect(m.write.mock.calls[0][1]).toBe('fixture-count.xlsx');
 await exportToExcelAdvanced(options);
 expect(m.write).toHaveBeenCalledTimes(2);
});
