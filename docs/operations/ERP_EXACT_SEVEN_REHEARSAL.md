# Premier ERP exact release rehearsal

Review only. The reviewed SQL lives outside the automatic Supabase migration directory. Do not publish or apply on the strength of the rehearsal alone.

- Exact order: ERP006 (two), ERP003, ERP002 (two), ERP004, ERP005. Inverse order is required for reversal.
- ERP005 preserves section cleanup for genuinely unused branches. It refuses a busy branch without waiting, refuses existing operational records and linked journals, checks the precise immediate foreign keys it relies on, and leaves the canonical floor-plan deletion route and standard void/refund paths alone. The old `tables` and `all` sections cannot safely include canonical floor-plan deletion, so this release does not broaden them. The legacy demo-data seeder is isolated from production.
- The combined rehearsal uses only loopback PostgreSQL 17.6. Replayed Supabase ACL and approved kitchen fixtures intentionally match the narrow catalog snapshot, not the whole hosted database. The test does not download customer records or credentials. Raw writer normalization is limited to one definition whose expected fingerprint proves the CRLF-only difference.
- Recovery gate remains open: the operating account is Free and shows no provider-scheduled backups. Make an approved encrypted operator-owned backup, validate a separate isolated restore and record the actual time and data coverage. Do not restore over active production to test it.
- Then obtain independent inventory/finance/security and release review, convert vetted forward SQL into canonical migrations, run fresh read-only drift and deploy checks, and do the controlled Cloudflare release from main. Historical balance reconciliation and Vercel are out of scope.
