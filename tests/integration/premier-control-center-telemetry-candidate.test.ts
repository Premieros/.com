import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect,it } from 'vitest';

const connectionString=process.env.SUPABASE_DB_URL;
const local=!!connectionString&&['localhost','127.0.0.1','[::1]'].includes(new URL(connectionString).hostname);
(local?it:it.skip)('isolated control-center heartbeat and user issues enforce real branch scope, bounded writes and redaction',async()=>{
 const db=new Client({connectionString});await db.connect();
 const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
 const [orgA,orgB,home,other,cashier,foreign,admin]=Array.from({length:7},()=>randomUUID());
 try {
  expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  await q('begin');
  await q(readFileSync('scripts/db/candidates/premier_control_center_telemetry_NOT_FOR_PRODUCTION.sql','utf8'));
  await q("select set_config('app.register_branch','on',true)");
  await q("insert into public.organizations(id,name,slug) values($1,'Control A',$1::uuid::text),($2,'Control B',$2::uuid::text)",[orgA,orgB]);
  await q("insert into public.branches(id,organization_id,name,is_active) values($1,$3,'Control Home',true),($2,$4,'Control Other',true)",[home,other,orgA,orgB]);
  for(const [id,role,branch] of [[cashier,'cashier',home],[foreign,'cashier',other],[admin,'super_admin',home]]){
   const email=id+'@ci.invalid';
   await q('insert into auth.users(id,email) values($1,$2)',[id,email]);
   await q('insert into public.users(id,email,username,full_name,role,branch_id,is_active) values($1,$2,$1::uuid::text,$3,$3,$4,true)',[id,email,role,branch]);
  }
  await q("select set_config('app.register_branch','off',true)");
  const signIn=async(id:string)=>{
   await q('reset role');await q("select set_config('app.user_id',$1,true),set_config('request.jwt.claim.sub',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
   await q('set local role authenticated');
  };
  const presence=async(branch:string,page:string)=>(await q('select public.record_control_center_presence($1,$2) v',[branch,page])).rows[0].v;
  const issue=async(branch:string,page:string,code:string,action='toast_error')=>(await q('select public.record_control_center_issue($1,$2,$3,$4) v',[branch,page,action,code])).rows[0].v;
  const snapshot=async()=>(await q('select public.get_control_center_snapshot() v')).rows[0].v;
  await signIn(cashier);
  expect(await presence(home,'/pos')).toMatchObject({success:true});
  expect(await presence(home,'/pos')).toMatchObject({success:true});
  expect(await presence(home,'/dashboard')).toMatchObject({success:true});
  expect(await presence(other,'/pos')).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
  expect(await presence(home,'/pos/'+randomUUID())).toMatchObject({success:false,error:'PAGE_NOT_ALLOWED'});
  expect(await issue(other,'/pos','TIMEOUT_ERROR')).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
  expect(await issue(home,'/pos','PERMISSION_DENIED')).toMatchObject({success:true});
  expect(await issue(home,'/pos','SQLSTATE_57014','pos_settlement_submit')).toMatchObject({success:true});
  expect(await issue(home,'/pos','secret-token-raw-content')).toMatchObject({success:true});
  expect(await issue(home,'/pos','TIMEOUT_ERROR','private free text')).toMatchObject({success:false,error:'ACTION_NOT_ALLOWED'});
  for(let i=0;i<17;i++) expect(await issue(home,'/pos','TIMEOUT_ERROR')).toMatchObject({success:true});
  expect(await issue(home,'/pos','TIMEOUT_ERROR')).toMatchObject({success:false,error:'RATE_LIMITED'});
  expect(await snapshot()).toMatchObject({success:false,error:'PERMISSION_DENIED'});
  await q('savepoint no_direct_rows');
  await expect(q('select * from private.control_center_presence')).rejects.toThrow(/permission denied/);
  await q('rollback to savepoint no_direct_rows');
  await signIn(foreign);
  expect(await presence(other,'/pos')).toMatchObject({success:true});
  expect(await presence(home,'/pos')).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
  await signIn(admin);
  const ss=await snapshot();
  expect(ss).toMatchObject({success:true,active_users:2,presence_window_seconds:90});
  expect(ss.pages).toEqual(expect.arrayContaining([{page:'/pos',active_users:2},{page:'/dashboard',active_users:1}]));
  expect(ss.issues).toEqual(expect.arrayContaining([expect.objectContaining({code:'SQLSTATE_57014',kind:'technical',occurrences:1,affected_users:1}),expect.objectContaining({code:'PERMISSION_DENIED',kind:'expected',occurrences:1}),expect.objectContaining({code:'UNCLASSIFIED',kind:'unknown',occurrences:1})]));
  expect(JSON.stringify(ss)).not.toContain('secret-token-raw-content');expect(JSON.stringify(ss)).not.toContain(cashier);
  await q('reset role');
  expect((await q('select count(*)::int n from private.control_center_presence where user_id=$1',[cashier])).rows[0].n).toBe(2);
  // Expire one actor without waiting and verify true active-user count drops.
  await q("update private.control_center_presence set last_seen=now()-interval '2 minutes' where user_id=$1",[cashier]);
  await signIn(admin);expect(await snapshot()).toMatchObject({success:true,active_users:1});
 } finally {await q('reset role');await q('rollback');await db.end();}
},30000);
