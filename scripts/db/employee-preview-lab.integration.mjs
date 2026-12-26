import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
const url=process.env.SUPABASE_DB_URL;
if (!url || !['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname)) {
  throw Error('EMPLOYEE_PREVIEW_REQUIRES_LOCAL_DB');
}

test('employee preview lab: real PostgreSQL authorization, scope, effective permission and audit', async t=>{
  const db=new pg.Client({connectionString:url});
  await db.connect();
  const q=(sql,args=[])=>db.query(sql,args);
  const [org,otherOrg,b1,b2,foreign,admin,otherAdmin,worker,denied,inactive,foreignWorker,owner,
    adminSid,otherAdminSid,workerSid,adminSid2,p1,p2,pForeign]=Array.from({length:19},()=>randomUUID());
  const allowedRole='delegation_ci_'+randomUUID().slice(0,8);
  const deniedRole='delegation_ci_'+randomUUID().slice(0,8);
  const startReq=randomUUID();
  let previewId,secondPreviewId,thirdPreviewId;
  let role='authenticated';
  const identity=async(user,sid,extra={})=>{
    role='authenticated';
    await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",
      [user,JSON.stringify({sub:user,role:'authenticated',session_id:sid,...extra})]);
  };
  const call=async(action,branch=null,employee=null,id=null,request=null,offset=0)=>{
    await q('SET LOCAL ROLE '+role);
    try {
      return (await q('select public.premier_employee_preview($1,$2,$3,$4,$5,$6) v',[action,branch,employee,id,request,offset])).rows[0].v;
    } finally { await q('RESET ROLE'); }
  };
  const failure=(result,error)=>assert.deepEqual(result,{success:false,error});
  try {
    assert.equal((await q('select auth.is_ci_stub() ok')).rows[0].ok,true);
    await q('BEGIN');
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

    const [wh1,wh2,wh3]=Array.from({length:3},()=>randomUUID());
    await q("insert into public.warehouses(id,branch_id,name,is_active) values($1,$4,'Lab warehouse one',true),($2,$5,'Lab warehouse two',true),($3,$6,'Lab foreign warehouse',true)",[wh1,wh2,wh3,b1,b2,foreign]);
    await q("insert into public.inventory(product_id,warehouse_id,branch_id,quantity) values($1,$4,$7,-3),($2,$5,$8,7),($3,$6,$9,19)",[p1,p2,pForeign,wh1,wh2,wh3,b1,b2,foreign]);
    await t.test('candidate list only active employees in selected branch and same organization',async()=>{
      const list=await call('list',b1);
      assert.equal(list.success,true);
      assert.deepEqual(list.rows.map(r=>r.employee_id).sort(),[worker,denied].sort());
      assert.deepEqual(Object.keys(list.rows[0]).sort(),['employee_id','full_name','role_name']);
      assert.deepEqual((await call('list',b2)).rows.map(r=>r.employee_id),[worker]);
      failure(await call('list',randomUUID()),'BRANCH_NOT_ALLOWED');
    });
    await t.test('ordinary staff, inactive or malformed sessions, OAuth and foreign/privileged employees are refused',async()=>{
      await identity(worker,workerSid);failure(await call('begin',b1,worker,null,randomUUID()),'SUPER_ADMIN_ONLY');
      await identity(admin,randomUUID());failure(await call('list',b1),'AUTH_SESSION_INVALID');
      await identity(admin,adminSid,{client_id:randomUUID()});failure(await call('list',b1),'AUTH_SESSION_INVALID');
      await identity(admin,adminSid);
      for(const user of [admin,otherAdmin,owner,inactive,foreignWorker]) failure(await call('begin',b1,user,null,randomUUID()),'EMPLOYEE_NOT_ALLOWED');
    });
    await t.test('start is idempotent and bound to immutable branch/employee, no nested switch',async()=>{
      const started=await call('begin',b1,worker,null,startReq);
      assert.equal(started.success,true);assert.equal(started.actor_id,admin);assert.equal(started.employee_id,worker);
      assert.equal(started.branch_id,b1);assert.equal(started.mode,'read_only_permission_preview');
      assert.ok(!('access_token' in started) && !('refresh_token' in started));
      previewId=started.preview_id;
      const replay=await call('begin',b1,worker,null,startReq);
      assert.equal(replay.preview_id,previewId);assert.equal(replay.replayed,true);
      failure(await call('begin',b2,worker,null,startReq),'REQUEST_MISMATCH');
      failure(await call('begin',b1,denied,null,randomUUID()),'RETURN_FROM_ACTIVE_PREVIEW_FIRST');
    });
    await t.test('actual effective permission read, no cross-branch access even for multi-branch employee',async()=>{
      const ctx=await call('context',b1,null,previewId);
      assert.equal(ctx.actor_id,admin);assert.equal(ctx.employee_id,worker);assert.deepEqual(ctx.permissions,['products.view']);assert.equal(ctx.catalog_allowed,true);
      const catalog=await call('catalog',b1,null,previewId);
      assert.equal(catalog.success,true);assert.deepEqual(catalog.rows.map(r=>r.id),[p1]);
      assert.ok(!('cost_price' in catalog.rows[0]));
      assert.equal((await q('select auth.uid() id')).rows[0].id,admin);
      failure(await call('catalog',b2,null,previewId),'PREVIEW_SCOPE_MISMATCH');
      failure(await call('catalog',foreign,null,previewId),'PREVIEW_SCOPE_MISMATCH');
      failure(await call('create_product',b1,null,previewId),'INVALID_REQUEST');
      await identity(otherAdmin,otherAdminSid);failure(await call('context',b1,null,previewId),'PREVIEW_NOT_FOUND');
      await identity(admin,adminSid2);failure(await call('context',b1,null,previewId),'PREVIEW_NOT_FOUND');
      await identity(admin,adminSid);
      // Current role permissions revalidated on each read, not cached grants.
      await q("update public.roles set permissions='[]' where role=$1",[allowedRole]);
      failure(await call('catalog',b1,null,previewId),'EMPLOYEE_PERMISSION_REQUIRED');
      assert.equal((await call('context',b1,null,previewId)).catalog_allowed,false);
      await q("update public.roles set permissions='[\"products.view\"]' where role=$1",[allowedRole]);
      await q("insert into public.organization_feature_overrides(organization_id,feature_id,enabled) select $1,id,false from public.features where key='catalog'",[org]);
      failure(await call('catalog',b1,null,previewId),'MODULE_UNAVAILABLE');
      await q("delete from public.organization_feature_overrides where organization_id=$1 and feature_id=(select id from public.features where key='catalog')",[org]);
      assert.equal((await call('catalog',b1,null,previewId)).success,true);
    });
    await t.test('stock uses canonical signed current-position RLS, exact branch and live module permission',async()=>{
      failure(await call('stock',b1,null,previewId),'EMPLOYEE_PERMISSION_REQUIRED');
      await q("update public.roles set permissions='[\"products.view\",\"inventory.view\"]' where role=$1",[allowedRole]);
      assert.equal((await call('context',b1,null,previewId)).stock_allowed,true);
      const stock=await call('stock',b1,null,previewId);
      assert.equal(stock.success,true);
      assert.deepEqual(stock.rows.map(r=>[r.item_id,r.branch_id,r.warehouse_id,Number(r.quantity)]),[[p1,b1,wh1,-3]]);
      failure(await call('stock',b2,null,previewId),'PREVIEW_SCOPE_MISMATCH');
      await q("insert into public.organization_feature_overrides(organization_id,feature_id,enabled) select $1,id,false from public.features where key='inventory'",[org]);
      failure(await call('stock',b1,null,previewId),'MODULE_UNAVAILABLE');
      await q("delete from public.organization_feature_overrides where organization_id=$1 and feature_id=(select id from public.features where key='inventory')",[org]);
      assert.equal((await call('stock',b1,null,previewId)).success,true);
      await q("update public.roles set permissions='[\"products.view\"]' where role=$1",[allowedRole]);
      failure(await call('stock',b1,null,previewId),'EMPLOYEE_PERMISSION_REQUIRED');
      assert.equal((await q('select auth.uid() id')).rows[0].id,admin);
    });
    await t.test('return revokes immediate access and produces one audit event only',async()=>{
      const end=await call('end',b1,null,previewId);assert.equal(end.success,true);assert.equal(end.replayed,false);
      assert.equal((await call('end',b1,null,previewId)).replayed,true);
      failure(await call('context',b1,null,previewId),'PREVIEW_CLOSED');
      failure(await call('begin',b1,worker,null,startReq),'PREVIEW_CLOSED');
      const counts=(await q('select event_kind,count(*)::int n from private.employee_preview_events where preview_id=$1 group by event_kind order by event_kind',[previewId])).rows;
      assert.deepEqual(counts,[{event_kind:'began',n:1},{event_kind:'catalog_read',n:2},{event_kind:'returned',n:1},{event_kind:'stock_read',n:2}]);
      const wrong=(await q('select count(*)::int n from private.employee_preview_events where preview_id=$1 and (actor_id<>$2 or employee_id<>$3 or branch_id<>$4)',[previewId,admin,worker,b1])).rows[0].n;
      assert.equal(wrong,0);
      assert.equal((await q('select auth.uid() id')).rows[0].id,admin);
    });
    await t.test('return safely resolves a lost start response using the same request',async()=>{
      const request=randomUUID();
      const start=await call('begin',b1,worker,null,request);
      assert.equal(start.success,true);
      assert.equal((await call('end',b1,worker,null,request)).success,true);
      assert.equal((await call('end',b1,worker,null,request)).replayed,true);
      failure(await call('context',b1,null,start.preview_id),'PREVIEW_CLOSED');
      assert.equal((await call('end',b1,worker,null,randomUUID())).not_started,true);
      const events=(await q("select event_kind,count(*)::int n from private.employee_preview_events where preview_id=$1 group by event_kind order by event_kind",[start.preview_id])).rows;
      assert.deepEqual(events,[{event_kind:'began',n:1},{event_kind:'returned',n:1}]);
    });
    await t.test('deactivation and TTL expire, no active session reuse',async()=>{
      secondPreviewId=(await call('begin',b1,worker,null,randomUUID())).preview_id;
      await q('update public.users set is_active=false where id=$1',[worker]);
      failure(await call('catalog',b1,null,secondPreviewId),'EMPLOYEE_NOT_ALLOWED');
      await q('update public.users set is_active=true where id=$1',[worker]);
      failure(await call('context',b1,null,secondPreviewId),'PREVIEW_CLOSED');
      const grantPreview=(await call('begin',b2,worker,null,randomUUID())).preview_id;
      await q('delete from public.user_branch_access where user_id=$1 and branch_id=$2',[worker,b2]);
      failure(await call('context',b2,null,grantPreview),'EMPLOYEE_NOT_ALLOWED');
      await q('insert into public.user_branch_access(user_id,branch_id) values($1,$2)',[worker,b2]);
      failure(await call('context',b2,null,grantPreview),'PREVIEW_CLOSED');
      thirdPreviewId=(await call('begin',b2,worker,null,randomUUID())).preview_id;
      await q("update private.employee_preview_sessions set started_at=clock_timestamp()-interval '20 minutes', expires_at=clock_timestamp()-interval '10 minutes' where id=$1",[thirdPreviewId]);
      failure(await call('catalog',b2,null,thirdPreviewId),'PREVIEW_EXPIRED');
      failure(await call('context',b2,null,thirdPreviewId),'PREVIEW_CLOSED');
    });
    await t.test('private tables not available to browser roles; no employee token or business mutation',async()=>{
      const grant=(await q("select has_table_privilege('authenticated','private.employee_preview_sessions','select') s, has_table_privilege('authenticated','private.employee_preview_events','insert') e, has_function_privilege('anon','public.premier_employee_preview(text,uuid,uuid,uuid,uuid,integer)','execute') a, has_function_privilege('authenticated','private.employee_preview_read_catalog(uuid,uuid,integer)','execute') r, pg_has_role('authenticated','premier_employee_preview_reader','MEMBER') member")).rows[0];
      assert.deepEqual(grant,{s:false,e:false,a:false,r:false,member:false});
      const reader=(await q("select rolbypassrls bypass,rolcanlogin login from pg_roles where rolname='premier_employee_preview_reader'")).rows[0];
      assert.deepEqual(reader,{bypass:false,login:false});
      const before=await q('select count(*)::int n from public.products where branch_id=any($1::uuid[])',[[b1,b2,foreign]]);
      assert.equal(before.rows[0].n,3);
      const sessionCount=await q('select count(*)::int n from auth.sessions where user_id in ($1,$2,$3)',[admin,otherAdmin,worker]);
      assert.equal(sessionCount.rows[0].n,4);
      const last=(await call('begin',b1,denied,null,randomUUID())).preview_id;
      failure(await call('catalog',b1,null,last),'EMPLOYEE_PERMISSION_REQUIRED');
      await q('delete from auth.sessions where id=$1',[adminSid]);
      failure(await call('context',b1,null,last),'AUTH_SESSION_INVALID');
    });
  } finally {
    await q('ROLLBACK').catch(()=>{});
    await db.end();
  }
});
