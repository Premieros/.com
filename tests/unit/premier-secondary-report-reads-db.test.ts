// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const db = new PGlite();
const patch = readFileSync('supabase/migrations/20261213114900_premier_secondary_branch_report_reads.sql','utf8');
const select = async (table: string) => (await db.query<{ id: number }>(`SELECT id FROM public.${table} ORDER BY id`)).rows.map(row => row.id);

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE authenticated;
    CREATE ROLE anon;
    CREATE SCHEMA private;
    CREATE FUNCTION public.get_branch_id() RETURNS int LANGUAGE sql STABLE AS 'SELECT 1';
    CREATE FUNCTION public.user_may_access_branch(int) RETURNS boolean LANGUAGE sql STABLE AS
      $$ SELECT $1=1 OR ($1=2 AND current_setting('fixture.granted',true)='on') $$;
    CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql STABLE AS
      $$ SELECT current_setting('fixture.permissions',true)::jsonb ? $1 $$;
    CREATE FUNCTION public.resolve_feature_access(int,int,text,int) RETURNS jsonb LANGUAGE sql STABLE AS
      $$ SELECT jsonb_build_object('allowed', public.user_may_access_branch($2)
        AND NOT (current_setting('fixture.disabled',true)::jsonb ? $3)) $$;
    CREATE FUNCTION private.financial_row_visible(int, int, timestamptz) RETURNS boolean LANGUAGE sql STABLE AS
      $$ SELECT public.user_may_access_branch($2) AND ($3>=now()-interval '2 days'
         OR public.can_permission('history.unlimited')) $$;
    CREATE TABLE public.sales(id int PRIMARY KEY,branch_id int NOT NULL,created_at timestamptz NOT NULL);
    CREATE TABLE public.sale_items(id int PRIMARY KEY,sale_id int REFERENCES public.sales);
    CREATE TABLE public.expenses(id int PRIMARY KEY,branch_id int NOT NULL,created_at timestamptz NOT NULL);
    CREATE TABLE public.raw_materials(id int PRIMARY KEY,branch_id int);
    CREATE TABLE public.inventory_units(id int PRIMARY KEY,branch_id int);
    CREATE TABLE public.inventory_unit_recipes(id int PRIMARY KEY,unit_id int,raw_material_id int);
    CREATE TABLE public.inventory_unit_recipe_units(id int PRIMARY KEY,unit_id int,component_unit_id int);
    CREATE FUNCTION private.sale_read_visible_by_id(int) RETURNS boolean LANGUAGE sql STABLE AS
      $$ SELECT EXISTS(SELECT 1 FROM sales s WHERE s.id=$1 AND private.financial_row_visible(s.id,s.branch_id,s.created_at)) $$;
    ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.raw_materials ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.inventory_units ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.inventory_unit_recipes ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.inventory_unit_recipe_units ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA private TO authenticated;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated,anon;
    -- Model Premier's existing restrictive history/permission lanes separately
    -- from its primary-branch permissive policies.
    CREATE POLICY financial_visibility_sales ON sales AS RESTRICTIVE FOR SELECT TO authenticated
      USING (private.financial_row_visible(id,branch_id,created_at));
    CREATE POLICY premier_sales_financial_select_gate ON sales AS RESTRICTIVE FOR SELECT TO authenticated
      USING (public.can_permission('sales.view'));
    CREATE POLICY financial_visibility_sale_items ON sale_items AS RESTRICTIVE FOR SELECT TO authenticated
      USING (private.sale_read_visible_by_id(sale_id));
    CREATE POLICY premier_sale_items_financial_select_gate ON sale_items AS RESTRICTIVE FOR SELECT TO authenticated
      USING (public.can_permission('sales.view'));
    CREATE POLICY financial_visibility_expenses ON expenses AS RESTRICTIVE FOR SELECT TO authenticated
      USING (private.financial_row_visible(id,branch_id,created_at));
    CREATE POLICY premier_expenses_financial_select_gate ON expenses AS RESTRICTIVE FOR SELECT TO authenticated
      USING (public.can_permission('expenses.view'));
    CREATE POLICY auth_select_sales ON sales FOR SELECT TO authenticated USING (public.user_may_access_branch(branch_id));
    CREATE POLICY auth_select_expenses ON expenses FOR SELECT TO authenticated USING (branch_id=public.get_branch_id());
    CREATE POLICY auth_select_sale_items ON sale_items FOR SELECT TO authenticated USING (
      EXISTS (SELECT 1 FROM sales s WHERE s.id=sale_items.sale_id AND s.branch_id=public.get_branch_id())
    );
    CREATE POLICY materials_authorized ON raw_materials FOR SELECT TO authenticated USING (public.user_may_access_branch(branch_id));
    CREATE POLICY inventory_units_authorized ON inventory_units FOR SELECT TO authenticated USING (public.user_may_access_branch(branch_id));
    CREATE POLICY iur_branch_read ON inventory_unit_recipes FOR SELECT TO authenticated USING (
      EXISTS (SELECT 1 FROM inventory_units u WHERE u.id=inventory_unit_recipes.unit_id AND u.branch_id=public.get_branch_id())
    );
    CREATE POLICY iuru_branch_read ON inventory_unit_recipe_units FOR SELECT TO authenticated USING (
      EXISTS (SELECT 1 FROM inventory_units u WHERE u.id=inventory_unit_recipe_units.unit_id AND u.branch_id=public.get_branch_id())
    );
    INSERT INTO expenses VALUES (1,1,now()),(2,2,now()),(3,2,now()-interval '1 year'),(4,3,now());
    INSERT INTO sales VALUES (1,1,now()),(2,2,now()),(3,2,now()-interval '1 year'),(4,3,now());
    INSERT INTO sale_items VALUES (1,1),(2,2),(3,3),(4,4);
    INSERT INTO inventory_units VALUES (1,1),(2,2),(3,3),(4,2);
    INSERT INTO raw_materials VALUES (1,1),(2,2),(3,3);
    INSERT INTO inventory_unit_recipes VALUES (1,1,1),(2,2,2),(3,3,3),(4,2,1),(5,2,3);
    INSERT INTO inventory_unit_recipe_units VALUES (1,1,1),(2,2,4),(3,3,3),(4,2,1),(5,2,3);
  `);
  await db.exec('BEGIN;\n'+patch+'\nCOMMIT;');
},30_000);

async function permissions(p: string[]) {
  await db.query("SELECT set_config('fixture.permissions',$1,false)",[JSON.stringify(p)]);
}
const costing = ['expenses.view','sales.view','reports.view','reports.costing','history.unlimited'];

beforeEach(async () => {
  await db.exec("RESET ROLE; SET ROLE authenticated; SET fixture.granted='on'; SET fixture.disabled='[]';");
  await permissions(costing);
});
afterAll(async () => { await db.close(); });

describe('Premier secondary report row access', () => {
  it('preserves one permissive SELECT policy per authenticated-only table and the original policy names', async () => {
    const policies = await db.query<{ tablename: string; policyname: string }>(`
      SELECT tablename, policyname FROM pg_policies
      WHERE schemaname='public' AND tablename IN ('expenses','sale_items')
        AND cmd='SELECT' AND permissive='PERMISSIVE' AND roles='{authenticated}'::name[]
      ORDER BY tablename, policyname
    `);
    expect(policies.rows).toEqual([
      { tablename: 'expenses', policyname: 'auth_select_expenses' },
      { tablename: 'sale_items', policyname: 'auth_select_sale_items' },
    ]);
  });
  it('admits recent explicitly authorized expenses without unlimited history, still protects older and other branches',async()=>{
    await permissions(['expenses.view']);
    expect(await select('expenses')).toEqual([1,2]);
    await permissions([]);
    expect(await select('expenses')).toEqual([]);
    await permissions(costing);
    expect(await select('expenses')).toEqual([1,2,3]);
  });
  it('requires full costing permissions and the parent sale in an authorized branch',async()=>{
    expect(await select('sale_items')).toEqual([1,2,3]);
    for(const missing of ['reports.view','reports.costing','history.unlimited']) {
      await permissions(costing.filter(p=>p!==missing));
      expect(await select('sale_items')).toEqual([1]);
    }
    await permissions(costing.filter(p=>p!=='sales.view'));
    expect(await select('sale_items')).toEqual([]);
  });
  it('keeps both ends of manufactured edges within the same authorized branch',async()=>{
    expect(await select('inventory_unit_recipes')).toEqual([1,2]);
    expect(await select('inventory_unit_recipe_units')).toEqual([1,2]);
    await permissions(costing.filter(p=>p!=='reports.costing'));
    expect(await select('inventory_unit_recipes')).toEqual([1]);
    expect(await select('inventory_unit_recipe_units')).toEqual([1]);
  });
  it('does not broaden missing branch grants, disabled modules, or anonymous access',async()=>{
    await db.exec(`SET fixture.disabled='["expenses","costing"]'`);
    for(const table of ['expenses','sale_items','inventory_unit_recipes','inventory_unit_recipe_units']) {
      expect(await select(table)).toEqual([1]);
    }
    await db.exec("SET fixture.disabled='[]'; SET fixture.granted='off';");
    for(const table of ['expenses','sale_items','inventory_unit_recipes','inventory_unit_recipe_units']) {
      expect(await select(table)).toEqual([1]);
    }
    await db.exec('RESET ROLE; SET ROLE anon;');
    for(const table of ['expenses','sale_items','inventory_unit_recipes','inventory_unit_recipe_units']) {
      expect(await select(table)).toEqual([]);
    }
  });
});
