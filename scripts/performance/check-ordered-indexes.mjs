import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const migration = new URL('../../supabase/migrations/20261218091232_workload_catalog_and_sales_order_indexes.sql', import.meta.url);
const db = new PGlite();
try {
  await db.exec(`
    CREATE TABLE products (id bigint PRIMARY KEY, branch_id int NOT NULL, name text NOT NULL, is_active boolean NOT NULL);
    CREATE TABLE sales (id bigint PRIMARY KEY, branch_id int NOT NULL, created_at timestamptz NOT NULL, is_archived boolean NOT NULL);
    CREATE INDEX idx_products_branch ON products (branch_id);
    CREATE INDEX idx_sales_branch_archived_created ON sales (branch_id, is_archived, created_at DESC);
    INSERT INTO products SELECT g, g % 40, 'Item ' || lpad(((g / 40) % 600)::text, 4, '0'), (g / 40) % 7 <> 0 FROM generate_series(1, 150000) g;
    INSERT INTO sales SELECT g, g % 40, '2026-01-01 UTC'::timestamptz + ((g / 40000) * interval '1 minute'), (g / 40) % 9 = 0 FROM generate_series(1, 150000) g;
    ANALYZE;
  `);
  const checks = [
    {
      query: 'SELECT id,name FROM products WHERE branch_id=8 AND is_active ORDER BY name,id LIMIT 20',
      index: 'idx_products_active_branch_name_id',
    },
    {
      query: `SELECT id,created_at FROM sales WHERE branch_id=8 AND NOT is_archived
              ORDER BY created_at DESC,id DESC LIMIT 20`,
      index: 'idx_sales_visible_branch_created_id',
    },
  ];
  async function explain(query) {
    const { rows } = await db.query('EXPLAIN (ANALYZE, FORMAT JSON) ' + query);
    const value = rows[0]['QUERY PLAN'][0];
    const nodes = (node) => [node['Index Name'] ?? node['Node Type'], ...(node.Plans ?? []).flatMap(nodes)];
    return { nodes: nodes(value.Plan), milliseconds: value['Execution Time'] };
  }
  const before = [];
  for (const { query } of checks) before.push({ plan: await explain(query), rows: (await db.query(query)).rows });
  await db.exec('BEGIN;\n' + await readFile(migration, 'utf8') + '\nCOMMIT;');
  for (const [i, { query, index }] of checks.entries()) {
    const after = await explain(query);
    assert(after.nodes.includes(index), JSON.stringify(after));
    assert.deepEqual((await db.query(query)).rows, before[i].rows);
    console.log(JSON.stringify({ index, before: before[i].plan, after, identicalRows: before[i].rows.length }));
  }
} finally {
  await db.close();
}
