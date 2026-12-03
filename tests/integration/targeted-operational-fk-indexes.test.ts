import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const dbUrl = process.env.SUPABASE_DB_URL;
const disposable = Boolean(dbUrl && (dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1') || dbUrl.includes('[::1]')));

(disposable ? describe : describe.skip)('Targeted operational relationship indexes', () => {
  const db = new Client({ connectionString: dbUrl });
  beforeAll(async () => { await db.connect(); });
  afterAll(async () => { await db.end(); });

  it('covers the warehouse and branch keys with valid non-partial btree indexes', async () => {
    const result = await db.query<{name:string; relation:string; columns:string[]; valid:boolean; partial:boolean; method:string}>(`
      select i.relname as name, x.indrelid::regclass::text as relation,
             array(select a.attname::text from unnest(x.indkey) with ordinality k(attnum,ord)
                   join pg_attribute a on a.attrelid=x.indrelid and a.attnum=k.attnum
                   where k.ord<=x.indnkeyatts order by k.ord) as columns,
             x.indisvalid and x.indisready as valid, x.indpred is not null as partial, am.amname as method
      from pg_index x join pg_class i on i.oid=x.indexrelid
      join pg_am am on am.oid=i.relam
      where x.indexrelid in (
        to_regclass('public.idx_orders_inventory_warehouse_branch'),
        to_regclass('public.idx_raw_batches_warehouse_branch'),
        to_regclass('qr_private.idx_qr_menu_products_branch_product')
      ) order by i.relname
    `);
    expect(result.rows.map(({name,columns,valid,partial,method}) => ({name,columns,valid,partial,method}))).toEqual([
      {name:'idx_orders_inventory_warehouse_branch',columns:['inventory_warehouse_id','branch_id'],valid:true,partial:false,method:'btree'},
      {name:'idx_qr_menu_products_branch_product',columns:['branch_id','product_id'],valid:true,partial:false,method:'btree'},
      {name:'idx_raw_batches_warehouse_branch',columns:['warehouse_id','branch_id'],valid:true,partial:false,method:'btree'},
    ]);
  });
});
