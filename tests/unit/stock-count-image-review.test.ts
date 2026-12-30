import {expect,it} from 'vitest';
import type { RawMaterial } from '@/lib/types';
import { parseImageReviewRows } from '@/lib/ocr/imageReviewRows';
import { makeImageReviewRows,isReviewRowValid } from '@/lib/ocr/imageReviewModel';
import { stockCountImageCatalog,buildStockCountImageDraft } from '@/features/inventory/utils/stockCountImageReview';

const material=(id:string,branch_id:string,name:string,code:string)=>({id,branch_id,name,code,is_active:true,unit:{name:'كيلو',symbol:'kg'}} as RawMaterial);
const catalog=stockCountImageCatalog([material('s','a','سكر','S'),material('t','b','شاي','T'),material('f','a','دقيق','F')],'a');
it('only recognizes materials in the selected branch and permits explicit zero',()=>{
 expect(catalog.map(item=>item.id)).toEqual(['s','f']);
 const rows=makeImageReviewRows(parseImageReviewRows('Code S 0 kg\nCode F 12 kg','stock_count').rows,catalog);
 expect(rows.map(row=>isReviewRowValid(row,catalog,'stock_count'))).toEqual([true,true]);
 expect(buildStockCountImageDraft(rows,catalog,[])).toEqual([{item_id:'s',counted_quantity:'0',reason:''},{item_id:'f',counted_quantity:'12',reason:''}]);
});
it('rejects missing quantities, foreign branch or mismatched unit and duplicate materials atomically',()=>{
 const rows=makeImageReviewRows(parseImageReviewRows('Code S 1 kg\nCode F 2 kg','stock_count').rows,catalog);
 expect(buildStockCountImageDraft([{...rows[0],quantity:''},rows[1]],catalog,[])).toBeNull();
 expect(buildStockCountImageDraft([{...rows[0],matchKey:'raw:t'},rows[1]],catalog,[])).toBeNull();
 expect(buildStockCountImageDraft([{...rows[0],unit:'piece'},rows[1]],catalog,[])).toBeNull();
 expect(buildStockCountImageDraft(rows,catalog,[{item_id:'s',counted_quantity:'3',reason:'manual'}])).toBeNull();
 expect(buildStockCountImageDraft([rows[0],rows[0]],catalog,[])).toBeNull();
});
it('keeps existing manual lines and does not create stock data',()=>{
 const row=makeImageReviewRows(parseImageReviewRows('Code S 1 kg','stock_count').rows,catalog);
 expect(buildStockCountImageDraft(row,catalog,[{item_id:'f',counted_quantity:'5',reason:'manual'},{item_id:'',counted_quantity:'',reason:''}])).toEqual([{item_id:'f',counted_quantity:'5',reason:'manual'},{item_id:'s',counted_quantity:'1',reason:''}]);
});

it('fills only explicitly reviewed blank prelisted full-count quantities and preserves manual data atomically',()=>{
 const rows=makeImageReviewRows(parseImageReviewRows('Code S 0 kg\nCode F 2 kg','stock_count').rows,catalog);
 const prelisted=[{item_id:'s',counted_quantity:'',reason:'review reason'},{item_id:'f',counted_quantity:'',reason:''}];
 expect(buildStockCountImageDraft(rows,catalog,prelisted,true)).toEqual([{item_id:'s',counted_quantity:'0',reason:'review reason'},{item_id:'f',counted_quantity:'2',reason:''}]);
 expect(buildStockCountImageDraft(rows,catalog,prelisted)).toBeNull();
 expect(buildStockCountImageDraft(rows,catalog,[prelisted[0],{...prelisted[1],counted_quantity:'0'}],true)).toBeNull();
 expect(buildStockCountImageDraft([rows[0],rows[0]],catalog,prelisted,true)).toBeNull();
 expect(buildStockCountImageDraft([{...rows[0],unit:'piece'}],catalog,prelisted,true)).toBeNull();
 expect(prelisted[0].counted_quantity).toBe('');
});
