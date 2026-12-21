import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const local = !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
(local ? it : it.skip)('blocks OAuth access outside MCP via Storage and Realtime while preserving browser access', async () => {
  const db = new Client({ connectionString: url });
  await db.connect();
  const q = (sql: string, args: unknown[] = []) => db.query(sql, args);
  try {
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('BEGIN');
    // The disposable CI database has no hosted service schemas. Create minimal
    // equivalents and grant the same role used by native OAuth/browser JWTs.
    await q('CREATE SCHEMA IF NOT EXISTS storage; CREATE SCHEMA IF NOT EXISTS realtime');
    await q('CREATE TABLE IF NOT EXISTS storage.objects (id integer primary key); CREATE TABLE IF NOT EXISTS realtime.messages (id integer primary key); CREATE TABLE public.mcp_ci_realtime_source (id integer primary key)');
    for (const table of ['storage.objects', 'realtime.messages', 'public.mcp_ci_realtime_source']) {
      await q(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY; GRANT SELECT, INSERT, UPDATE, DELETE ON ${table} TO authenticated; CREATE POLICY mcp_ci_existing_permission ON ${table} FOR ALL TO authenticated USING (true) WITH CHECK (true); INSERT INTO ${table} (id) VALUES (1)`);
    }
    await q('GRANT USAGE ON SCHEMA storage,realtime TO authenticated');
    await q("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime') THEN CREATE PUBLICATION supabase_realtime; END IF; END $$; ALTER PUBLICATION supabase_realtime ADD TABLE public.mcp_ci_realtime_source");
    await q(readFileSync(new URL('../../supabase/migrations/20261221183500_premier_mcp_service_boundaries.sql', import.meta.url), 'utf8'));
    const identity = (oauth: boolean) => q("SELECT set_config('app.jwt',$1,true)", [JSON.stringify({ role: 'authenticated', ...(oauth ? { client_id: 'synthetic-oauth-client' } : {}) })]);
    await identity(false);
    await q('SET LOCAL ROLE authenticated');
    for (const table of ['storage.objects','realtime.messages','public.mcp_ci_realtime_source']) {
      expect((await q(`SELECT count(*)::int n FROM ${table}`)).rows[0].n).toBe(1);
    }
    await q('INSERT INTO storage.objects(id) VALUES(2)');
    await q('RESET ROLE');
    await identity(true);
    await q('SET LOCAL ROLE authenticated');
    for (const table of ['storage.objects','realtime.messages','public.mcp_ci_realtime_source']) {
      expect((await q(`SELECT count(*)::int n FROM ${table}`)).rows[0].n).toBe(0);
    }
    await q('SAVEPOINT deny_write');
    await expect(q('INSERT INTO storage.objects(id) VALUES(3)')).rejects.toThrow(/row-level security/);
    await q('ROLLBACK TO SAVEPOINT deny_write');
    await q('RESET ROLE');
    await identity(false);
    await q('SET LOCAL ROLE authenticated');
    expect((await q('SELECT count(*)::int n FROM storage.objects')).rows[0].n).toBe(2);
    await q('RESET ROLE');
    const browserClaims = { role: 'authenticated', sub: 'test-user', email: 'test@ci.invalid' };
    const oauthClaims = { ...browserClaims, client_id: 'test-oauth-client' };
    const checkHook = (claims: object) => q('SELECT public.premier_mcp_access_token_hook($1::jsonb) v',[JSON.stringify({claims})]);
    expect((await checkHook(browserClaims)).rows[0].v).toEqual({claims:browserClaims});
    expect((await checkHook(oauthClaims)).rows[0].v).toEqual({claims:{...oauthClaims,role:'premier_mcp_agent'}});
    expect((await q("SELECT pg_has_role('premier_mcp_agent','authenticated','MEMBER') browser, pg_has_role('premier_mcp_agent','premier_mcp_reader','MEMBER') reader")).rows[0]).toEqual({browser:false,reader:false});
    for (const table of ['storage.objects','realtime.messages','public.mcp_ci_realtime_source']) {
      expect((await q("SELECT has_table_privilege('premier_mcp_agent',$1,'SELECT,INSERT,UPDATE,DELETE') allowed",[table])).rows[0].allowed).toBe(false);
    }
    expect((await q("SELECT has_function_privilege('premier_mcp_agent','public.premier_mcp_query(text,uuid,jsonb)','execute') invoke")).rows[0].invoke).toBe(true);
    await q('CREATE TABLE realtime.subscription (id integer PRIMARY KEY, claims jsonb NOT NULL, action_filter text)');
    // CI's bare database has no native subscription table; install the exact
    // production guard on the synthetic service table after creating it.
    await q('DROP FUNCTION public.premier_mcp_realtime_subscription_guard()');
    await q(readFileSync(new URL('../../supabase/migrations/20261221185500_premier_mcp_realtime_subscription_guard.sql',import.meta.url),'utf8'));
    await q('INSERT INTO realtime.subscription VALUES (1,$1,$2)',[JSON.stringify(browserClaims),'DELETE']);
    await q('SAVEPOINT deny_subscription');
    await expect(q('INSERT INTO realtime.subscription VALUES (2,$1,$2)',[JSON.stringify({...oauthClaims,role:'premier_mcp_agent'}),'DELETE'])).rejects.toThrow('MCP_REALTIME_SUBSCRIPTION_NOT_ALLOWED');
    await q('ROLLBACK TO SAVEPOINT deny_subscription');
    await q('SAVEPOINT deny_subscription_update');
    await expect(q('UPDATE realtime.subscription SET claims=$1 WHERE id=1',[JSON.stringify(oauthClaims)])).rejects.toThrow('MCP_REALTIME_SUBSCRIPTION_NOT_ALLOWED');
    await q('ROLLBACK TO SAVEPOINT deny_subscription_update');
    expect((await q('SELECT count(*)::int n FROM realtime.subscription')).rows[0].n).toBe(1);
  } finally {
    await q('ROLLBACK');
    await db.end();
  }
});
