import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Client } from 'pg';

// This is the disposable runner's replay ledger, not Supabase's live ledger.
// Only select the already-installed branch if the exact SQL was really replayed.
export async function isExactSevenReplayInstalled(db: Client): Promise<boolean> {
  const { rows: catalog } = await db.query("select to_regclass('public.schema_migrations') is not null as exists");
  if (!catalog[0]?.exists) return false;
  const { rows } = await db.query<{checksum: string}>(
    "select checksum from public.schema_migrations where version = $1",
    ['20261211192720_premier_erp_exact_seven'],
  );
  if (rows.length === 0) return false;
  const bytes = readFileSync(new URL('../../../supabase/migrations/20261211192720_premier_erp_exact_seven.sql', import.meta.url));
  const blob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  const checksum = createHash('sha256').update(bytes).digest('hex');
  if (blob !== 'c9279c4947ba144cd4a0e98dfec45b246e328139' || rows[0]?.checksum !== checksum) {
    throw new Error('Unexpected historical ERP release checksum in disposable replay');
  }
  return true;
}
