import { describe,expect,it } from 'vitest';
import { parseCollectibleInvoicePage } from '@/features/accounting/services/collectibleInvoiceChoices';
const row=(n:number)=>({id:'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),branch_id:'b',party_id:'p',
  invoice_number:'INV-'+n,created_at:'2026-12-23T10:30:00.'+String(n).padStart(6,'0')+'Z',native_paid:'20.00',instrument_paid:'120.00',open_amount:'60.00'});
describe('isolated collection invoice read projection',()=>{
  const rows=Array.from({length:20},(_,i)=>row(i+1));
  const cursor={id:rows[19].id,created_at:rows[19].created_at};
  const page={branch_id:'b',party_id:'p',rows,has_more:true,next_cursor:cursor};
  it('verifies the exact customer+branch and lossless sorted cursor',()=>{
    expect(parseCollectibleInvoicePage(page,'b','p',null)?.next_cursor).toEqual(cursor);
    expect(parseCollectibleInvoicePage(page,'b','other',null)).toBeNull();
    expect(parseCollectibleInvoicePage({...page,rows:[...rows].reverse()},'b','p',null)).toBeNull();
    expect(parseCollectibleInvoicePage({...page,next_cursor:{...cursor,created_at:rows[0].created_at}},'b','p',null)).toBeNull();
    expect(parseCollectibleInvoicePage(page,'b','p',cursor)).toBeNull();
    const next={branch_id:'b',party_id:'p',rows:[row(21)],has_more:false,next_cursor:null};
    expect(parseCollectibleInvoicePage(next,'b','p',cursor)?.rows[0].id).toBe(row(21).id);
  });
  it('rejects zero or malformed amount, too many results and lost fractional cursor precision',()=>{
    for(const bad of ['0.00','1.001','-2.00','NaN']) {
      expect(parseCollectibleInvoicePage({...page,rows:[{...rows[0],open_amount:bad},...rows.slice(1)]},'b','p',null)).toBeNull();
    }
    expect(parseCollectibleInvoicePage({...page,rows:[...rows,row(21)]},'b','p',null)).toBeNull();
    expect(parseCollectibleInvoicePage({...page,rows:[{...rows[0],created_at:'2026-12-23T10:30:00.000Z'},...rows.slice(1)]},'b','p',null)).toBeNull();
  });
});
