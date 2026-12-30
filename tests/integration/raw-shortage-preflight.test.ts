import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';

const url = process.env.SUPABASE_DB_URL;
const local = !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
(local ? describe : describe.skip)('read-only strict raw shortage preflight', () => {
  const db = new Client({ connectionString: url });
  beforeAll(async () => {
    await db.connect();
    expect((await db.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  });
  afterAll(async () => { await db.end(); });
  it('returns only complete authorized strict shortages and makes no sale, purchase or stock movement', async () => {
    try {
      await db.query(readFileSync(new URL('./raw-shortage-preflight.sql', import.meta.url), 'utf8'));
    } finally { await db.query('ROLLBACK'); }
  }, 60_000);
});
