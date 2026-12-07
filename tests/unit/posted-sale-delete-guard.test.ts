// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

const migration = (name: string) =>
  readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8');

it('keeps posted invoices and rolls back earlier sections in a failed branch cleanup', async () => {
  const db = new PGlite();
  const branch = '10000000-0000-4000-8000-000000000001';
  const otherBranch = '10000000-0000-4000-8000-000000000002';
  const posted = '20000000-0000-4000-8000-000000000001';
  const unposted = '20000000-0000-4000-8000-000000000002';

  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE SCHEMA private;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${posted}'::uuid $$;
      CREATE FUNCTION public.is_super_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE TABLE public.branches(id uuid PRIMARY KEY);
      CREATE TABLE public.sales(id uuid PRIMARY KEY, branch_id uuid);
      CREATE TABLE public.journal_entries(branch_id uuid, reference_type text, reference_id uuid);
      CREATE TABLE public.orders(id uuid PRIMARY KEY, branch_id uuid);
      CREATE TABLE public.order_items(order_id uuid);
      CREATE TABLE public.order_kitchen_sends(branch_id uuid);
      CREATE TABLE public.shift_operations(operation_type text, reference_id uuid);
      CREATE TABLE public.customer_payments(sale_id uuid);
      CREATE TABLE public.sale_items(sale_id uuid);
      INSERT INTO public.branches VALUES ('${branch}'), ('${otherBranch}');
      INSERT INTO public.sales VALUES ('${posted}', '${branch}'), ('${unposted}', '${otherBranch}');
      INSERT INTO public.orders VALUES ('${posted}', '${branch}');
      INSERT INTO public.sale_items VALUES ('${posted}');
      INSERT INTO public.journal_entries VALUES
        ('${branch}', 'sale', '${posted}'), ('${branch}', 'sale', '${unposted}');
    `);
    const purgeHelper = migration('20261022211000_full_org_purge_multi_branch_guards.sql')
      .split('-- Preserve all existing business-operation guards')[0];
    await db.exec(purgeHelper);
    await db.exec(migration('20260817100000_admin_data_management_center.sql'));
    await db.exec(migration('20261207150000_protect_posted_sales_from_admin_cleanup.sql'));

    const cleanup = async (branchId: string, section: string) =>
      (await db.query<{ result: object }>(
        'SELECT public.admin_data_delete_section($1, $2) AS result', [branchId, section],
      )).rows[0].result;

    for (const section of ['sales', 'catalog', 'all']) {
      expect(await cleanup(branch, section)).toMatchObject({
        success: false, error: 'DELETE_FAILED', detail: 'SALE_HAS_POSTED_JOURNAL',
      });
    }
    expect((await db.query('SELECT * FROM public.orders')).rows).toHaveLength(1);
    expect((await db.query('SELECT * FROM public.sale_items')).rows).toHaveLength(1);
    expect((await db.query('SELECT * FROM public.journal_entries')).rows).toHaveLength(2);

    expect(await cleanup(otherBranch, 'sales')).toMatchObject({ success: true });
    expect((await db.query('SELECT id FROM public.sales')).rows).toEqual([{ id: posted }]);

    await db.query("SELECT set_config('app.full_org_purge_branch_ids', $1, false)", [otherBranch]);
    await expect(db.query('DELETE FROM public.sales WHERE id=$1', [posted])).rejects.toThrow('SALE_HAS_POSTED_JOURNAL');
    await db.query("SELECT set_config('app.full_org_purge_branch_ids', $1, false)", [branch]);
    await db.query('DELETE FROM public.sales WHERE id=$1', [posted]);
    expect((await db.query('SELECT id FROM public.sales')).rows).toEqual([]);
  } finally {
    await db.close();
  }
}, 20_000);
