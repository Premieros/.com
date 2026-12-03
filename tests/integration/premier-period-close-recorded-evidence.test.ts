import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const local = !!url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);

it.runIf(local)('reads only saved branch closes, keeps zero and missing distinct, and blocks unauthorized scopes', async () => {
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    expect((await db.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await db.query('BEGIN');
    const org = randomUUID(), home = randomUUID(), other = randomUUID(), user = randomUUID();
    const email = `${user}@ci.invalid`;
    await db.query("insert into public.organizations(id,name,slug) values($1,'Close Evidence Fixture',$2)", [org,`close-evidence-${org}`]);
    await db.query("insert into public.branches(id,name,organization_id) values($1,'Home',$3),($2,'Other',$3)", [home,other,org]);
    await db.query("insert into auth.users(id,email) values($1,$2)", [user,email]);
    await db.query("select set_config('app.register_branch','on',true)");
    await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'Close Reviewer','cashier',$3,true)", [user,email,home]);
    await db.query("select set_config('app.register_branch','off',true)");
    await db.query("update public.roles set permissions='[\"reports.view\",\"reports.financial\",\"history.unlimited\"]'::jsonb where role='cashier'");
    await db.query(`insert into public.daily_closes(branch_id,business_date,report_snapshot)
      values ($1,'2026-11-01','{"success":true,"net_sales":0}'),($1,'2026-11-02','{}'),
             ($1,'2026-11-04','{"success":true,"net_sales":128.25}'),($2,'2026-11-01','{"success":true,"net_sales":999}')`, [home,other]);
    const setIdentity = (id: string) => db.query(
      "select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",
      [id, JSON.stringify(id ? { sub: id, role: 'authenticated' } : {})],
    );
    const evidence = (branch: string, to = '2026-11-30') => db.query(
      'select business_date::text, snapshot_available, net_sales::float8 from public.get_period_close_recorded_evidence($1,$2,$3)',
      [branch,'2026-11-01',to],
    );
    await db.query('SAVEPOINT anonymous_evidence');
    await db.query('SET LOCAL ROLE anon');
    await expect(evidence(home)).rejects.toMatchObject({ code: '42501' });
    await db.query('ROLLBACK TO SAVEPOINT anonymous_evidence');

    await db.query('SET LOCAL ROLE authenticated');
    await db.query('SAVEPOINT missing_session');
    await expect(evidence(home)).rejects.toThrow('AUTH_REQUIRED');
    await db.query('ROLLBACK TO SAVEPOINT missing_session');
    await setIdentity(user);
    expect((await evidence(home)).rows).toEqual([
      { business_date:'2026-11-01', snapshot_available:true, net_sales:0 },
      { business_date:'2026-11-02', snapshot_available:false, net_sales:null },
      { business_date:'2026-11-04', snapshot_available:true, net_sales:128.25 },
    ]);
    await db.query('SAVEPOINT wrong_branch');
    await expect(evidence(other)).rejects.toThrow('BRANCH_ACCESS_DENIED');
    await db.query('ROLLBACK TO SAVEPOINT wrong_branch');
    await db.query('SAVEPOINT oversized_range');
    await expect(evidence(home,'2026-12-10')).rejects.toThrow('INVALID_DATE_RANGE');
    await db.query('ROLLBACK TO SAVEPOINT oversized_range');
    for (const permission of ['reports.view', 'reports.financial', 'history.unlimited']) {
      await db.query('SAVEPOINT missing_permission');
      await db.query('RESET ROLE');
      await setIdentity('');
      await db.query("update public.roles set permissions=permissions-$1::text where role='cashier'", [permission]);
      await setIdentity(user);
      await db.query('SET LOCAL ROLE authenticated');
      await expect(evidence(home)).rejects.toThrow('PERMISSION_DENIED');
      await db.query('ROLLBACK TO SAVEPOINT missing_permission');
    }
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
