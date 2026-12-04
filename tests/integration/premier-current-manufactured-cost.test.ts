import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const local = !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);

it.runIf(local)('values nested manufactured stock and recipes at current branch prices', async () => {
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    expect((await db.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await db.query('BEGIN');
    const [org, branch, other, raw, inner, outer, user, product] = Array.from({ length: 8 }, randomUUID);
    const marker = user.slice(0, 8);
    const email = `${user}@ci.invalid`;
    await db.query("insert into public.organizations(id,name,slug) values($1,'Pricing fixture',$2)", [org, `pricing-${marker}`]);
    await db.query("insert into public.branches(id,name,organization_id) values($1,'Pricing home',$3),($2,'Pricing other',$3)", [branch, other, org]);
    await db.query('insert into auth.users(id,email) values($1,$2)', [user, email]);
    await db.query("select set_config('app.register_branch','on',true)");
    await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'Pricing fixture','cashier',$3,true)", [user, email, branch]);
    await db.query("select set_config('app.register_branch','off',true)");
    await db.query("insert into public.raw_materials(id,code,name,branch_id) values($1,$2,'Price raw',$3)", [raw, `RAW-${marker}`, branch]);
    await db.query(`insert into public.inventory_units(id,code,name,unit_type,branch_id,cost_price)
      values($1,$3,'Price inner','manufactured',$5,99),($2,$4,'Price outer','manufactured',$5,99)`, [inner, outer, `IN-${marker}`, `OUT-${marker}`, branch]);
    await db.query('insert into public.inventory_unit_recipes(unit_id,raw_material_id,quantity) values($1,$2,2)', [inner, raw]);
    await db.query('insert into public.inventory_unit_recipe_units(unit_id,component_unit_id,quantity) values($1,$2,3)', [outer, inner]);
    await db.query("insert into public.products(id,name,sku,branch_id,cost_price) values($1,'Price product',$2,$3,21)", [product, `PROD-${marker}`, branch]);
    const recipe = (await db.query("insert into public.recipes(product_id,branch_id,name) values($1,$2,'Cost fixture') returning id", [product, branch])).rows[0].id;
    await db.query('insert into public.recipe_items(recipe_id,raw_material_id,quantity) values($1,$2,2)', [recipe, raw]);
    const currentReport = async () => (await db.query(
      'select unit_cost::float8,actual_cost::float8 from public.get_costing_overview($1) where product_id=$2', [branch,product],
    )).rows[0];
    const publish = (price: number, source: string) => db.query(`insert into public.raw_material_price_events(raw_material_id,branch_id,unit_cost,source,reference_number,priced_at)
      values($1,$2,$3,$4,$5,clock_timestamp())`, [raw, branch, price, source, `PRICE-${marker}-${price}`]);
    const current = async () => (await db.query('select unit_cost::float8, cost_source from public.v_stock_current_costs where item_id=$1 and branch_id=$2', [outer, branch])).rows[0];
    await publish(4, 'purchase');
    await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)", [user, JSON.stringify({ sub: user, role: 'authenticated' })]);
    expect(await current()).toEqual({ unit_cost: 24, cost_source: 'published_component_prices' });
    expect((await db.query('select public.get_current_manufactured_unit_cost($1,$2) cost', [outer, other])).rows[0].cost).toBeNull();
    expect(await currentReport()).toEqual({ unit_cost: 21, actual_cost: 8 });
    await publish(0, 'pricing');
    expect(await current()).toEqual({ unit_cost: 0, cost_source: 'published_component_prices' });
    expect(await currentReport()).toEqual({ unit_cost: 21, actual_cost: 0 });
    expect((await db.query('select cost_price::float8 cost from public.inventory_units where id=$1', [outer])).rows[0].cost).toBe(99);
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
