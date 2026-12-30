import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';

const url = process.env.SUPABASE_DB_URL;
const local = !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
(local ? describe : describe.skip)('strict direct raw shortage checkout, synthetic canonical parity', () => {
  const db = new Client({ connectionString: url });
  beforeAll(async () => {
    await db.connect();
    expect((await db.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  });
  afterAll(async () => { await db.end(); });
  it('returns complete shortage only after rollback; shared writer preserves actual positive finance and idempotency', async () => {
    const sql = readFileSync(new URL('./raw-shortage-checkout-parity.sql', import.meta.url), 'utf8');
    try { await db.query(sql); }
    finally { await db.query('ROLLBACK'); }
  }, 60_000);
});
