import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const connectionString=process.env.SUPABASE_DB_URL;
const local=!!connectionString&&['localhost','127.0.0.1','[::1]'].includes(new URL(connectionString).hostname);
(local?describe:describe.skip)('derived organization and branch settings permission scope',()=>{
 const db=new Client({connectionString});
 beforeAll(async()=>{await db.connect();});
 afterAll(async()=>{await db.end();});
 it('associates existing/new users by assignment, revokes access immediately, and scopes settings by permissions',async()=>{
  const [orgA,orgB,home,sibling,foreign,owner,cashier,admin]=Array.from({length:8},()=>randomUUID());
  const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
  expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  await q('begin');
  try {
   await q("select set_config('app.register_branch','on',true)");
   await q("insert into public.organizations(id,name,slug) values($1,'CI Scope A',$1::uuid::text),($2,'CI Scope B',$2::uuid::text)",[orgA,orgB]);
   await q("insert into public.branches(id,organization_id,name,is_active) values($1,$4,'Scope A1',true),($2,$4,'Scope A2',true),($3,$5,'Scope B1',true)",[home,sibling,foreign,orgA,orgB]);
   for(const [id,role] of [[owner,'owner'],[cashier,'cashier'],[admin,'super_admin']]){
    const email=`ci-scope-${id}@example.invalid`;
    await q('insert into auth.users(id,email) values($1,$2)',[id,email]);
    await q('insert into public.users(id,email,username,full_name,role,branch_id,is_active) values($1,$2,$1::uuid::text,$3,$3,$4,true)',[id,email,role,home]);
   }
   await q("select set_config('app.register_branch','off',true)");
   await q("update public.roles set permissions=permissions||'[\"settings.manage\",\"users.branches.manage\"]'::jsonb where role='owner'");
   await q("update public.roles set permissions=permissions-'settings.manage' where role='cashier'");
   await q("insert into public.branch_settings(branch_id,tax_rate) values($1,14),($2,15),($3,16) on conflict(branch_id) do update set tax_rate=excluded.tax_rate",[home,sibling,foreign]);
   // An obsolete membership cannot grant rights to an unrelated organization.
   await q("insert into public.organization_members(organization_id,user_id,membership_role,is_active) values($1,$2,'owner',true)",[orgB,owner]);
   const signIn=async(id:string)=>{
    await q('reset role');
    await q("select set_config('app.user_id',$1,true),set_config('request.jwt.claim.sub',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
    await q('set local role authenticated');
   };
   const branches=async(org:string)=>(await q('select public.user_branch_ids_for_organization($1) id order by 1',[org])).rows.map(row=>row.id);
   const organizations=async()=>(await q('select public.user_organization_ids() id order by 1')).rows.map(row=>row.id);
   const denied=async(sql:string,args:unknown[])=>{
    await q('savepoint deny');
    await expect(q(sql,args)).rejects.toThrow(/row-level security|permission denied|BRANCH_SETTINGS_SCOPE_IMMUTABLE|INTEGRATION_BRANCH_ORGANIZATION_MISMATCH/);
    await q('rollback to savepoint deny');
   };
   const branchSettings=async()=>(await q('select branch_id from public.branch_settings order by branch_id')).rows.map(row=>row.branch_id);
   await signIn(owner);
   expect(await organizations()).toEqual([orgA]);
   expect(await branches(orgA)).toEqual([home]);
   expect(await branches(orgB)).toEqual([]);
   expect(await branchSettings()).toEqual([home]);
   expect((await q('select id from public.organizations where id=$1',[orgB])).rows).toEqual([]);
   expect((await q('update public.branch_settings set tax_rate=10 where branch_id=$1 returning branch_id',[home])).rows).toEqual([{branch_id:home}]);
   expect((await q('update public.branch_settings set tax_rate=9 where branch_id=$1 returning branch_id',[sibling])).rows).toEqual([]);
   await denied('insert into public.organization_members(organization_id,user_id,membership_role) values($1,$2,\'owner\')',[orgA,cashier]);
   await q('insert into public.integration_app_installations(organization_id,branch_id,app_id,installed_by) values($1,$2,\'talabat\',$3)',[orgA,home,owner]);
   await denied('insert into public.integration_app_installations(organization_id,branch_id,app_id,installed_by) values($1,$2,\'talabat\',$3)',[orgA,sibling,owner]);
   await q('reset role');
   await q('insert into public.user_branch_access(user_id,branch_id) values($1,$2)',[owner,sibling]);
   await signIn(owner);
   expect(await branches(orgA)).toEqual([home,sibling].sort());
   expect((await q('update public.branch_settings set tax_rate=8 where branch_id=$1 returning branch_id',[sibling])).rows).toEqual([{branch_id:sibling}]);
   await q('reset role');
   await q('delete from public.user_branch_access where user_id=$1 and branch_id=$2',[owner,sibling]);
   await signIn(owner);
   expect(await branches(orgA)).toEqual([home]);
   expect((await q('update public.branch_settings set tax_rate=7 where branch_id=$1 returning branch_id',[sibling])).rows).toEqual([]);
   // New ordinary users need no membership insertion and have read access
   // to their branch configuration but not settings-management writes.
   await signIn(cashier);
   expect(await organizations()).toEqual([orgA]);
   expect(await branchSettings()).toEqual([home]);
   expect((await q('update public.branch_settings set tax_rate=2 where branch_id=$1 returning branch_id',[home])).rows).toEqual([]);
   await denied('insert into public.integration_app_installations(organization_id,branch_id,app_id,installed_by) values($1,$2,\'jahez\',$3)',[orgA,home,cashier]);
   // A cashier cannot reassign their own account. Reassign through a
   // distinct authenticated platform admin, preserving the existing guard.
   await q('savepoint self_reassignment');
   await expect(q('update public.users set branch_id=$2 where id=$1',[cashier,foreign])).rejects.toThrow(/PERMISSION_DENIED/);
   await q('rollback to savepoint self_reassignment');
   await signIn(admin);
   await q('update public.users set branch_id=$2 where id=$1',[cashier,foreign]);
   await signIn(cashier);
   // Existing user creation seeds the initial branch as an explicit access
   // row. Changing primary alone must preserve any explicit grant; removing
   // it requires a separate admin revocation, not an implicit deletion.
   expect(await organizations()).toEqual([orgA,orgB].sort());
   expect(await branchSettings()).toEqual([home,foreign].sort());
   await signIn(admin);
   await q('delete from public.user_branch_access where user_id=$1 and branch_id=$2',[cashier,home]);
   await signIn(cashier);
   expect(await organizations()).toEqual([orgB]);
   expect(await branchSettings()).toEqual([foreign]);
   expect(await branches(orgA)).toEqual([]);
   await signIn(admin);
   expect(await branches(orgA)).toEqual([home,sibling].sort());
   const directory=(await q('select user_id,org_id from public.get_super_admin_all_users(null) where user_id=any($1::uuid[])',[[owner,cashier]])).rows;
   expect(directory).toHaveLength(2);
   expect(directory).toEqual(expect.arrayContaining([{user_id:owner,org_id:orgA},{user_id:cashier,org_id:orgB}]));
   const stats=(await q('select organization_id,user_count::int from public.get_super_admin_tenant_stats() where organization_id=any($1::uuid[])',[[orgA,orgB]])).rows;
   expect(stats).toEqual(expect.arrayContaining([{organization_id:orgA,user_count:1},{organization_id:orgB,user_count:1}]));
   await q('reset role');
   expect((await q('select count(*)::int n from public.organization_members where user_id=any($1::uuid[])',[[owner,cashier]])).rows[0].n).toBe(1);
  }finally{await q('rollback');}
 });

 it('creates an account through the native RPC, inherits only its selected role, and observes live changes in grants',async()=>{
  const [orgA,orgB,home,sibling,foreign,owner,admin]=Array.from({length:7},()=>randomUUID());
  const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
  expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  await q('begin');
  try {
   await q("select set_config('app.register_branch','on',true)");
   await q("insert into public.organizations(id,name,slug) values($1,'CI RPC A',$1::uuid::text),($2,'CI RPC B',$2::uuid::text)",[orgA,orgB]);
   await q("insert into public.branches(id,organization_id,name,is_active) values($1,$4,'RPC A1',true),($2,$4,'RPC A2',true),($3,$5,'RPC B1',true)",[home,sibling,foreign,orgA,orgB]);
   for(const [id,role] of [[owner,'owner'],[admin,'super_admin']]){
    const email=`ci-rpc-${id}@example.invalid`;
    await q('insert into auth.users(id,email) values($1,$2)',[id,email]);
    await q('insert into public.users(id,email,username,full_name,role,branch_id,is_active) values($1,$2,$1::uuid::text,$3,$3,$4,true)',[id,email,role,home]);
   }
   await q("select set_config('app.register_branch','off',true)");
   await q("update public.roles set permissions='[\"users.create\",\"users.manage\",\"users.branches.manage\",\"products.view\"]'::jsonb where role='owner'");
   await q("update public.roles set permissions='[\"products.view\"]'::jsonb where role='cashier'");
   const homeRole = `ci_home_${randomUUID().replace(/-/g,'')}`;
   const siblingRole = `ci_sibling_${randomUUID().replace(/-/g,'')}`;
   await q("insert into public.roles(role,name_ar,name_en,scope,branch_id,permissions,is_active) values($1,'CI Home','CI Home','branch',$3,'[\"products.view\"]'::jsonb,true),($2,'CI Sibling','CI Sibling','branch',$4,'[\"products.view\"]'::jsonb,true)",[homeRole,siblingRole,home,sibling]);
   await q("insert into public.branch_settings(branch_id,tax_rate) values($1,14),($2,15),($3,16) on conflict(branch_id) do update set tax_rate=excluded.tax_rate",[home,sibling,foreign]);
   const signIn=async(id:string)=>{
    await q('reset role');
    await q("select set_config('app.user_id',$1,true),set_config('request.jwt.claim.sub',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
    await q('set local role authenticated');
   };
   const create=async(branch:string,role:string,email:string)=>(await q(
    'select public.create_user($1,$2,$3,$4,$5,true,$6) result',
    [email,'CI-only-Synthetic-Pass-123','CI Native User',role,branch,email.split('@')[0]]
   )).rows[0].result;
   const newEmail=()=>`ci-native-${randomUUID()}@example.invalid`;
   const branches=async(org:string)=>(await q('select public.user_branch_ids_for_organization($1) id order by 1',[org])).rows.map(row=>row.id);
   const organizations=async()=>(await q('select public.user_organization_ids() id order by 1')).rows.map(row=>row.id);
   const can=async(permission:string)=>(await q('select public.can_permission($1) allowed',[permission])).rows[0].allowed;
   const deniedEmails=[newEmail(),newEmail(),newEmail()];
   await signIn(owner);
   for(const [i,branch] of [sibling,foreign].entries()){
    expect(await create(branch,'cashier',deniedEmails[i])).toMatchObject({success:false,error:'BRANCH_ACCESS_DENIED'});
   }
   expect(await create(home,'super_admin',deniedEmails[2])).toMatchObject({success:false,error:'PERMISSION_DENIED'});
   const wrongRoleEmail=newEmail();
   expect(await create(home,siblingRole,wrongRoleEmail)).toMatchObject({success:false});
   deniedEmails.push(wrongRoleEmail);
   const validLocalEmail=newEmail();
   const validLocal=await create(home,homeRole,validLocalEmail);
   expect(validLocal).toMatchObject({success:true});
   await q('reset role');
   expect((await q('select role,branch_id from public.users where id=$1',[validLocal.user_id])).rows).toEqual([{role:homeRole,branch_id:home}]);
   expect((await q('select branch_id from public.user_branch_access where user_id=$1',[validLocal.user_id])).rows).toEqual([{branch_id:home}]);
   await signIn(owner);
   const email=newEmail();
   const created=await create(home,'cashier',email);
   expect(created).toMatchObject({success:true});
   expect(typeof created.user_id).toBe('string');
   const user=created.user_id as string;
   // Real create_user, not a manual insert of the account under test.
   await q('reset role');
   expect((await q('select id from auth.users where email=$1',[email])).rows).toEqual([{id:user}]);
   expect((await q('select user_id from auth.identities where user_id=$1',[user])).rows).toEqual([{user_id:user}]);
   expect((await q('select role,branch_id from public.users where id=$1',[user])).rows).toEqual([{role:'cashier',branch_id:home}]);
   expect((await q('select branch_id from public.user_branch_access where user_id=$1',[user])).rows).toEqual([{branch_id:home}]);
   expect((await q('select count(*)::int n from auth.users where email=any($1::text[])',[deniedEmails])).rows[0].n).toBe(0);
   await signIn(user);
   expect(await organizations()).toEqual([orgA]);
   expect(await branches(orgA)).toEqual([home]);
   expect(await branches(orgB)).toEqual([]);
   expect(await can('products.view')).toBe(true);
   expect(await can('products.edit')).toBe(false);
   expect(await can('settings.manage')).toBe(false);
   expect((await q('update public.branch_settings set tax_rate=2 where branch_id=$1 returning branch_id',[home])).rows).toEqual([]);
   // A role edit must be made by a distinct authorized actor. Merely resetting
   // the SQL role retains the cashier's auth.uid(), and the native guard denies it.
   expect(await can('roles.permissions.manage')).toBe(false);
   await q('reset role');
   await q('savepoint unauthorized_role_edit');
   await expect(q("update public.roles set permissions='[\"products.view\",\"settings.manage\"]'::jsonb where role='cashier'")).rejects.toThrow(/PERMISSION_DENIED:roles.permissions.manage/);
   await q('rollback to savepoint unauthorized_role_edit');
   await signIn(admin);
   await q("update public.roles set permissions='[\"products.view\",\"settings.manage\"]'::jsonb where role='cashier'");
   // Same user profile and role assignment, with role permissions now changed by admin.
   await signIn(user);
   expect(await can('settings.manage')).toBe(true);
   expect((await q('update public.branch_settings set tax_rate=10 where branch_id=$1 returning branch_id',[home])).rows).toEqual([{branch_id:home}]);
   expect((await q('update public.branch_settings set tax_rate=9 where branch_id=$1 returning branch_id',[sibling])).rows).toEqual([]);
   expect((await q('update public.branch_settings set tax_rate=9 where branch_id=$1 returning branch_id',[foreign])).rows).toEqual([]);
   await signIn(admin);
   await q("update public.roles set permissions='[\"products.view\"]'::jsonb where role='cashier'");
   await signIn(user);
   expect(await can('settings.manage')).toBe(false);
   expect((await q('update public.branch_settings set tax_rate=2 where branch_id=$1 returning branch_id',[home])).rows).toEqual([]);
   await signIn(admin);
   expect((await q('select public.set_user_branch_access($1,$2::uuid[]) result',[user,[home,sibling]])).rows[0].result).toMatchObject({success:true});
   await signIn(user);
   expect(await branches(orgA)).toEqual([home,sibling].sort());
   expect(await branches(orgB)).toEqual([]);
   await signIn(admin);
   expect((await q('select public.set_user_branch_access($1,$2::uuid[]) result',[user,[home]])).rows[0].result).toMatchObject({success:true});
   await signIn(user);
   expect(await branches(orgA)).toEqual([home]);
   expect(await branches(orgB)).toEqual([]);
  }finally{await q('rollback');}
 });
});
