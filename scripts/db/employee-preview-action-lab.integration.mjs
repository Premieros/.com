import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
const url=process.env.SUPABASE_DB_URL;
if(!url || !['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname))throw Error('DISPOSABLE_DB_REQUIRED');
test('employee product image action: actual canonical RLS and hosted-shaped claims, no credentials',async t=>{
  const db=new pg.Client({connectionString:url});await db.connect();
  const q=(sql,args=[])=>db.query(sql,args);
  const [org,otherOrg,b1,b2,foreign,admin,otherAdmin,worker,denied,inactive,foreignWorker,owner,adminSid,otherAdminSid,workerSid,adminSid2,p1,p2,pForeign]=Array.from({length:19},()=>randomUUID());
  const allowedRole='action_ci_'+randomUUID().slice(0,8),deniedRole='action_ci_'+randomUUID().slice(0,8);
  const claim=(user,sid)=>JSON.stringify({sub:user,role:'authenticated',aud:'authenticated',session_id:sid,exp:Math.floor(Date.now()/1000)+3600});
  // Match Supabase Auth's documented current/legacy GUC shape in this isolated
  // test transaction only. Real JWT authenticity is not established here.
  const identity=async(user,sid,override={})=>{
    const v=JSON.stringify({...JSON.parse(claim(user,sid)),...override});
    await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('request.jwt.claims',$2,true),set_config('request.jwt.claim',$2,true),set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.role','authenticated',true)",[user,v]);
  };
  const asAuth=async(sql,args)=>{
    await q('SET LOCAL ROLE authenticated');
    try{return (await q(sql,args)).rows[0].v;}finally{await q('RESET ROLE');}
  };
  const preview=(action,branch,employee,id,request)=>asAuth('select public.premier_employee_preview($1,$2,$3,$4,$5,0) v',[action,branch,employee,id,request]);
  let previewId;
  const action=(branch,product,request,afterX=15,beforeX=0)=>asAuth('select public.premier_employee_preview_adjust_image($1,$2,$3,$4,$5::smallint,$6::smallint,$7,$8::smallint,$9::smallint,$10) v',[previewId,branch,request,product,beforeX,0,1,afterX,-10,1.25]);
  try{
    assert.equal((await q('select auth.is_ci_stub() ok')).rows[0].ok,true);
    await q('BEGIN');
    await q(`CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.sub',true),''),NULLIF(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$`);
    await q(`CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claim',true),''),NULLIF(current_setting('request.jwt.claims',true),''))::jsonb $$`);
    await q("insert into public.organizations(id,name,slug,business_type) values($1,'Delegation lab',$1::uuid::text,'retail'),($2,'Other lab',$2::uuid::text,'retail')",[org,otherOrg]);
    await q("insert into public.branches(id,name,organization_id,is_active) values($1,'Branch one',$4,true),($2,'Branch two',$4,true),($3,'Foreign branch',$5,true)",[b1,b2,foreign,org,otherOrg]);
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values($1,'موظف','Lab employee','[\"products.view\"]','branch',true),($2,'موظف','Lab employee without catalog','[]','branch',true)",[allowedRole,deniedRole]);
    await q("select set_config('app.register_branch','on',true)");
    for(const [user,roleName,branch,active] of [
      [admin,'super_admin',b1,true],[otherAdmin,'super_admin',b1,true],[worker,allowedRole,b1,true],
      [denied,deniedRole,b1,true],[inactive,allowedRole,b1,false],[foreignWorker,allowedRole,foreign,true],[owner,'owner',b1,true]
    ]){
      await q('insert into auth.users(id,email) values($1,$2)',[user,user+'@ci.invalid']);
      await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,$3,$4,$5,$6)",[user,user+'@ci.invalid','Lab '+user.slice(0,8),roleName,branch,active]);
    }
    await q("select set_config('app.register_branch','off',true)");
    await q('insert into auth.sessions(id,user_id) values($1,$2),($3,$4),($5,$6),($7,$2)',[adminSid,admin,otherAdminSid,otherAdmin,workerSid,worker,adminSid2]);
    // Same-organization explicit role grant may be seen in either branch; a
    // malicious cross-tenant grant to the foreign user is still excluded.
    await q("insert into public.user_branch_access(user_id,branch_id) values($1,$2),($3,$4) on conflict do nothing",[worker,b2,foreignWorker,b1]);
    await identity(admin,adminSid);
    await q("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,'Lab product one',$1::uuid::text,1,2,2,true,'ready',$4),($2,'Lab product two',$2::uuid::text,1,2,2,true,'ready',$5),($3,'Lab foreign product',$3::uuid::text,1,2,2,true,'ready',$6)",[p1,p2,pForeign,b1,b2,foreign]);


    await q("update public.products set image_url='https://ci.invalid/image.png' where id=any($1::uuid[])",[[p1,p2,pForeign]]);
    await q("update public.roles set permissions='[\"products.view\",\"products.edit\"]' where role=$1",[allowedRole]);
    const begin=await preview('begin',b1,worker,null,randomUUID());assert.equal(begin.success,true);previewId=begin.preview_id;
    const op=randomUUID();
    const failure=(r,e)=>assert.deepEqual(r,{success:false,error:e});
    await t.test('scoped write succeeds with real product RLS, restores modern and legacy claims, audit dual identities',async()=>{
      const before=(await q("select auth.uid() actor,auth.jwt() jwt,current_setting('request.jwt.claims',true) modern,current_setting('request.jwt.claim',true) legacy,current_setting('request.jwt.claim.sub',true) sub")).rows[0];
      const result=await action(b1,p1,op);assert.equal(result.success,true);assert.equal(result.replayed,false);
      const row=(await q('select image_position_x,image_position_y,image_zoom,cost_price,sale_price from public.products where id=$1',[p1])).rows[0];
      assert.equal(row.image_position_x,15);assert.equal(row.image_position_y,-10);assert.equal(Number(row.image_zoom),1.25);
      assert.equal(Number(row.cost_price),1);assert.equal(Number(row.sale_price),2);
      const after=(await q("select auth.uid() actor,auth.jwt() jwt,current_setting('request.jwt.claims',true) modern,current_setting('request.jwt.claim',true) legacy,current_setting('request.jwt.claim.sub',true) sub")).rows[0];
      assert.deepEqual(after,before);assert.equal(after.actor,admin);
      const audit=(await q('select actor_id,employee_id,branch_id,product_id from private.employee_preview_image_actions where request_id=$1',[op])).rows;
      assert.deepEqual(audit,[{actor_id:admin,employee_id:worker,branch_id:b1,product_id:p1}]);
    });
    await t.test('idempotency, changed retry, stale state, cross-branch/tenant and missing permission',async()=>{
      assert.equal((await action(b1,p1,op)).replayed,true);
      failure(await action(b1,p1,op,20),'REQUEST_MISMATCH');
      failure(await action(b1,p1,randomUUID(),20),'PRODUCT_ACCESS_OR_VERSION_CHANGED');
      failure(await action(b1,p2,randomUUID()),'PRODUCT_ACCESS_OR_VERSION_CHANGED');
      failure(await action(b1,pForeign,randomUUID()),'PRODUCT_ACCESS_OR_VERSION_CHANGED');
      failure(await action(b2,p2,randomUUID()),'PREVIEW_SCOPE_MISMATCH');
      await q("update public.roles set permissions='[\"products.view\"]' where role=$1",[allowedRole]);
      failure(await action(b1,p1,randomUUID(),20,15),'EMPLOYEE_PERMISSION_REQUIRED');
      await q("update public.roles set permissions='[\"products.view\",\"products.edit\"]' where role=$1",[allowedRole]);
      assert.equal((await q('select count(*)::int n from private.employee_preview_image_actions where preview_id=$1',[previewId])).rows[0].n,1);
    });
    await t.test('expired/invalid JWT, other actor, removed session and inaccessible private executor',async()=>{
      await identity(admin,adminSid,{exp:0});failure(await action(b1,p1,randomUUID()),'AUTH_SESSION_INVALID');
      await identity(admin,adminSid,{exp:'invalid'});failure(await action(b1,p1,randomUUID()),'AUTH_SESSION_INVALID');
      await identity(otherAdmin,otherAdminSid);failure(await action(b1,p1,randomUUID()),'PREVIEW_NOT_FOUND');
      await identity(worker,workerSid);failure(await action(b1,p1,randomUUID()),'SUPER_ADMIN_ONLY');
      await identity(admin,adminSid);await q('delete from auth.sessions where id=$1',[adminSid]);
      failure(await action(b1,p1,randomUUID()),'AUTH_SESSION_INVALID');
      assert.equal((await q("select has_function_privilege('authenticated','private.employee_preview_adjust_image(uuid,uuid,uuid,smallint,smallint,numeric,smallint,smallint,numeric)','EXECUTE') ok")).rows[0].ok,false);
      assert.equal((await q("select has_table_privilege('authenticated','private.employee_preview_image_actions','INSERT') ok")).rows[0].ok,false);
    });
  }finally{await q('ROLLBACK');await db.end();}
});
