import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const local = !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
(local ? it : it.skip)('rejects branch reassignment even for a manager with both branch permissions', async () => {
  const db = new Client({connectionString: url});
  await db.connect();
  const q = (sql: string, args: unknown[] = []) => db.query(sql, args);
  const org = randomUUID(), branchA = randomUUID(), branchB = randomUUID(), actor = randomUUID();
  const supplier = randomUUID(), disposable = randomUUID();
  const role = 'ci_supplier_' + randomUUID().slice(0,8);
  try {
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('BEGIN');
    await q("insert into public.organizations(id,name,slug) values($1,'CI suppliers',$1::uuid::text)",[org]);
    await q("insert into public.branches(id,name,organization_id,is_active) values($1,'CI first',$3,true),($2,'CI second',$3,true)",[branchA,branchB,org]);
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values($1,$1,$1,$2::jsonb,'global',true)",[role,JSON.stringify(['suppliers.view','suppliers.manage'])]);
    await q("insert into auth.users(id,email) values($1,$2)",[actor,actor+'@ci.invalid']);
    await q("select set_config('app.register_branch','on',true)");
    await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI manager',$3,$4,true)",[actor,actor+'@ci.invalid',role,branchA]);
    await q("select set_config('app.register_branch','off',true)");
    await q("insert into public.user_branch_access(user_id,branch_id) values($1,$2) on conflict do nothing",[actor,branchB]);
    await q("insert into public.suppliers(id,name,branch_id,balance) values($1,'CI original',$2,123.45)",[supplier,branchA]);
    await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[actor,JSON.stringify({sub:actor,role:'authenticated'})]);
    await q('SET LOCAL ROLE authenticated');
    const access = (await q("select public.user_may_access_branch($1) a,public.user_may_access_branch($2) b,public.can_permission('suppliers.manage') manage",[branchA,branchB])).rows[0];
    expect(access).toEqual({a:true,b:true,manage:true});
    expect((await q("update public.suppliers set name='CI edited',branch_id=$2 where id=$1 returning id,branch_id",[supplier,branchA])).rows[0]).toEqual({id:supplier,branch_id:branchA});
    await q('SAVEPOINT before_move');
    try {
      await expect(q("update public.suppliers set branch_id=$2 where id=$1 returning id",[supplier,branchB])).rejects.toMatchObject({code:'23514',message:'SUPPLIER_BRANCH_IMMUTABLE'});
    } finally { await q('ROLLBACK TO SAVEPOINT before_move'); }
    expect((await q("select id,branch_id,name,balance::text from public.suppliers where id=$1",[supplier])).rows[0]).toEqual({id:supplier,branch_id:branchA,name:'CI edited',balance:'123.45'});
    // A separate new supplier remains allowed in the second authorized branch.
    expect((await q("insert into public.suppliers(id,name,branch_id) values($1,'CI separate supplier',$2) returning id,branch_id",[disposable,branchB])).rows[0]).toEqual({id:disposable,branch_id:branchB});
    expect((await q("delete from public.suppliers where id=$1 and branch_id=$2 returning id",[disposable,branchB])).rows[0]).toEqual({id:disposable});
    await q('RESET ROLE');
  } finally { await q('ROLLBACK'); await db.end(); }
}, 30_000);
