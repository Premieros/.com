import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { it, expect } from 'vitest';

const dsn = process.env.SUPABASE_DB_URL;
if (!dsn || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(dsn).hostname)) {
  throw new Error('CRAFTY fixture integration requires disposable loopback PostgreSQL');
}

const branch = 'caaf7000-0000-4000-8000-000000000002';
const fixture = readFileSync('supabase/ci/fixtures/crafty_demo_data.sql', 'utf8');
const body = fixture.replace(/\bBEGIN;\n/, '').replace(/COMMIT;\s*$/, '');

it('requires explicit opt-in, seeds 30/12/8/5 scoped demo rows and can be repeated without duplicates', async () => {
  const db = new Client({ connectionString: dsn });
  await db.connect();
  try {
    expect((await db.query('SELECT auth.is_ci_stub() AS is_fixture')).rows[0]?.is_fixture).toBe(true);
    await db.query('BEGIN');
    await db.query('SAVEPOINT missing_opt_in');
    await expect(db.query(body)).rejects.toThrow('restricted to an opted-in disposable database');
    await db.query('ROLLBACK TO SAVEPOINT missing_opt_in');
    await db.query("SET LOCAL premier.allow_crafty_demo_fixture = 'local-test-only'");
    for (let i = 0; i < 2; i += 1) {
      await db.query(body);
      const result = await db.query(`
        SELECT
          (SELECT count(*)::int FROM public.products WHERE branch_id=$1 AND is_demo) AS products,
          (SELECT count(*)::int FROM public.raw_materials WHERE branch_id=$1 AND code LIKE 'CRAFTY-DEMO-%') AS raw,
          (SELECT count(*)::int FROM public.customers WHERE branch_id=$1 AND is_demo AND email LIKE '%@crafty.example.invalid') AS customers,
          (SELECT count(*)::int FROM public.suppliers WHERE branch_id=$1 AND email LIKE '%@crafty.example.invalid') AS suppliers,
          (SELECT count(*)::int FROM public.recipes WHERE branch_id=$1) AS recipes,
          (SELECT count(*)::int FROM public.sales WHERE branch_id=$1) AS sales,
          (SELECT count(*)::int FROM public.purchases WHERE branch_id=$1) AS purchases,
          (SELECT count(*)::int FROM public.products WHERE branch_id=$1 AND NOT (
            business_attributes ?& ARRAY['inner_length_mm','inner_width_mm','inner_height_mm','board_grade']
          )) AS incomplete
        `, [branch]);
      expect(result.rows[0]).toEqual({ products: 30, raw: 12, customers: 8, suppliers: 5, recipes: 30, sales: 0, purchases: 0, incomplete: 0 });
    }
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
