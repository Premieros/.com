import { isExactSevenReplayInstalled } from './helpers/exactSevenReplay';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const disposable=url==='postgresql://postgres:postgres@localhost:5432/postgres' && process.env.CI==='true' && process.env.GITHUB_ACTIONS==='true';
(disposable?describe:describe.skip)('ERP-006 RLS initplan candidate (rollback only)',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect()});
 afterAll(async()=>{await db.end()});
 it('preserves tenant read visibility for distinct identities, metadata and write policies',async()=>{
  const [orgA,orgB,branchA,branchB,userA,userB,admin]=Array.from({length:7},()=>randomUUID());
  const suffix=randomUUID().slice(0,8);
  const selected=['auth_select_roles','organization_members_select','organizations_select'];
  await db.query('BEGIN');
  try {
   await db.query("select set_config('app.register_branch','on',true)");
   await db.query("insert into public.organizations(id,name,slug) values($1,'CI RLS A',$2),($3,'CI RLS B',$4)",[orgA,'ci-rls-a-'+suffix,orgB,'ci-rls-b-'+suffix]);
   await db.query("insert into public.branches(id,name,organization_id) values($1,'CI A',$2),($3,'CI B',$4)",[branchA,orgA,branchB,orgB]);
   for(const [id,branch,role,tag] of [[userA,branchA,'owner','a'],[userB,branchB,'owner','b'],[admin,null,'super_admin','admin']] as const){
    const email='ci-rls-'+tag+'-'+suffix+'@example.invalid';
    await db.query('insert into auth.users(id,email) values($1,$2)',[id,email]);
    await db.query('insert into public.users(id,email,username,full_name,branch_id,role,is_active) values($1,$2,$3,$4,$5,$6,true)',[id,email,'ci-rls-'+tag+'-'+suffix,'CI RLS '+tag,branch,role]);
   }
   await db.query("insert into public.organization_members(organization_id,user_id,membership_role,is_active) values($1,$2,'owner',true),($3,$4,'owner',true) on conflict(organization_id,user_id) do update set is_active=true",[orgA,userA,orgB,userB]);
   await db.query("select set_config('app.register_branch','off',true)");
   const metaSql=`select c.relname,c.relacl::text acl,c.relrowsecurity,c.relforcerowsecurity,
    p.polname,p.polcmd,p.polpermissive,p.polroles::text roles,
    pg_get_expr(p.polqual,p.polrelid) qual,pg_get_expr(p.polwithcheck,p.polrelid) with_check
    from pg_class c join pg_policy p on p.polrelid=c.oid
    where c.oid in ('public.roles'::regclass,'public.organizations'::regclass,'public.organization_members'::regclass)
    order by c.relname,p.polname`;
   const beforeMeta=(await db.query(metaSql)).rows;
   const snapshot=async(id:string)=>{
    await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify(id?{sub:id,role:'authenticated'}:{role:'authenticated'})]);
    await db.query('SET LOCAL ROLE authenticated');
    try {
     const orgs=(await db.query("select id from public.organizations where id=any($1::uuid[]) order by id",[[orgA,orgB]])).rows.map(r=>r.id);
     const members=(await db.query("select organization_id,user_id from public.organization_members where organization_id=any($1::uuid[]) order by organization_id,user_id",[[orgA,orgB]])).rows;
     const roles=(await db.query("select role from public.roles order by role")).rows;
     return {orgs,members,roles};
    }finally{await db.query('RESET ROLE')}
   };
   const ids=[userA,userB,admin,''];
   const before=[];
   for(const id of ids)before.push(await snapshot(id));
   expect(before[0].orgs).toEqual([orgA]);
   expect(before[1].orgs).toEqual([orgB]);
   expect(before[0].members).toEqual([{organization_id:orgA,user_id:userA}]);
   expect(before[1].members).toEqual([{organization_id:orgB,user_id:userB}]);
   expect(before[2].orgs).toEqual([orgA,orgB].sort());
   expect(before[2].members).toHaveLength(2);
   expect(before[0].roles.length).toBeGreaterThan(0);
   expect(before[3]).toEqual({orgs:[],members:[],roles:[]});

   // Baseline compares the original and altered predicates; combined CI
   // must already have the optimized policies before this test begins.
   const staged=process.env.ERP_TEST_SCHEMA==='erp-security-candidates' || await isExactSevenReplayInstalled(db);
   const selectedBefore=beforeMeta.filter(r=>selected.includes(r.polname));
   expect(selectedBefore).toHaveLength(3);
   if(staged){
    for(const row of selectedBefore)expect(row.qual).toMatch(/SELECT auth\.uid\(\)/i);
   }else{
    for(const row of selectedBefore)expect(row.qual).not.toMatch(/SELECT auth\.uid\(\)/i);
    await db.query(readFileSync(new URL('../../scripts/db/candidates/erp006_rls_identity_initplan_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8'));
   }
   const afterMeta=(await db.query(metaSql)).rows;
   expect(afterMeta.map(r=>selected.includes(r.polname)?{...r,qual:null}:r))
     .toEqual(beforeMeta.map(r=>selected.includes(r.polname)?{...r,qual:null}:r));
   for(const row of afterMeta.filter(r=>selected.includes(r.polname)))expect(row.qual).toMatch(/SELECT auth\.uid\(\)/i);
   for(let i=0;i<ids.length;i++)expect(await snapshot(ids[i])).toEqual(before[i]);

   await db.query("select set_config('app.user_id',$1,true)",[userA]);
   await db.query('SET LOCAL ROLE authenticated');
   try {
    const plan=(await db.query('explain (format json) select role from public.roles')).rows[0]['QUERY PLAN'];
    expect(JSON.stringify(plan)).toContain('InitPlan');
   }finally{await db.query('RESET ROLE')}
  }finally{await db.query('ROLLBACK')}
 });
});
