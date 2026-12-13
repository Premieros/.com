import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const url = process.env.SUPABASE_DB_URL;
if (!url || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
  throw new Error('Movement actor tests require an owned, local PostgreSQL database.');
}

describe('Premier recorded actor labels preserve live row security', () => {
  let db: pg.Client;
  const viewer = randomUUID();
  const creator = randomUUID();
  const otherViewer = randomUUID();
  const foreignCreator = randomUUID();
  const localBranch = randomUUID();
  const foreignBranch = randomUUID();
  let visible: string;
  let hidden: string;
  let history: string;
  const checks: Record<string, string> = {
    expenses: 'expenses.view', sales: 'sales.view', purchases: 'purchases.view',
    treasury_transactions: 'accounts.view', customer_payments: 'accounts.view',
    supplier_payments: 'accounts.view', warehouse_transfers: 'inventory.view',
    stock_counts: 'inventory.view', purchase_requests: 'purchases.requests',
    rfqs: 'purchases.rfq', waste_entries: 'waste.view', journal_entries: 'accounts.view',
    inventory_ledger: 'inventory.ledger.view', purchase_receipts: 'purchases.receiving',
    audit_log: 'audit.view', shifts: 'shifts.view',
  };

  async function asViewer<T extends pg.QueryResultRow = pg.QueryResultRow>(query: string, args: unknown[] = []) {
    await db.query('SAVEPOINT actor_view');
    try {
      await db.query("SELECT set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",
        [viewer, JSON.stringify({ sub: viewer, role: 'authenticated' })]);
      await db.query('SET LOCAL ROLE authenticated');
      return (await db.query<T>(query, args)).rows;
    } finally {
      await db.query('ROLLBACK TO SAVEPOINT actor_view');
      await db.query('RELEASE SAVEPOINT actor_view');
    }
  }
  const labels = (source: string, ids: (string | null)[]) =>
    asViewer('SELECT * FROM public.get_movement_actor_labels($1,$2::text[])', [source, ids]);

  beforeAll(async () => {
    db = new pg.Client({ connectionString: url });
    await db.connect();
    expect((await db.query('SELECT auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await db.query('BEGIN');
    for (const id of [localBranch, foreignBranch]) {
      const org = randomUUID();
      await db.query('INSERT INTO public.organizations(id,name,slug) VALUES($1,$2,$3)', [org, 'Actor CI', 'actor-' + org]);
      await db.query('INSERT INTO public.branches(id,name,organization_id,is_active) VALUES($1,$2,$3,true)', [id, 'Actor CI', org]);
    }
    await db.query("SELECT set_config('app.register_branch','on',true)");
    for (const [id, name, role, branch] of [
      [viewer, 'Viewer', 'cashier', localBranch],
      [creator, 'Original actor', 'branch_manager', localBranch],
      [otherViewer, 'Foreign viewer', 'cashier', foreignBranch],
      [foreignCreator, 'Foreign actor', 'branch_manager', foreignBranch],
    ]) {
      const email = id + '@example.invalid';
      await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [id, email]);
      await db.query('INSERT INTO public.users(id,email,full_name,role,branch_id,is_active) VALUES($1,$2,$3,$4,$5,true)',
        [id,email,name,role,branch]);
    }
    await db.query("SELECT set_config('app.register_branch','off',true)");
    await db.query(`UPDATE public.roles SET permissions = (
      COALESCE(permissions,'[]'::jsonb) - 'users.view' - 'users.manage' - 'history.unlimited'
    ) || $1::jsonb WHERE role='cashier'`, [JSON.stringify([...new Set(Object.values(checks))])]);
    const expense = async (branch: string, actor: string, days: number) =>
      (await db.query<{id:string}>(`INSERT INTO public.expenses
        (category,description,amount,branch_id,expense_date,created_at,payment_method,created_by)
        VALUES ('other','actor-test',1,$1,CURRENT_DATE - $3::int,now() - make_interval(days => $3),'cash',$2)
        RETURNING id`,[branch,actor,days])).rows[0].id;
    visible = await expense(localBranch,creator,0);
    hidden = await expense(foreignBranch,foreignCreator,0);
    history = await expense(localBranch,creator,2000);
  });
  afterAll(async () => {
    if (db) { await db.query('ROLLBACK').catch(() => {}); await db.end(); }
  });

  it('returns the recorded display name without expanding directory or tenant access', async () => {
    expect(await asViewer('SELECT id FROM public.users WHERE id IN ($1,$2)', [creator,foreignCreator])).toEqual([]);
    expect(await labels('expenses',[visible,hidden])).toEqual([
      { row_id: visible, actors: { created_by: 'Original actor', voided_by: null } },
    ]);
  });
  it('uses the current financial RLS policy and any later restrictive source policy', async () => {
    const expected = await asViewer<{id:string}>('SELECT id FROM public.expenses WHERE id IN ($1,$2)', [visible,history]);
    const actual = await labels('expenses',[visible,history]);
    expect(actual.map(row => row.row_id).sort()).toEqual(expected.map(row => row.id).sort());
    await db.query('SAVEPOINT restrictive_actor');
    try {
      await db.query('CREATE POLICY ci_new_hide_expenses ON public.expenses AS RESTRICTIVE FOR SELECT TO authenticated USING (false)');
      expect(await labels('expenses',[visible])).toEqual([]);
      await db.query('ALTER TABLE public.expenses DISABLE ROW LEVEL SECURITY');
      expect(await labels('expenses',[visible])).toEqual([]);
    } finally {
      await db.query('ROLLBACK TO SAVEPOINT restrictive_actor');
      await db.query('RELEASE SAVEPOINT restrictive_actor');
    }
  });
  it('does not expose account reads, role switching or anonymous/invalid requests', async () => {
    expect(await labels('users',[creator])).toEqual([]);
    expect(await labels('expenses',[visible,null])).toEqual([]);
    expect(await labels('expenses',Array(101).fill(visible))).toEqual([]);
    expect(await asViewer("SELECT pg_has_role('authenticated','premier_movement_actor_projector','MEMBER') allowed")).toEqual([{ allowed:false }]);
    expect((await db.query("SELECT has_function_privilege('anon','public.get_movement_actor_labels(text,text[])','EXECUTE') allowed")).rows)
      .toEqual([{ allowed:false }]);
  });
  it('plans every whitelisted source against the canonical schema', async () => {
    for (const [source, permission] of Object.entries(checks)) {
      expect(await asViewer('SELECT public.can_permission($1) permitted',[permission]), source).toEqual([{permitted:true}]);
      expect(await labels(source,[source === 'inventory_ledger' ? '1' : randomUUID()]), source).toEqual([]);
    }
  });
});
