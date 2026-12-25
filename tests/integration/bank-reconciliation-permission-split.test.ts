import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const local = !!url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);

(local ? it : it.skip)('enforces independent bank reconciliation view, create, edit and completion at the database boundary', async () => {
  const db = new Client({connectionString: url});
  await db.connect();
  const q = (sql: string, args: unknown[] = []) => db.query(sql, args);
  const org = randomUUID(), branch = randomUUID(), other = randomUUID(), chart = randomUUID(), bank = randomUUID();
  const tag = randomUUID().slice(0,8);
  const view = 'accounting.reconciliation.view';
  const actors: Record<string,string> = {};
  try {
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('BEGIN');
    await q("insert into public.organizations(id,name,slug) values($1,'CI reconciliation',$1::uuid::text)",[org]);
    await q("insert into public.branches(id,name,organization_id,is_active) values($1,'CI reconciliation',$3,true),($2,'CI foreign',$3,true)",[branch,other,org]);
    for (const [name,perms] of Object.entries({ denied:['accounts.view'], reader:[view], creator:[view,'accounting.reconciliation.create'], editor:[view,'accounting.reconciliation.edit'], approver:[view,'accounting.reconciliation.complete'] })) {
      const role = `ci_recon_${name}_${tag}`, id = randomUUID();
      await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values($1,$1,$1,$2::jsonb,'global',true)",[role,JSON.stringify(perms)]);
      await q("insert into auth.users(id,email) values($1,$2)",[id,id+'@ci.invalid']);
      await q("select set_config('app.register_branch','on',true)");
      await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI reconciliation user',$3,$4,true)",[id,id+'@ci.invalid',role,branch]);
      await q("select set_config('app.register_branch','off',true)");
      actors[name]=id;
    }
    await q("insert into public.chart_of_accounts(id,branch_id,code,name,account_type) values($1,$2,$3,'CI Bank','asset')",[chart,branch,'CI-BANK-'+tag]);
    await q("insert into public.treasury_accounts(id,branch_id,account_id,account_type,account_name,opening_balance,is_active) values($1,$2,$3,'bank','CI Bank',0,true)",[bank,branch,chart]);
    const as = async (name: string, sql: string, values: unknown[] = []) => {
      const actor = actors[name];
      await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[actor,JSON.stringify({sub:actor,role:'authenticated'})]);
      await q('SET LOCAL ROLE authenticated');
      try { return (await q(sql,values)).rows[0]; } finally { await q('RESET ROLE'); }
    };
    const create = (name:string,target=branch) => as(name,"select public.create_bank_reconciliation($1,$2,current_date,0) v",[target,bank]);
    expect((await create('reader')).v).toMatchObject({success:false,error:'NOT_ALLOWED'});
    expect((await create('creator',other)).v).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
    const created = (await create('creator')).v;
    expect(created).toMatchObject({success:true,reconciliation_id:expect.any(String)});
    const recon=created.reconciliation_id;
    expect(await as('denied','select count(*)::int n from public.bank_reconciliations where id=$1',[recon])).toEqual({n:0});
    expect((await as('denied','select public.get_bank_reconciliation($1) v',[recon])).v).toMatchObject({success:false,error:'NOT_ALLOWED'});
    expect(await as('reader','select count(*)::int n from public.bank_reconciliations where id=$1',[recon])).toEqual({n:1});
    expect((await as('reader','select public.get_bank_reconciliation($1) v',[recon])).v).toMatchObject({success:true,header:{id:recon}});
    expect((await as('creator',"select public.add_statement_line($1,current_date,'CI line',1,null) v",[recon])).v).toMatchObject({success:false,error:'NOT_ALLOWED'});
    expect((await as('editor','select public.complete_bank_reconciliation($1) v',[recon])).v).toMatchObject({success:false,error:'NOT_ALLOWED'});
    expect((await as('reader','select public.complete_bank_reconciliation($1) v',[recon])).v).toMatchObject({success:false,error:'NOT_ALLOWED'});
    expect((await as('approver','select public.complete_bank_reconciliation($1) v',[recon])).v).toMatchObject({success:true,reconciliation_id:recon});
    expect((await q("select status from public.bank_reconciliations where id=$1",[recon])).rows[0]).toEqual({status:'completed'});
    const acl=(await q("select has_table_privilege('authenticated','public.bank_reconciliations','INSERT') as header_write,has_table_privilege('authenticated','public.bank_statement_lines','UPDATE') as line_write")).rows[0];
    expect(acl).toEqual({header_write:false,line_write:false});
  } finally {
    await q('ROLLBACK');
    await db.end();
  }
},30_000);
