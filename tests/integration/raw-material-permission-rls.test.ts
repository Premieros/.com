import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const connectionString=process.env.SUPABASE_DB_URL;
const local=!!connectionString&&['localhost','127.0.0.1','[::1]'].includes(new URL(connectionString).hostname);
(local?describe:describe.skip)('raw material permission and branch scope',()=>{
 const db=new Client({connectionString});
 beforeAll(async()=>{await db.connect();});
 afterAll(async()=>{await db.end();});
 it('denies primary branch writes without permission; allows authorized primary and explicit secondary only',async()=>{
  const [orgA,orgB,home,secondary,foreign,cashier,manager,unit,existing]=Array.from({length:9},()=>randomUUID());
  const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
  expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  await q('begin');
  try {
   await q("select set_config('app.register_branch','on',true)");
   await q("insert into public.organizations(id,name,slug) values($1,'Raw materials A',$1::uuid::text),($2,'Raw materials B',$2::uuid::text)",[orgA,orgB]);
   await q("insert into public.branches(id,organization_id,name,is_active) values($1,$4,'Raw A1',true),($2,$4,'Raw A2',true),($3,$5,'Raw B1',true)",[home,secondary,foreign,orgA,orgB]);
   for(const [id,role] of [[cashier,'cashier'],[manager,'branch_manager']]){
    const email=`ci-raw-${id}@example.invalid`;
    await q('insert into auth.users(id,email) values($1,$2)',[id,email]);
    await q('insert into public.users(id,email,username,full_name,role,branch_id,is_active) values($1,$2,$1::uuid::text,$3,$3,$4,true)',[id,email,role,home]);
   }
   await q("select set_config('app.register_branch','off',true)");
   await q("update public.roles set permissions=permissions-'raw_materials.manage' where role='cashier'");
   await q("update public.roles set permissions=permissions||'[\"raw_materials.manage\"]'::jsonb where role='branch_manager'");
   await q("insert into public.user_branch_access(user_id,branch_id) values($1,$2)",[manager,secondary]);
   await q("insert into public.measurement_units(id,code,name) values($1,$1::uuid::text,'CI unit')",[unit]);
   await q("insert into public.raw_materials(id,code,name,unit_id,branch_id) values($1,$1::uuid::text,'Original', $2,$3)",[existing,unit,home]);
   const signIn=async(id:string)=>{
    await q('reset role');
    await q("select set_config('app.user_id',$1,true),set_config('request.jwt.claim.sub',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
    await q('set local role authenticated');
   };
   const denied=async(sql:string,args:unknown[],expected=/row-level security|permission denied/)=>{
    await q('savepoint deny');
    await expect(q(sql,args)).rejects.toThrow(expected);
    await q('rollback to savepoint deny');
   };
   const insert='insert into public.raw_materials(code,name,unit_id,branch_id) values($1,$1,$2,$3) returning branch_id';
   await signIn(cashier);
   expect((await q('select name from public.raw_materials where id=$1',[existing])).rows).toEqual([{name:'Original'}]);
   await denied(insert,[randomUUID(),unit,home]);
   await denied("update public.raw_materials set name='Unauthorized' where id=$1",[existing]);
   const blocked=(await q("select public.create_raw_material($1,'Unauthorized RPC',$2,$3) result",[randomUUID(),unit,home])).rows[0].result;
   expect(blocked).toMatchObject({success:false,error:'PERMISSION_DENIED'});
   await signIn(manager);
   expect((await q(insert,[randomUUID(),unit,home])).rows).toEqual([{branch_id:home}]);
   expect((await q("update public.raw_materials set name='Allowed' where id=$1 returning name",[existing])).rows).toEqual([{name:'Allowed'}]);
   const added=(await q(insert,[randomUUID(),unit,secondary])).rows;
   expect(added).toEqual([{branch_id:secondary}]);
   const rpc=(await q("select public.create_raw_material($1,'Authorized RPC',$2,$3) result",[randomUUID(),unit,secondary])).rows[0].result;
   expect(rpc).toMatchObject({success:true,branch_id:secondary});
   await denied(insert,[randomUUID(),unit,foreign],/row-level security|permission denied|WORK_AUTHORIZATION_REQUIRED/);
   expect((await q("select public.create_raw_material($1,'Foreign RPC',$2,$3) result",[randomUUID(),unit,foreign])).rows[0].result).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
   await q('reset role');
   await q("delete from public.user_branch_access where user_id=$1 and branch_id=$2",[manager,secondary]);
   await signIn(manager);
   await denied(insert,[randomUUID(),unit,secondary],/row-level security|permission denied|WORK_AUTHORIZATION_REQUIRED/);
   expect((await q("update public.raw_materials set name='Revoked' where id=$1 returning id",[rpc.raw_material_id])).rows).toEqual([]);
   await q('reset role');
   expect((await q('select name from public.raw_materials where id=$1',[existing])).rows).toEqual([{name:'Allowed'}]);
  }finally{await q('rollback')}
 });
});
