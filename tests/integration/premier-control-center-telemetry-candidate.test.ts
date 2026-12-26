import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import catalog from '../../src/lib/controlCenterMessageCatalog.json';
import { expect,it } from 'vitest';

const connectionString=process.env.SUPABASE_DB_URL;
const local=!!connectionString&&['localhost','127.0.0.1','[::1]'].includes(new URL(connectionString).hostname);
(local?it:it.skip)('isolated control-center heartbeat and user issues enforce real branch scope, bounded writes and redaction',async()=>{
 const db=new Client({connectionString});await db.connect();
 const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
 const [orgA,orgB,home,other,peer,cashier,foreign,admin,backupAdmin]=Array.from({length:9},()=>randomUUID());
 try {
  expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  await q('begin');
  // Native baseline must contain the exact approved migration, not a second installation.
  expect(readFileSync('supabase/migrations/20261226205503_premier_control_center_safe_telemetry.sql','utf8')).toBe(readFileSync('scripts/db/candidates/premier_control_center_telemetry_NOT_FOR_PRODUCTION.sql','utf8'));
  expect((await q("select to_regclass('private.control_center_presence') is not null as presence,to_regclass('private.control_center_issue_buckets') is not null as issues")).rows[0]).toEqual({presence:true,issues:true});
  expect((await q("select to_regprocedure('private.prune_control_center_telemetry()') is not null as prune")).rows[0].prune).toBe(true);
  if((await q("select to_regprocedure('cron.schedule(text,text,text)') is not null as cron")).rows[0].cron){
   expect((await q("select count(*)::int n from cron.job where jobname='premier-control-center-telemetry-retention' and active and schedule='17 * * * *' and command='SELECT private.prune_control_center_telemetry();'")).rows[0].n).toBe(1);
  }
  await q("select set_config('app.register_branch','on',true)");
  await q("insert into public.organizations(id,name,slug) values($1,'Control A',$1::uuid::text),($2,'Control B',$2::uuid::text)",[orgA,orgB]);
  await q("insert into public.branches(id,organization_id,name,is_active) values($1,$3,'Control Home',true),($2,$4,'Control Other',true),($5,$3,'Control Peer',true)",[home,other,orgA,orgB,peer]);
  for(const [id,role,branch] of [[cashier,'cashier',home],[foreign,'cashier',other],[admin,'super_admin',home],[backupAdmin,'super_admin',home]]){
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
  // SQL allowlist matches the exact frontend catalog for every variant.
  for(const [key,entry] of Object.entries(catalog)) for(const lang of ['ar','en']) for(const code of entry.codes){
   expect((await q('select private.control_center_message_key($1,$2) v',[code,key+':'+lang])).rows[0].v).toBe(key+':'+lang);
  }
  expect((await q("select private.control_center_message_key('TIMEOUT_ERROR','PERMISSION_DENIED:ar') v")).rows[0].v).toBe('UNAVAILABLE');
  await signIn(cashier);
  expect(await presence(home,'/pos')).toMatchObject({success:true});
  expect(await presence(home,'/pos')).toMatchObject({success:true});
  expect(await presence(home,'/dashboard')).toMatchObject({success:true});
  expect(await presence(other,'/pos')).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
  expect(await presence(home,'/pos/'+randomUUID())).toMatchObject({success:false,error:'PAGE_NOT_ALLOWED'});
  expect(await issue(other,'/pos','TIMEOUT_ERROR')).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
  const issueWithMessage=async(code:string,messageKey:string,action='toast_error')=>(await q('select public.record_control_center_issue($1,$2,$3,$4,$5) v',[home,'/pos',action,code,messageKey])).rows[0].v;
  expect(await issueWithMessage('PERMISSION_DENIED','PERMISSION_DENIED:ar')).toMatchObject({success:true});
  expect(await issue(home,'/pos','SQLSTATE_57014','pos_settlement_submit')).toMatchObject({success:true});
  expect(await issue(home,'/pos','secret-token-raw-content')).toMatchObject({success:true});
  expect(await issue(home,'/pos','TIMEOUT_ERROR','private free text')).toMatchObject({success:false,error:'ACTION_NOT_ALLOWED'});
  expect(await issueWithMessage('TIMEOUT_ERROR','private raw secret message')).toMatchObject({success:true});
  expect(await issueWithMessage('TIMEOUT_ERROR','PERMISSION_DENIED:ar')).toMatchObject({success:true});
  expect(await issueWithMessage('TIMEOUT_ERROR','TIMEOUT_TEXT:en')).toMatchObject({success:true});
  for(let i=0;i<14;i++) expect(await issue(home,'/pos','TIMEOUT_ERROR')).toMatchObject({success:true});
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
  expect(ss.issues).toEqual(expect.arrayContaining([expect.objectContaining({code:'SQLSTATE_57014',kind:'technical',occurrences:1,affected_users:1}),expect.objectContaining({code:'PERMISSION_DENIED',kind:'expected',message_key:'PERMISSION_DENIED:ar',occurrences:1}),expect.objectContaining({code:'UNCLASSIFIED',kind:'unknown',occurrences:1})]));
  expect(JSON.stringify(ss)).not.toContain('secret-token-raw-content');expect(JSON.stringify(ss)).not.toContain(cashier);
  expect(JSON.stringify(ss)).not.toContain('private raw secret message');
  expect(ss.issues).toEqual(expect.arrayContaining([expect.objectContaining({code:'TIMEOUT_ERROR',message_key:'UNAVAILABLE',occurrences:16}),expect.objectContaining({code:'TIMEOUT_ERROR',message_key:'TIMEOUT_TEXT:en',occurrences:1}),expect.objectContaining({code:'SQLSTATE_57014',message_key:'UNAVAILABLE'})]));
  await q('reset role');
  expect((await q('select count(*)::int n from private.control_center_presence where user_id=$1',[cashier])).rows[0].n).toBe(2);
  // A currently authorized sibling branch is accepted; revoke the explicit
  // grant without waiting and the existing page presence disappears.
  await q('insert into public.user_branch_access(user_id,branch_id) values($1,$2)',[cashier,peer]);
  await signIn(cashier);expect(await presence(peer,'/reports')).toMatchObject({success:true});
  await signIn(admin);expect((await snapshot()).pages).toEqual(expect.arrayContaining([{page:'/reports',active_users:1}]));
  await q('reset role');await q('delete from public.user_branch_access where user_id=$1 and branch_id=$2',[cashier,peer]);
  await signIn(cashier);expect(await presence(peer,'/reports')).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
  await signIn(admin);expect((await snapshot()).pages).not.toEqual(expect.arrayContaining([{page:'/reports',active_users:1}]));
  await q('reset role');
  // A disconnected branch and inactive user must not remain counted in the
  // active window, and an inactive platform administrator cannot view metrics.
  await q('update public.branches set is_active=false where id=$1',[other]);
  await signIn(admin);expect(await snapshot()).toMatchObject({success:true,active_users:1});
  await signIn(foreign);expect(await presence(other,'/pos')).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
  await signIn(admin);await q('reset role');
  await q('update public.branches set is_active=true where id=$1',[other]);
  await q('update public.users set is_active=false where id=$1',[cashier]);
  await signIn(admin);expect(await snapshot()).toMatchObject({success:true,active_users:1});
  await q('reset role');await q('update public.users set is_active=true where id=$1',[cashier]);
  await signIn(backupAdmin);await q('reset role');
  await q('update public.users set is_active=false where id=$1',[admin]);
  await signIn(admin);expect(await snapshot()).toMatchObject({success:false,error:'PERMISSION_DENIED'});
  await signIn(backupAdmin);await q('reset role');await q('update public.users set is_active=true where id=$1',[admin]);
  // Expire one actor without waiting and verify true active-user count drops.
  await q("update private.control_center_presence set last_seen=now()-interval '2 minutes' where user_id=$1",[cashier]);
  await signIn(admin);expect(await snapshot()).toMatchObject({success:true,active_users:1});
  // Retention is exact; only telemetry outside its defined window is pruned.
  await q('savepoint no_prune');
  await expect(q('select private.prune_control_center_telemetry()')).rejects.toThrow(/permission denied/);
  await q('rollback to savepoint no_prune');
  await q('reset role');
  await q("update private.control_center_presence set last_seen=now()-interval '49 hours' where user_id=$1",[cashier]);
  await q("update private.control_center_issue_buckets set bucket=now()-interval '8 days' where user_id=$1 and code='UNCLASSIFIED'",[cashier]);
  await q('select private.prune_control_center_telemetry()');
  expect((await q('select count(*)::int n from private.control_center_presence where user_id=$1',[cashier])).rows[0].n).toBe(0);
  expect((await q("select count(*)::int n from private.control_center_issue_buckets where user_id=$1 and code='UNCLASSIFIED'",[cashier])).rows[0].n).toBe(0);
  expect((await q("select count(*)::int n from private.control_center_issue_buckets where user_id=$1 and code='SQLSTATE_57014'",[cashier])).rows[0].n).toBe(1);
 } finally {await q('rollback');await q('reset role');await db.end();}
},30000);
