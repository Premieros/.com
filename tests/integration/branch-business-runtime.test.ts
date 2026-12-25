import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const connectionString = process.env.SUPABASE_DB_URL;
const local = !!connectionString && ['localhost','127.0.0.1','[::1]'].includes(new URL(connectionString).hostname);
(local ? describe : describe.skip)('branch business runtime scope', () => {
  const db = new Client({connectionString});
  beforeAll(async()=>{await db.connect();});
  afterAll(async()=>{await db.end();});
  it('lets assigned owner and cashier read profile without granting organization membership or arbitrary branch access', async()=>{
    const [org,otherOrg,branch,sibling,otherBranch,owner,cashier,admin]=Array.from({length:8},()=>randomUUID());
    const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('begin');
    try {
      await q("select set_config('app.register_branch','on',true)");
      await q(`insert into public.organizations(id,name,slug,business_type,business_profile,is_active) values
       ($1,'CI Restaurant',$1::uuid::text,'restaurant','{"preset_key":"restaurant","capabilities":["tables","kds"]}',true),
       ($2,'CI Retail',$2::uuid::text,'retail','{"preset_key":"retail"}',true)`,[org,otherOrg]);
      await q("insert into public.branches(id,organization_id,name,is_active) values($1,$4,'CI primary',true),($2,$4,'CI unassigned sibling',true),($3,$5,'CI other',true)",[branch,sibling,otherBranch,org,otherOrg]);
      for(const [id,role] of [[owner,'owner'],[cashier,'cashier'],[admin,'super_admin']]){
        const email=`ci-runtime-${id}@example.invalid`;
        await q('insert into auth.users(id,email) values($1,$2)',[id,email]);
        await q('insert into public.users(id,email,full_name,username,role,branch_id,is_active) values($1,$2,$3,$4,$5,$6,true)',[id,email,role,id,role,branch]);
      }
      await q("select set_config('app.register_branch','off',true)");
      expect((await q('select count(*)::int n from public.organization_members where user_id=any($1::uuid[])',[[owner,cashier]])).rows[0].n).toBe(0);
      const signIn=async(id:string)=>{
        await q('reset role');
        await q("select set_config('app.user_id',$1,true),set_config('request.jwt.claim.sub',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
        await q('set local role authenticated');
      };
      const read=async(b:string)=>(await q('select public.get_branch_business_runtime($1) result',[b])).rows[0].result;
      const denied=async(b:string)=>{
        await q('savepoint denied');
        await expect(read(b)).rejects.toThrow('BRANCH_ACCESS_DENIED');
        await q('rollback to savepoint denied');
      };
      const expected={name:'CI Restaurant',business_type:'restaurant',business_profile:{preset_key:'restaurant',capabilities:['tables','kds']}};
      await signIn(owner);
      expect(await read(branch)).toEqual(expected);
      // Owner's existing general access helper implicitly accepts sibling;
      // this new read deliberately requires explicit assigned branch.
      await denied(sibling);
      await denied(otherBranch);
      await signIn(cashier);
      expect(await read(branch)).toEqual(expected);
      await denied(sibling);
      await denied(otherBranch);
      await q('reset role');
      await q('insert into public.user_branch_access(user_id,branch_id) values($1,$2)',[owner,sibling]);
      await signIn(owner);
      expect(await read(sibling)).toEqual(expected);
      await signIn(admin);
      expect(await read(otherBranch)).toEqual({name:'CI Retail',business_type:'retail',business_profile:{preset_key:'retail'}});
      await q('reset role');
      expect((await q("select has_function_privilege('anon','public.get_branch_business_runtime(uuid)','EXECUTE') ok")).rows[0].ok).toBe(false);
      expect((await q('select count(*)::int n from public.organization_members where user_id=any($1::uuid[])',[[owner,cashier]])).rows[0].n).toBe(0);
    }finally{ await q('rollback'); }
  });
});
