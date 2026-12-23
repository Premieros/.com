#!/usr/bin/env node
// Loopback-only synthetic workload. Does not accept a URL, tokens, or production data.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { createServer, get, Agent } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';

if (!process.env.PERF_PG_BIN_DIR || process.argv.length > 2) throw Error('Set PERF_PG_BIN_DIR to an installed PostgreSQL bin directory. No target URL is accepted.');
const bin = resolve(process.env.PERF_PG_BIN_DIR);
const dir = await mkdtemp(join(tmpdir(), 'premier-capacity-pg-'));
const password = randomBytes(24).toString('hex');
const passwordFile = join(dir, 'bootstrap-secret');
const data = join(dir, 'db');
const agent = new Agent({ keepAlive: true, maxSockets: 1000 });
let db, server, started = false;
function command(name, args) {
  const result = spawnSync(join(bin, name), args, { encoding: 'utf8', timeout: 25000 });
  if (result.status !== 0) throw Error(name + ': ' + (result.stderr || result.error?.message || 'did not finish'));
}

const plans = {
  sales: 'SELECT id,created_at FROM sales WHERE branch_id=$1 AND NOT is_archived ORDER BY created_at DESC,id DESC LIMIT 20',
  catalog: 'SELECT id,name FROM products WHERE branch_id=$1 AND is_active ORDER BY name,id LIMIT 20',
  report: 'SELECT COUNT(*) AS invoices, sum(total) AS total FROM sales WHERE branch_id=$1 AND NOT is_archived AND created_at >= TIMESTAMPTZ \'2026-01-01\'',
};
const routes = Object.keys(plans);
const percentile = (values, p) => values.sort((a,b)=>a-b)[Math.ceil(values.length*p)-1] ?? 0;
const provisionalTarget = { sales: 400, catalog: 400, report: 800 };
function burstOne(port, n) {
  return new Promise((out) => {
    const start = performance.now();
    const kind = routes[n % routes.length];
    const finish = status => out({ kind, status, ms: performance.now() - start });
    const r = get({ hostname: '127.0.0.1', port, path: '/' + kind + '?b=' + ((n * 13) % 40), agent }, res => {
      res.resume();
      res.once('end', () => finish(res.statusCode));
      res.once('aborted', () => finish(0));
    });
    r.on('error', () => finish(0));
    r.setTimeout(8000, () => r.destroy());
  });
}

try {
  await writeFile(passwordFile, password + '\n', { mode: 0o600 });
  command('initdb', ['-D', data, '-U', 'fixture', '-A', 'scram-sha-256', '--pwfile=' + passwordFile, '--no-locale']);
  await rm(passwordFile);
  const portChooser = createServer();
  await new Promise((res, rej) => { portChooser.once('error', rej); portChooser.listen(0, '127.0.0.1', res); });
  const dbPort = portChooser.address().port;
  await new Promise(res => portChooser.close(res));
  try {
    command('pg_ctl', ['-D', data, '-l', join(dir, 'postgres.log'), '-o', `-h 127.0.0.1 -c unix_socket_directories= -p ${dbPort} -c max_connections=24 -c dynamic_shared_memory_type=mmap`, '-w', 'start']);
  } catch (error) {
    console.error(await readFile(join(dir, 'postgres.log'), 'utf8').catch(() => 'No server log'));
    throw error;
  }
  started = true;
  db = new pg.Pool({ host: '127.0.0.1', port: dbPort, user: 'fixture', password, database: 'postgres', max: 12,
    statement_timeout: 3000, connectionTimeoutMillis: 4000 });
  await db.query(`
    CREATE TABLE products (id bigint PRIMARY KEY, branch_id int NOT NULL, name text NOT NULL, is_active boolean NOT NULL);
    CREATE TABLE sales (id bigint PRIMARY KEY, branch_id int NOT NULL, created_at timestamptz NOT NULL, is_archived boolean NOT NULL, total int NOT NULL);
    CREATE INDEX idx_products_branch ON products (branch_id);
    CREATE INDEX idx_sales_branch_archived_created ON sales (branch_id, is_archived, created_at DESC);
    INSERT INTO products SELECT g, g % 40, 'Item ' || lpad(((g / 40) % 600)::text, 4, '0'), (g / 40) % 7 <> 0 FROM generate_series(1, 150000) g;
    INSERT INTO sales SELECT g, g % 40, '2026-01-01 UTC'::timestamptz + (g / 40000 * interval '1 minute'), (g / 40) % 9 = 0, g%1000 FROM generate_series(1, 150000) g;
    ANALYZE;
  `);
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const key = url.pathname.slice(1);
    const branch = Number(url.searchParams.get('b'));
    if (!Object.hasOwn(plans, key) || !Number.isInteger(branch) || branch < 0 || branch >= 40) {
      res.writeHead(404).end(); return;
    }
    try {
      const result = await db.query(plans[key], [branch]);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result.rows));
    } catch { res.writeHead(503).end(); }
  });
  await new Promise((res, rej) => { server.once('error', rej); server.listen({ host:'127.0.0.1', port:0, backlog:2048 }, res); });
  const port = server.address().port;

  for (const phase of ['baseline', 'candidate']) {
    if (phase === 'candidate') {
      await db.query('BEGIN;\n' + await readFile(new URL('../../supabase/migrations/20261218091232_workload_catalog_and_sales_order_indexes.sql', import.meta.url), 'utf8') + '\nCOMMIT;');
    }
    await Promise.all(Array.from({ length: 60 }, (_, n) => burstOne(port, n)));
    for (const users of [50,250,1000]) {
      const results = await Promise.all(Array.from({ length: users }, (_, n) => burstOne(port, n)));
      assert.equal(results.length, users);
      console.log(JSON.stringify({
        phase, users,
        paths: Object.fromEntries(routes.map(kind => {
          const group = results.filter(row => row.kind === kind);
          const p95 = Math.round(percentile(group.map(row => row.ms), 0.95));
          const failed = group.filter(row => row.status !== 200).length;
          return [kind, { count: group.length, failed, p95, hitProvisionalTarget: failed === 0 && p95 <= provisionalTarget[kind] }];
        })),
      }));
    }
  }
} finally {
  agent.destroy();
  if (server) { server.closeAllConnections(); await new Promise(resolveClose => server.close(resolveClose)); }
  try { if (db) await db.end(); }
  finally { if (started) command('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']); await rm(dir, { recursive: true, force: true }); }
}
