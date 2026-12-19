import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const local = !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);

(local ? it : it.skip)('records the same accounting attempt once and closes an absent attempt before any late write', async () => {
  const db = new Client({ connectionString: url });
  await db.connect();
  const q = (sql: string, args: unknown[] = []) => db.query(sql, args);
  const org = randomUUID(), branch = randomUUID(), other = randomUUID(), actor = randomUUID();
  const customer = randomUUID(), supplier = randomUUID(), sale = randomUUID(), purchase = randomUUID(), treasury = randomUUID();
  try {
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('BEGIN');
    await q("insert into public.organizations(id,name,slug) values($1,'Finance Retry CI',$1::uuid::text)", [org]);
    await q("insert into public.branches(id,name,organization_id,is_active) values($1,'Finance Retry CI',$3,true),($2,'Second CI',$3,true)", [branch, other, org]);
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
    await q("select set_config('app.register_branch','on',true)");
    await q('insert into auth.users(id,email) values($1,$2)', [actor, actor+'@ci.invalid']);
    await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI operator','super_admin',$3,true)", [actor, actor+'@ci.invalid', branch]);
    await q("select set_config('app.register_branch','off',true),set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)", [actor, JSON.stringify({sub: actor, role: 'authenticated'})]);
    await q('select public.seed_account_mappings($1)', [branch]);
    await q("insert into public.customers(id,name,branch_id,customer_type) values($1,'CI payer',$2,'employee')", [customer, branch]);
    await q("insert into public.suppliers(id,name,branch_id) values($1,'CI supplier',$2)", [supplier, branch]);
    await q("insert into public.sales(id,branch_id,customer_id,cashier_id,invoice_number,subtotal,total,paid_amount,payment_method,status) values($1,$2,$3,$4,$5,100,100,0,'credit','completed')", [sale, branch, customer, actor, 'CI-'+sale]);
    await q("insert into public.purchases(id,invoice_number,branch_id,supplier_id,status,total,paid_amount) values($1,$2,$3,$4,'completed',100,0)", [purchase, 'CI-'+purchase, branch, supplier]);
    await q("insert into public.treasury_accounts(id,branch_id,account_id,account_type,account_name,opening_balance) values($1,$2,public.resolve_account_key($2,'cash'),'cash','CI treasury',100) on conflict(branch_id,account_id) do update set opening_balance=100", [treasury, branch]);
    const account = (await q("select id from public.treasury_accounts where branch_id=$1 and account_id=public.resolve_account_key($1,'cash')", [branch])).rows[0].id;
    const ar = { amount: 20, invoice_id: sale, method: 'cash', notes: null };
    const ap = { amount: 14, invoice_id: purchase, account_id: account, notes: null };

    // Baseline evidence: a retry through the old endpoint has no attempt identity.
    await q('SAVEPOINT legacy');
    const legacy = () => q("select public.receive_payment($1,$2,20,'cash',$3,null) v", [customer, branch, sale]);
    expect((await legacy()).rows[0].v.success).toBe(true);
    expect((await legacy()).rows[0].v.success).toBe(true);
    expect((await q('select paid_amount::int n from public.sales where id=$1', [sale])).rows[0].n).toBe(40);
    const legacySupplier = () => q("select public.pay_supplier_from_treasury($1,$2,14,$3,$4,null) v", [supplier, branch, account, purchase]);
    expect((await legacySupplier()).rows[0].v.success).toBe(true);
    expect((await legacySupplier()).rows[0].v.success).toBe(true);
    expect((await q('select paid_amount::int n from public.purchases where id=$1', [purchase])).rows[0].n).toBe(28);
    await q('ROLLBACK TO SAVEPOINT legacy');

    const run = async (id: string, kind: 'ar' | 'ap', action: 'submit' | 'resolve',
      input: object | null = null, target = branch, identity = actor) => {
      await q('SET LOCAL ROLE authenticated');
      try {
        return (await q('select public.guard_accounting_payment($1,$2,$3,$4,$5,$6,$7) v',
          [id, identity, target, kind, kind === 'ar' ? customer : supplier, action, input])).rows[0].v;
      } finally { await q('RESET ROLE'); }
    };

    for (const [kind, input] of [['ar', ar], ['ap', ap]] as const) {
      const id = randomUUID();
      const posted = await run(id, kind, 'submit', input);
      expect(posted).toEqual({ status: 'posted', reference_number: expect.any(String) });
      expect(await run(id, kind, 'resolve')).toEqual(posted); // client never saw the response
      expect(await run(id, kind, 'submit', input)).toEqual(posted);
      expect(await run(id, kind, 'submit', { ...input, amount: 1 })).toMatchObject({ error: 'OPERATION_MISMATCH' });
      expect(await run(id, kind, 'resolve', null, other)).toMatchObject({ error: 'NOT_ALLOWED' });
      expect(await run(id, kind, 'resolve', null, branch, randomUUID())).toMatchObject({ error: 'NOT_ALLOWED' });
      const cancelled = randomUUID();
      expect(await run(cancelled, kind, 'resolve')).toEqual({ status: 'cancelled' });
      expect(await run(cancelled, kind, 'submit', input)).toEqual({ status: 'cancelled' });
      const rejected = randomUUID();
      expect(await run(rejected, kind, 'submit', { ...input, amount: 0 })).toEqual({ status: 'rejected', error: 'INVALID_AMOUNT' });
      expect(await run(rejected, kind, 'resolve')).toEqual({ status: 'rejected', error: 'INVALID_AMOUNT' });
    }
    expect((await q('select paid_amount::int n from public.sales where id=$1', [sale])).rows[0].n).toBe(20);
    expect((await q('select paid_amount::int n from public.purchases where id=$1', [purchase])).rows[0].n).toBe(14);
    const arPayments = (await q('select id, amount::int n from public.customer_payments where branch_id=$1 and customer_id=$2', [branch, customer])).rows;
    const apPayments = (await q('select id, amount::int n, treasury_transaction_id from public.supplier_payments where branch_id=$1 and supplier_id=$2', [branch, supplier])).rows;
    expect(arPayments).toEqual([{ id: expect.any(String), n: 20 }]);
    expect(apPayments).toEqual([{ id: expect.any(String), n: 14, treasury_transaction_id: expect.any(String) }]);
    expect((await q("select count(distinct j.id)::int n, sum(l.debit-l.credit)::int balance from public.journal_entries j join public.journal_entry_lines l on l.journal_entry_id=j.id where j.reference_id=any($1::uuid[])", [[arPayments[0].id, apPayments[0].id]])).rows[0]).toEqual({ n: 2, balance: 0 });
    expect((await q("select has_function_privilege('anon','public.guard_accounting_payment(uuid,uuid,uuid,text,uuid,text,jsonb)','execute') as rpc, has_table_privilege('authenticated','private.accounting_payment_attempts','select') as ledger")).rows[0]).toEqual({ rpc: false, ledger: false });
  } finally {
    await q('ROLLBACK');
    await db.end();
  }
}, 20_000);
