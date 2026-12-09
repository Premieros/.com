// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { netSaleAmount } from '@/features/reporting/numericIntegrity';

it('matches recorded invoice totals for a year without returning invoice rows or bypassing RLS', async () => {
  const db = new PGlite();
  const a = '40000000-0000-0000-0000-000000000001';
  const b = '40000000-0000-0000-0000-000000000002';
  const cashier = '40000000-0000-0000-0000-000000000003';
  const unavailable = '40000000-0000-0000-0000-000000000006';
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE SCHEMA auth;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${cashier}'::uuid $$;
      CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql AS $$
        SELECT current_setting('fixture.report',true) = $1
      $$;
      CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS $$
        SELECT $1 IN ('${a}'::uuid, '${b}'::uuid)
      $$;
      CREATE TABLE public.users(id uuid PRIMARY KEY, full_name text, email text);
      CREATE TABLE public.sales(
        branch_id uuid, cashier_id uuid, warehouse_id uuid, customer_id uuid, table_id uuid,
        created_at timestamptz, total numeric, refunded_amount numeric,
        order_type text, payment_method text, status text, visible boolean
      );
      ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
      CREATE POLICY can_read_sales ON public.sales FOR SELECT TO authenticated USING (visible);
      GRANT SELECT ON public.users, public.sales TO authenticated;
      INSERT INTO public.users VALUES ('${cashier}', 'Fixture Cashier', null);
      INSERT INTO public.sales (branch_id, cashier_id, created_at, total, refunded_amount, payment_method, status, visible)
      SELECT
        CASE WHEN i % 2 = 0 THEN '${a}' ELSE '${b}' END::uuid,
        CASE WHEN i % 3 = 0 THEN null ELSE '${cashier}'::uuid END,
        '2025-01-01T00:00:00Z'::timestamptz + (i % 365) * interval '1 day',
        100 + i % 50, CASE WHEN i % 10 = 0 THEN 250 WHEN i % 4 = 0 THEN 5 ELSE null END,
        CASE WHEN i % 5 = 0 THEN 'card' ELSE 'cash' END, 'completed', i % 7 <> 0
      FROM generate_series(1, 12000) i;
      INSERT INTO public.sales (branch_id, cashier_id, created_at, total, payment_method, visible)
      VALUES ('${a}', '${cashier}', '2026-01-01T00:00:00Z', 999999, 'card', true),
             ('${unavailable}', '${cashier}', '2025-01-01T00:00:00Z', 999999, 'card', true);
    `);
    await db.exec(readFileSync(new URL('../../supabase/migrations/20261209104000_sales_employee_report_grouped.sql', import.meta.url), 'utf8'));
    const dates = ['2025-01-01T00:00:00Z', '2026-01-01T00:00:00Z'];
    const summary = async (branches: string[], payment: string | null) => (await db.query<{
      result: { branch_id: string; cashier_name: string | null; invoice_count: number; net_sales: number }[];
    }>('SELECT public.get_sales_by_employee_report($1, $2, $3, NULL, NULL, NULL, NULL, $4, NULL, NULL) AS result',
      [branches, ...dates, payment])).rows[0].result;

    await db.exec('SET ROLE anon');
    await expect(summary([a], null)).rejects.toThrow(/permission denied/);
    await db.exec('SET ROLE authenticated');
    await expect(summary([a], null)).rejects.toThrow('EMPLOYEE_SALES_REPORT_FORBIDDEN');
    await db.exec("SET fixture.report = 'reports.view'");
    await expect(summary([a, unavailable], null)).rejects.toThrow('EMPLOYEE_SALES_REPORT_FORBIDDEN');

    for (const payment of [null, 'card']) {
      const invoices = (await db.query<{ branch_id: string; cashier_id: string | null; total: number; refunded_amount: number | null }>(
        'SELECT branch_id, cashier_id, total, refunded_amount FROM public.sales WHERE branch_id IN ($1,$2) AND created_at >= $3 AND created_at < $4 AND ($5::text IS NULL OR payment_method = $5)',
        [a, b, ...dates, payment],
      )).rows;
      const groups = await summary([a, b], payment);
      expect(invoices.length).toBeGreaterThan(1000);
      expect(groups).toHaveLength(4);
      for (const group of groups) {
        const source = invoices.filter(sale => sale.branch_id === group.branch_id && (sale.cashier_id ? 'Fixture Cashier' : null) === group.cashier_name);
        expect(group.invoice_count).toBe(source.length);
        expect(group.net_sales).toBe(source.reduce((sum, sale) => sum + netSaleAmount(sale), 0));
      }
    }
  } finally {
    await db.close();
  }
}, 20_000);
