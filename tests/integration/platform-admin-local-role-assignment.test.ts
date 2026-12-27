import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const connectionString = process.env.SUPABASE_DB_URL;
const local = !!connectionString && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(connectionString).hostname);
(local ? describe : describe.skip)('platform admin branch-local role assignment integrity', () => {
  const db = new Client({ connectionString });
  beforeAll(async () => { await db.connect(); });
  afterAll(async () => { await db.end(); });
  it('rejects mismatched primary roles through native create and edit, preserves valid assignments and explicit grants', async () => {
    const [orgA, orgB, home, sibling, foreign, admin] = Array.from({ length: 6 }, () => randomUUID());
    const role = 'ci_local_' + randomUUID().replace(/-/g, '');
    const email = () => 'ci-role-' + randomUUID() + '@example.invalid';
    const q = (sql: string, args: unknown[] = []) => db.query(sql, args);
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('begin');
    try {
      await q("select set_config('app.register_branch','on',true)");
      await q("insert into public.organizations(id,name,slug) values($1,'CI Role A',$1::uuid::text),($2,'CI Role B',$2::uuid::text)", [orgA, orgB]);
      await q("insert into public.branches(id,organization_id,name,is_active) values($1,$4,'Role Home',true),($2,$4,'Role Sibling',true),($3,$5,'Role Foreign',true)", [home, sibling, foreign, orgA, orgB]);
      const adminEmail = email();
      await q('insert into auth.users(id,email) values($1,$2)', [admin, adminEmail]);
      await q("insert into public.users(id,email,username,full_name,role,branch_id,is_active) values($1,$2,$1::uuid::text,'CI Admin','super_admin',null,true)", [admin, adminEmail]);
      await q("select set_config('app.register_branch','off',true)");
      await q("insert into public.roles(role,name_ar,name_en,scope,branch_id,permissions,is_active) values($1,'CI Local','CI Local','branch',$2,'[\"products.view\"]'::jsonb,true)", [role, home]);
      const signIn = async (id: string) => {
        await q('reset role');
        await q("select set_config('app.user_id',$1,true),set_config('request.jwt.claim.sub',$1,true),set_config('app.jwt',$2,true)", [id, JSON.stringify({ sub: id, role: 'authenticated' })]);
        await q('set local role authenticated');
      };
      const create = async (branch: string | null, roleCode: string, address: string) => (await q(
        'select public.create_user($1,$2,$3,$4,$5,true,$6) result',
        [address, 'CI-only-Synthetic-Pass-123', 'CI Native Role User', roleCode, branch, address.split('@')[0]],
      )).rows[0].result;
      await signIn(admin);
      expect((await q('select public.is_pos_admin() ok')).rows[0].ok).toBe(true);
      const deniedEmails = [email(), email(), email()];
      for (const [i, target] of [sibling, foreign, null].entries()) {
        expect(await create(target, role, deniedEmails[i])).toMatchObject({
          success: false, error: 'UNKNOWN_ERROR', detail: expect.stringContaining('role is not assignable in target branch'),
        });
      }
      const localEmail = email(), globalEmail = email();
      const createdLocal = await create(home, role, localEmail);
      const createdGlobal = await create(foreign, 'cashier', globalEmail);
      expect(createdLocal).toMatchObject({ success: true });
      expect(createdGlobal).toMatchObject({ success: true });
      const localId = createdLocal.user_id as string;
      const globalId = createdGlobal.user_id as string;
      await q('reset role');
      expect((await q('select count(*)::int n from auth.users where email=any($1::text[])', [deniedEmails])).rows[0].n).toBe(0);
      expect((await q('select id,role,branch_id from public.users where id=any($1::uuid[])', [[localId, globalId]])).rows)
        .toEqual(expect.arrayContaining([{ id: localId, role, branch_id: home }, { id: globalId, role: 'cashier', branch_id: foreign }]));
      expect((await q('select count(*)::int n from auth.identities where user_id=any($1::uuid[])', [[localId, globalId]])).rows[0].n).toBe(2);
      await signIn(admin);
      expect((await q('select public.set_user_branch_access($1,$2::uuid[]) result', [localId, [home, sibling]])).rows[0].result).toMatchObject({ success: true });
      const denied = async (sql: string, args: unknown[]) => {
        await q('savepoint invalid_role');
        await expect(q(sql, args)).rejects.toThrow(/role is not assignable in target branch/);
        await q('rollback to savepoint invalid_role');
      };
      await denied('update public.users set branch_id=$2 where id=$1', [localId, sibling]);
      await denied('update public.users set branch_id=$2 where id=$1', [localId, foreign]);
      await denied('update public.users set role=$2 where id=$1', [globalId, role]);
      expect((await q('update public.users set full_name=$2 where id=$1 returning role,branch_id', [localId, 'CI Renamed'])).rows).toEqual([{ role, branch_id: home }]);
      // A platform admin may deliberately change both role and primary branch
      // when the final combination is valid. The previous explicit grant remains.
      expect((await q('update public.users set role=$2,branch_id=$3 where id=$1 returning role,branch_id', [globalId, role, home])).rows).toEqual([{ role, branch_id: home }]);
      await q('reset role');
      expect((await q('select branch_id from public.user_branch_access where user_id=$1 order by 1', [localId])).rows.map(row => row.branch_id)).toEqual([home, sibling].sort());
      expect((await q('select branch_id from public.user_branch_access where user_id=$1 order by 1', [globalId])).rows.map(row => row.branch_id)).toContain(foreign);
      await signIn(localId);
      expect((await q("select public.can_permission('products.view') allowed")).rows[0].allowed).toBe(true);
      expect((await q("select public.can_permission('settings.manage') allowed")).rows[0].allowed).toBe(false);
      expect((await q('select public.user_may_access_branch($1) home_allowed,public.user_may_access_branch($2) sibling_allowed,public.user_may_access_branch($3) foreign_allowed', [home, sibling, foreign])).rows[0]).toEqual({ home_allowed: true, sibling_allowed: true, foreign_allowed: false });
    } finally {
      await q('rollback');
    }
  });
});
