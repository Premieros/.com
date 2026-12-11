import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const disposable = Boolean(url && process.env.CI === 'true' &&
  ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname));

(disposable ? describe : describe.skip)('ERP-002 authorized inventory operations', () => {
  const db = new Client({ connectionString: url });
  beforeAll(async () => {
    await db.connect();
    expect((await db.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    const applied = await db.query(
      "select md5(pg_get_functiondef('public.adjust_raw_stock(uuid,uuid,numeric,text)'::regprocedure)) as fingerprint",
    );
    expect(applied.rows[0].fingerprint, 'Run this suite only after applying the exact ERP002 review SQL')
      .toBe('91faea9075433c7452c440101ef7d35f');
  });
  afterAll(async () => { await db.end(); });

  it('allows stock receipts and real finished/raw stock adjustments in the assigned branch', async () => {
    const [org, branch, wh, product, unit, raw, user] = Array.from({ length: 7 }, () => randomUUID());
    const tag = randomUUID().slice(0, 12);
    const role = 'ci_erp002_home_' + tag;
    const email = 'ci-erp002-home-' + tag + '@example.invalid';

    await db.query('BEGIN');
    try {
      await db.query("insert into public.organizations(id,name,slug) values($1,'CI stock org',$2)", [org, 'ci-erp002-' + tag]);
      await db.query("insert into public.branches(id,name,organization_id,is_active) values($1,'CI stock branch',$2,true)", [branch, org]);
      await db.query("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI stock warehouse',$2,true,true)", [wh, branch]);
      await db.query("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values($1,'CI stock','CI stock','[\"inventory.adjust\"]'::jsonb,'global',true)", [role]);
      await db.query("insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())", [user, email]);
      await db.query("select set_config('app.register_branch','on',true)");
      await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI stock operator',$3,$4,true)", [user, email, role, branch]);
      await db.query("select set_config('app.register_branch','off',true)");
      await db.query("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,'CI finished item',$2,1,2,2,true,'ready',$3)", [product, 'CI-P-' + tag, branch]);
      await db.query("insert into public.measurement_units(id,code,name,symbol,is_active) values($1,$2,'CI stock unit','u',true)", [unit, 'CI-U-' + tag]);
      await db.query("insert into public.raw_materials(id,code,name,unit_id,default_cost,is_active,branch_id) values($1,$2,'CI raw item',$3,1,true,$4)", [raw, 'CI-R-' + tag, unit, branch]);

      await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)", [user, JSON.stringify({sub: user, role: 'authenticated'})]);
      await db.query('SET LOCAL ROLE authenticated');
      const receipt = (await db.query('select public.add_inventory_batch($1,$2,$3,4,0) result', [product, wh, branch])).rows[0].result;
      expect(receipt, JSON.stringify(receipt)).toMatchObject({success: true});
      await db.query('RESET ROLE');
      const inv = (await db.query('select id from public.inventory where product_id=$1 and warehouse_id=$2 and branch_id=$3', [product, wh, branch])).rows[0].id;
      await db.query('SET LOCAL ROLE authenticated');
      const finished = (await db.query("select public.adjust_stock($1,3,'CI physical count') result", [inv])).rows[0].result;
      expect(finished, JSON.stringify(finished)).toMatchObject({success: true});
      const material = (await db.query("select public.adjust_raw_stock($1,$2,2,'CI physical count') result", [raw, branch])).rows[0].result;
      expect(material, JSON.stringify(material)).toMatchObject({success:true,quantity:2});
      await db.query('RESET ROLE');

      expect((await db.query('select quantity::int qty from public.inventory where id=$1', [inv])).rows[0].qty).toBe(3);
      expect((await db.query('select quantity::int qty from public.raw_material_inventory where raw_material_id=$1 and branch_id=$2', [raw, branch])).rows[0].qty).toBe(2);
      expect((await db.query("select count(*)::int n from public.inventory_ledger where branch_id=$1 and entry_type='adjustment'", [branch])).rows[0].n).toBeGreaterThanOrEqual(2);
    } finally { await db.query('ROLLBACK'); }
  });
});
