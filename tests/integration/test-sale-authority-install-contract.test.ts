import { Client } from 'pg';
import { expect, it } from 'vitest';
const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
(local?it:it.skip)('single case release installs empty authority, exact report/shift guards and no direct client access',async()=>{
 const c=new Client({connectionString:url});await c.connect();
 try{
  const one=async(sql:string,p:unknown[]=[])=> (await c.query(sql,p)).rows[0];
  expect((await one('SELECT auth.is_ci_stub() ok')).ok).toBe(true);
  const tables=['private.test_sale_enrollment_allowlist','private.test_sale_enrollment_case','private.test_sale_confirmation_authority','private.test_sale_neutralization_event','private.test_sale_release_retirement'];
  for(const table of tables){
   // No real data or configuration is seeded by migrations.
   expect((await one('SELECT count(*)::int n FROM '+table)).n).toBe(0);
   expect((await one("SELECT relrowsecurity AS rls FROM pg_class WHERE oid=$1::regclass",[table])).rls).toBe(true);
   for(const role of ['anon','authenticated','service_role']){
    expect(await one("SELECT has_table_privilege($1,$2,'SELECT') s,has_table_privilege($1,$2,'INSERT') i,has_table_privilege($1,$2,'UPDATE') u,has_table_privilege($1,$2,'DELETE') d",[role,table])).toEqual({s:false,i:false,u:false,d:false});
   }
  }
  expect((await one('SELECT private.test_sale_consumers_ready() ok')).ok).toBe(true);
  expect((await one('SELECT private.test_sale_lifecycle_ready() ok')).ok).toBe(true);
  expect((await one('SELECT private.test_sale_tenant_lifecycle_ready() ok')).ok).toBe(true);
  expect((await one('SELECT count(*)::int n FROM private.test_sale_consumer_readiness')).n).toBe(10);
  expect((await one('SELECT count(*)::int n FROM private.test_sale_lifecycle_readiness')).n).toBe(4);
  expect((await one('SELECT count(*)::int n FROM private.test_sale_tenant_lifecycle_readiness')).n).toBe(14);
  for(const sig of ['public.preview_test_sale_residual(uuid,uuid)','public.has_authorized_test_sale_case(uuid)',
    'public.review_authorized_test_sale_case(uuid)','public.enroll_authorized_test_sale_case(uuid,uuid,text,text,boolean,boolean)',
    'public.review_enrolled_test_sale_confirmation(uuid)','public.confirm_authorized_test_sale_case(uuid,uuid,text,text,text,boolean,boolean,boolean)']){
   expect(await one("SELECT has_function_privilege('anon',$1,'EXECUTE') anon,has_function_privilege('service_role',$1,'EXECUTE') service,has_function_privilege('authenticated',$1,'EXECUTE') auth",[sig])).toEqual({anon:false,service:false,auth:true});
  }
  for(const sig of ['private.build_test_sale_enrollment_evidence(uuid,uuid,uuid)','private.test_sale_consumers_ready()',
    'private.test_sale_lifecycle_ready()','private.test_sale_tenant_lifecycle_ready()','private.purge_test_sale_case_for_org(uuid,uuid[])','private.bound_test_pending_day(uuid)','private.guard_bound_test_shift_open()',
    'private.resolve_verified_test_sale_closed_window(uuid,date)','private.report_bound_test_sale_settlement_lines(uuid,uuid,uuid,date)']){
   expect(await one("SELECT has_function_privilege('anon',$1,'EXECUTE') anon,has_function_privilege('service_role',$1,'EXECUTE') service,has_function_privilege('authenticated',$1,'EXECUTE') auth",[sig])).toEqual({anon:false,service:false,auth:false});
  }
  expect((await one("SELECT count(*)::int n FROM pg_trigger WHERE tgrelid='public.shifts'::regclass AND tgname='guard_bound_test_shift_open' AND tgenabled='O'")).n).toBe(1);
 }finally{await c.end();}
},30000);
