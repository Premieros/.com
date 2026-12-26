import { expect, it } from 'vitest';
import { resolveMasterRecordBranch } from '../../src/lib/masterRecordScope';
it('retains an existing master record branch even when the toolbar selects another',()=>{
 const selected=new Set(['primary','secondary']);
 expect(resolveMasterRecordBranch(selected,'primary',{branch_id:'secondary'})).toBe('secondary');
 expect(resolveMasterRecordBranch(new Set(['primary']),'primary',{branch_id:'secondary'})).toBeNull();
 expect(resolveMasterRecordBranch(selected,'primary',{branch_id:null})).toBeNull();
 expect(resolveMasterRecordBranch(selected,'secondary')).toBe('secondary');
 expect(resolveMasterRecordBranch(selected,'foreign')).toBeNull();
 expect(resolveMasterRecordBranch(selected,'')).toBeNull();
});
