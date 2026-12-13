// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

it('reconciles annual recorded invoice cents without row caps or widened access', async () => {
  const db = new PGlite();
  const uuid = (n: number) => `bc000000-0000-0000-0000-${n.toString(16).padStart(12, '0')}`;
  const [a, b, forbidden, actor, first, second, drinks, food] = Array.from({ length: 8 }, (_, i) => uuid(i + 1));
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE SCHEMA auth;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${actor}'::uuid $$;
      CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql AS $$
        SELECT current_setting('fixture.report',true) = $1
      $$;
      CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT $1 IN ('${a}'::uuid, '${b}'::uuid)
      $$;
      CREATE TABLE public.products(id uuid PRIMARY KEY, category_id uuid, name text);
      CREATE TABLE public.sales(
        id uuid PRIMARY KEY, branch_id uuid, cashier_id uuid, warehouse_id uuid, customer_id uuid,
        created_at timestamptz, total numeric, refunded_amount numeric,
        order_type text, payment_method text, status text, visible boolean
      );
      CREATE TABLE public.sale_items(
        id uuid PRIMARY KEY, sale_id uuid REFERENCES public.sales(id), product_id uuid,
        quantity numeric, refunded_quantity numeric, total numeric, refunded_amount numeric
      );
      ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
      CREATE POLICY can_read_sales ON public.sales FOR SELECT TO authenticated USING (visible);
      CREATE POLICY can_read_items ON public.sale_items FOR SELECT TO authenticated
      USING (EXISTS (SELECT FROM public.sales WHERE sales.id = sale_items.sale_id));
      GRANT SELECT ON public.products, public.sales, public.sale_items TO authenticated;
      INSERT INTO public.products VALUES ('${first}', '${drinks}', 'Same Name'), ('${second}', '${food}', 'Same Name');
      INSERT INTO public.sales
      SELECT md5('invoice' || n)::uuid, CASE WHEN n % 2 = 0 THEN '${a}' ELSE '${b}' END::uuid,
        '${actor}', null, null,
        '2025-01-01T00:00:00+02:00'::timestamptz + (n % 365) * interval '1 day',
        10.02, 0.01, 'dine_in', CASE WHEN n % 3 = 0 THEN 'cash' ELSE 'card' END, 'completed', n % 7 <> 0
      FROM generate_series(1, 12000) n;
      INSERT INTO public.sale_items
      SELECT md5(s.id::text || 'a')::uuid, s.id, '${first}'::uuid, 2, 1, 12, 2 FROM public.sales s
      UNION ALL
      SELECT md5(s.id::text || 'b')::uuid, s.id, '${second}'::uuid, 1, 0, 10, 0 FROM public.sales s;
      INSERT INTO public.sales VALUES
        ('${uuid(80)}', '${a}', null,null,null,'2026-01-01T00:00:00+02:00',999,0,null,null,null,true),
        ('${uuid(81)}', '${forbidden}', null,null,null,'2025-05-01T00:00:00+02:00',999,0,null,null,null,true);
    `);
    await db.exec(readFileSync(new URL('../../supabase/migrations/20261213114700_product_sales_summary.sql', import.meta.url), 'utf8'));

    type Row = { branch_id: string; product_id: string; product_name: string; quantity: number; net_cents: number };
    const dates = ['2025-01-01T00:00:00+02:00', '2026-01-01T00:00:00+02:00'];
    const summary = async (branches: string[], product: string | null = null, category: string | null = null, payment: string | null = null, period = dates) =>
      (await db.query<{ result: Row[] }>(
        'SELECT public.get_sales_by_product_report($1,$2,$3,NULL,NULL,NULL,NULL,$4,NULL,$5,$6) AS result',
        [branches, ...period, payment, product, category])).rows[0].result;

    await db.exec('SET ROLE anon');
    await expect(summary([a])).rejects.toThrow(/permission denied/);
    await db.exec('SET ROLE authenticated');
    await expect(summary([a])).rejects.toThrow('PRODUCT_SALES_REPORT_FORBIDDEN');
    await db.exec("SET fixture.report = 'reports.view'");
    await expect(summary([a, forbidden])).rejects.toThrow('PRODUCT_SALES_REPORT_FORBIDDEN');

    for (const [branches, payment, period] of [
      [[a, b], null, dates],
      [[a], 'card', ['2025-05-01T00:00:00+02:00', '2025-06-01T00:00:00+02:00']],
    ] as const) {
      const groups = await summary([...branches], null, null, payment, [...period]);
      const invoices = (await db.query<{ n: number; cents: number }>(
        'SELECT count(*)::integer n, sum(round((total-refunded_amount)*100))::integer cents FROM public.sales WHERE branch_id = ANY($1::uuid[]) AND created_at >= $2 AND created_at < $3 AND ($4::text IS NULL OR payment_method = $4)',
        [branches, ...period, payment],
      )).rows[0];
      if (branches.length === 2) expect(invoices.n).toBeGreaterThan(10_000);
      expect(groups).toHaveLength(branches.length * 2);
      expect(groups.reduce((sum, row) => sum + row.net_cents, 0)).toBe(invoices.cents);
      expect(groups.reduce((sum, row) => sum + row.quantity, 0)).toBe(invoices.n * 2);
      const selected = groups.filter(row => row.product_id === first);
      expect(await summary([...branches], first, null, payment, [...period])).toEqual(selected);
      expect(await summary([...branches], null, drinks, payment, [...period])).toEqual(selected);
      expect(selected.reduce((sum, row) => sum + row.net_cents, 0)).toBeLessThan(invoices.cents);
    }

    await db.exec(`RESET ROLE; INSERT INTO public.sales VALUES
      ('${uuid(82)}','${a}',null,null,null,'2025-06-01T00:00:00+02:00',10,0,null,null,null,true);
      SET ROLE authenticated;`);
    await expect(summary([a])).rejects.toThrow('UNALLOCATED_INVOICE_REVENUE');
  } finally {
    await db.close();
  }
}, 20_000);
