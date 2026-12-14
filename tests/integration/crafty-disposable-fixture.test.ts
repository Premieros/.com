import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { it, expect } from 'vitest';

const dsn = process.env.SUPABASE_DB_URL;
const containerId = process.env.CRAFTY_CI_POSTGRES_CONTAINER;
if (!dsn || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(dsn).hostname)) {
  throw new Error('CRAFTY fixture integration requires disposable loopback PostgreSQL');
}
if (containerId && (!process.env.CI || !/^[a-f0-9]{64}$/.test(containerId))) {
  throw new Error('CRAFTY socket test accepts only the CI PostgreSQL service container ID');
}

const branch = 'caaf7000-0000-4000-8000-000000000002';
const fixture = readFileSync('supabase/ci/fixtures/crafty_demo_data.sql', 'utf8');
const body = fixture.replace(/\bBEGIN;\n/, '').replace(/COMMIT;\s*$/, '');
const expected = { products: 30, raw: 12, customers: 8, suppliers: 5, recipes: 30, sales: 0, purchases: 0, incomplete: 0 };
const counts = `
  SELECT
    (SELECT count(*)::int FROM public.products WHERE branch_id='${branch}' AND is_demo) AS products,
    (SELECT count(*)::int FROM public.raw_materials WHERE branch_id='${branch}' AND code LIKE 'CRAFTY-DEMO-%') AS raw,
    (SELECT count(*)::int FROM public.customers WHERE branch_id='${branch}' AND is_demo AND email LIKE '%@crafty.example.invalid') AS customers,
    (SELECT count(*)::int FROM public.suppliers WHERE branch_id='${branch}' AND email LIKE '%@crafty.example.invalid') AS suppliers,
    (SELECT count(*)::int FROM public.recipes WHERE branch_id='${branch}') AS recipes,
    (SELECT count(*)::int FROM public.sales WHERE branch_id='${branch}') AS sales,
    (SELECT count(*)::int FROM public.purchases WHERE branch_id='${branch}') AS purchases,
    (SELECT count(*)::int FROM public.products WHERE branch_id='${branch}' AND NOT (
      business_attributes ?& ARRAY['inner_length_mm','inner_width_mm','inner_height_mm','board_grade']
    )) AS incomplete
`;

it('requires explicit opt-in, seeds 30/12/8/5 scoped demo rows and can be repeated without duplicates', async () => {
  if (containerId) {
    // A GitHub-host port forwards into Docker. PostgreSQL sees its bridge
    // address, not loopback. Use its Unix socket without relaxing the fixture.
    const socketPg = (input: string) => spawnSync('docker', [
      'exec', '-i', '-u', 'postgres', containerId, 'psql',
      '-X', '--no-password', '-h', '/var/run/postgresql', '-U', 'postgres', '-d', 'postgres',
      '-v', 'ON_ERROR_STOP=1', '-qAt',
    ], { input, encoding: 'utf8', timeout: 20000 });
    const refused = socketPg(`BEGIN;\n${body}\nROLLBACK;`);
    expect(refused.error).toBeUndefined();
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain('restricted to an opted-in disposable database');

    const stats = `SELECT row_to_json(c) FROM (${counts}) AS c;`;
    const applied = socketPg(`
      BEGIN;
      SELECT (inet_server_addr() IS NULL AND auth.is_ci_stub()) AS socket_stub;
      SET LOCAL premier.allow_crafty_demo_fixture = 'local-test-only';
      ${body}
      ${stats}
      ${body}
      ${stats}
      ROLLBACK;
      SELECT count(*) FROM public.organizations WHERE slug='demo-crafty-carton-factory';
    `);
    expect(applied.error).toBeUndefined();
    expect(applied.status, applied.stderr).toBe(0);
    const [socket, first, second, afterRollback] = applied.stdout.trim().split(/\r?\n/);
    expect(socket).toBe('t');
    expect(JSON.parse(first)).toEqual(expected);
    expect(JSON.parse(second)).toEqual(expected);
    expect(afterRollback).toBe('0');
    return;
  }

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
      expect((await db.query(counts)).rows[0]).toEqual(expected);
    }
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
