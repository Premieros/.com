import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const local = !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);

(local ? it : it.skip)('commits one purchase and one stock and accounting effect when its response is lost', async () => {
  const db = new Client({ connectionString: url });
  await db.connect();
  const q = (sql: string, args: unknown[] = []) => db.query(sql, args);
  const [org, branch, other, actor, warehouse, product, supplier] = Array.from({ length: 7 }, () => randomUUID());
  const invoice = 'CI-' + randomUUID();
  const items = [{ product_id: product, quantity: 5, unit_cost: 5, unit_name: 'piece' }];
  const input = { supplier_id: supplier, warehouse_id: warehouse, subtotal: 25, total: 25, discount_amount: 0,
    tax_amount: 0, paid_amount: 25, payment_method: 'cash', items };
  try {
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('BEGIN');
    await q("insert into public.organizations(id,name,slug) values($1,'Purchase recovery CI',$1::uuid::text)", [org]);
    await q("insert into public.branches(id,name,organization_id,is_active) values($1,'Purchase CI',$3,true),($2,'Second CI',$3,true)", [branch, other, org]);
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
    await q("select set_config('app.register_branch','on',true)");
    await q('insert into auth.users(id,email) values($1,$2)', [actor, actor+'@ci.invalid']);
    await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI operator','super_admin',$3,true)", [actor, actor+'@ci.invalid', branch]);
    await q("select set_config('app.register_branch','off',true),set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)", [actor, JSON.stringify({sub: actor, role: 'authenticated'})]);
    await q('select public.seed_account_mappings($1)', [branch]);
    await q("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI WH',$2,true,true)", [warehouse, branch]);
    await q("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,'CI Product',$1::uuid::text,5,20,20,true,'ready',$2)", [product, branch]);
    await q("insert into public.suppliers(id,name,branch_id) values($1,'CI Supplier',$2)", [supplier, branch]);

    const stock = async () => Number((await q('select quantity from public.inventory where warehouse_id=$1 and product_id=$2', [warehouse, product])).rows[0]?.quantity || 0);
    // The previous browser flow allocated a fresh invoice number after a reload.
    await q('SAVEPOINT former_flow');
    for (const code of ['A', 'B']) {
      const legacy = (await q("select public.process_purchase($1,$2,$3,$4,25,0,0,25,25,'cash','completed',null,$5) v",
        [invoice + code, supplier, branch, warehouse, JSON.stringify(items)])).rows[0].v;
      expect(legacy).toMatchObject({ success: true });
    }
    expect(await stock()).toBe(10);
    await q('ROLLBACK TO SAVEPOINT former_flow');

    async function run(id: string, action: 'submit' | 'resolve', payload: object | null = null,
      ref = invoice, target = branch, caller = actor) {
      await q('SET LOCAL ROLE authenticated');
      try {
        return (await q('select public.guard_purchase_save($1,$2,$3,$4,$5,$6) v',
          [id, caller, target, ref, action, payload])).rows[0].v;
      } finally { await q('RESET ROLE'); }
    }

    const id = randomUUID();
    const saved = await run(id, 'submit', input);
    expect(saved).toEqual({ status: 'posted', purchase_id: expect.any(String), invoice_number: invoice });
    expect(await run(id, 'resolve')).toEqual(saved);
    expect(await run(id, 'submit', input)).toEqual(saved);
    expect(await run(id, 'submit', { ...input, total: 50 })).toMatchObject({ error: 'OPERATION_MISMATCH' });
    expect(await run(id, 'resolve', null, invoice, other)).toMatchObject({ error: 'NOT_ALLOWED' });
    expect(await run(id, 'resolve', null, invoice, branch, randomUUID())).toMatchObject({ error: 'NOT_ALLOWED' });

    const cancelled = randomUUID();
    expect(await run(cancelled, 'resolve', null, invoice + 'C')).toEqual({ status: 'cancelled' });
    expect(await run(cancelled, 'submit', input, invoice + 'C')).toEqual({ status: 'cancelled' });
    const rejected = randomUUID();
    const invalid = await run(rejected, 'submit', { ...input, items: [] }, invoice + 'D');
    expect(invalid).toMatchObject({ status: 'rejected', error: 'EMPTY_CART' });
    expect(await run(rejected, 'resolve', null, invoice + 'D')).toEqual(invalid);

    expect(await stock()).toBe(5);
    const count = (await q("select count(*)::int n, sum(total)::int amount, sum(paid_amount)::int cash from public.purchases where branch_id=$1", [branch])).rows[0];
    expect(count).toEqual({ n: 1, amount: 25, cash: 25 });
    expect((await q("select count(*)::int n from public.purchase_items where purchase_id=$1", [saved.purchase_id])).rows[0].n).toBe(1);
    const accounts = (await q("select count(distinct j.id)::int journals, sum(l.debit-l.credit)::int balance, sum(l.debit-l.credit) filter (where l.account_id=public.resolve_account_key($2,'cash'))::int cash from public.journal_entries j join public.journal_entry_lines l on l.journal_entry_id=j.id where j.reference_id=$1", [saved.purchase_id, branch])).rows[0];
    expect(accounts).toEqual({ journals: 1, balance: 0, cash: -25 });
    expect((await q("select has_function_privilege('anon','public.guard_purchase_save(uuid,uuid,uuid,text,text,jsonb)','execute') rpc, has_table_privilege('authenticated','private.purchase_save_attempts','select') ledger")).rows[0]).toEqual({ rpc: false, ledger: false });
  } finally {
    await q('ROLLBACK');
    await db.end();
  }
}, 20_000);
