import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import pg from 'pg';
const dbUrl=process.env.SUPABASE_DB_URL, auth=process.env.EMPLOYEE_LAB_AUTH_URL, rest=process.env.EMPLOYEE_LAB_REST_URL;
for(const value of [dbUrl,auth,rest]) if(!value||!['127.0.0.1','localhost','[::1]'].includes(new URL(value).hostname))throw Error('LOOPBACK_STACK_REQUIRED');

test('actual signed GoTrue JWT over real PostgREST HTTP, scoped delegation and revoked sessions',async t=>{
 const conn=new pg.Client({connectionString:dbUrl});await conn.connect();
 const q=(sql,args=[])=>conn.query(sql,args);
 const request=async(url,body,token,extra={})=>{
  const r=await fetch(url,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...extra},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const raw=await r.text();let data;try{data=raw?JSON.parse(raw):null}catch{data=null;}if(r.status>=400)console.log('HTTP',new URL(url).pathname,r.status,data?.code,data?.message);return {status:r.status,data};
 };
 const login=async()=>{
  const email=randomUUID()+'@local.test',password=randomBytes(24).toString('hex');
  const signup=await request(auth+'/signup',{email,password});
  assert.ok(signup.status<300,'local signup failed: '+signup.status);
  const logged=await request(auth+'/token?grant_type=password',{email,password});
  assert.equal(logged.status,200);
  assert.ok(logged.data.access_token && logged.data.user.id);
  return {id:logged.data.user.id,email,token:logged.data.access_token};
 };
 const rpc=(token,name,body,extra)=>request(rest+'/rpc/'+name,body,token,extra);
 const [org,otherOrg,b1,b2,foreign,p1,p2,p3]=Array.from({length:8},()=>randomUUID());
 const employeeRole='http_lab_'+randomUUID().slice(0,8);
 let administrator,employee,foreignEmployee,previewId;
 const preview=(token,action,branch=b1,employeeId=null,id=null,requestId=null)=>rpc(token,'premier_employee_preview',{p_action:action,p_branch_id:branch,p_employee_id:employeeId,p_preview_id:id,p_request_id:requestId,p_offset:0});
 try{
  assert.equal((await q('select auth.is_ci_stub() ok')).rows[0].ok,true);
  administrator=await login();employee=await login();foreignEmployee=await login();
  await q("insert into public.organizations(id,name,slug,business_type) values($1,'HTTP lab',$1::uuid::text,'retail'),($2,'HTTP foreign',$2::uuid::text,'retail')",[org,otherOrg]);
  await q("insert into public.branches(id,name,organization_id,is_active) values($1,'HTTP one',$4,true),($2,'HTTP two',$4,true),($3,'HTTP foreign branch',$5,true)",[b1,b2,foreign,org,otherOrg]);
  await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
  await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values($1,'عامل','HTTP employee','[\"products.view\",\"products.edit\"]','branch',true)",[employeeRole]);
  await q("select set_config('app.register_branch','on',false)");
  for(const [user,role,branch] of [[administrator,'super_admin',b1],[employee,employeeRole,b1],[foreignEmployee,employeeRole,foreign]]){
    await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,$3,$4,$5,true)",[user.id,user.email,'HTTP '+user.id.slice(0,8),role,branch]);
  }
  await q("select set_config('app.register_branch','off',false)");
  await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:administrator.id,role:'authenticated'})]);
  await q("insert into public.user_branch_access(user_id,branch_id) values($1,$2),($3,$4) on conflict do nothing",[employee.id,b2,foreignEmployee.id,b1]);
  await q("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id,image_url,image_position_x) values($1,'HTTP product one',$1::uuid::text,1,2,2,true,'ready',$4,'https://ci.invalid/image',15),($2,'HTTP product two',$2::uuid::text,1,2,2,true,'ready',$5,'https://ci.invalid/image',15),($3,'HTTP product foreign',$3::uuid::text,1,2,2,true,'ready',$6,'https://ci.invalid/image',15)",[p1,p2,p3,b1,b2,foreign]);
    const [wh1,wh2,wh3]=Array.from({length:3},()=>randomUUID());
    await q("insert into public.warehouses(id,branch_id,name,is_active) values($1,$4,'Lab warehouse one',true),($2,$5,'Lab warehouse two',true),($3,$6,'Lab foreign warehouse',true)",[wh1,wh2,wh3,b1,b2,foreign]);
    await q("insert into public.inventory(product_id,warehouse_id,branch_id,quantity) values($1,$4,$7,-3),($2,$5,$8,7),($3,$6,$9,19)",[p1,p2,p3,wh1,wh2,wh3,b1,b2,foreign]);
  const claims=JSON.parse(Buffer.from(administrator.token.split('.')[1],'base64url').toString());
  assert.ok(claims.session_id);assert.equal(claims.sub,administrator.id);
  assert.equal((await q('select user_id from auth.sessions where id=$1',[claims.session_id])).rows[0].user_id,administrator.id);
  await t.test('real JWT signature and database session; unsigned identity claims refused',async()=>{
    const worker=await preview(employee.token,'list');assert.equal(worker.data.error,'SUPER_ADMIN_ONLY');
    const parts=employee.token.split('.');
    const fakeClaims=JSON.parse(Buffer.from(parts[1],'base64url').toString());
    fakeClaims.sub=administrator.id;fakeClaims.session_id=claims.session_id;
    const forged=[parts[0],Buffer.from(JSON.stringify(fakeClaims)).toString('base64url'),parts[2]].join('.');
    const forgedReply=await preview(forged,'list');assert.equal(forgedReply.status,401);
    const spoof=await rpc(employee.token,'premier_employee_preview',{p_action:'list',p_branch_id:b1},{'x-user-id':administrator.id,'x-role':'super_admin','x-employee-id':administrator.id});
    assert.equal(spoof.data.error,'SUPER_ADMIN_ONLY');
    const list=await preview(administrator.token,'list');assert.equal(list.data.success,true);assert.deepEqual(list.data.rows.map(r=>r.employee_id),[employee.id]);
  });
  await t.test('real signed admin starts pinned preview, employee RLS catalog, direct admin API never a delegated session',async()=>{
    const start=await preview(administrator.token,'begin',b1,employee.id,null,randomUUID());assert.equal(start.data.success,true);previewId=start.data.preview_id;
    const catalog=await preview(administrator.token,'catalog',b1,null,previewId);assert.equal(catalog.data.success,true);assert.deepEqual(catalog.data.rows.map(r=>r.id),[p1]);
    assert.equal((await preview(administrator.token,'catalog',b2,null,previewId)).data.error,'PREVIEW_SCOPE_MISMATCH');
    assert.equal((await preview(employee.token,'context',b1,null,previewId)).data.error,'SUPER_ADMIN_ONLY');
    // Same connection pool has size one: the actual admin session is restored.
    // Ordinary admin API is still actual admin, NOT a delegated operation.
    const regular=await request(rest+'/products?select=id&id=eq.'+p3,undefined,administrator.token,{'x-employee-id':employee.id,'x-preview-id':previewId});
    assert.equal(regular.status,200);assert.deepEqual(regular.data,[{id:p3}]);
    const regularEmployee=await request(rest+'/products?select=id&id=eq.'+p3,undefined,employee.token);
    assert.equal(regularEmployee.status,200);assert.deepEqual(regularEmployee.data,[]);
  });
  await t.test('actual HTTP stock balances follow canonical view and immutable branch',async()=>{
    const denied=await preview(administrator.token,'stock',b1,null,previewId);assert.equal(denied.data.error,'EMPLOYEE_PERMISSION_REQUIRED');
    await q("update public.roles set permissions='[\"products.view\",\"products.edit\",\"inventory.view\"]' where role=$1",[employeeRole]);
    const stock=await preview(administrator.token,'stock',b1,null,previewId);assert.equal(stock.data.success,true);
    assert.deepEqual(stock.data.rows.map(r=>[r.item_id,r.branch_id,r.warehouse_id,Number(r.quantity)]),[[p1,b1,wh1,-3]]);
    assert.equal((await preview(administrator.token,'stock',b2,null,previewId)).data.error,'PREVIEW_SCOPE_MISMATCH');
    assert.equal((await q("select count(*)::int n from private.employee_preview_events where preview_id=$1 and event_kind='stock_read' and actor_id=$2 and employee_id=$3 and branch_id=$4",[previewId,administrator.id,employee.id,b1])).rows[0].n,1);
  });
  await t.test('actual HTTP action, one audit under both identities, denied other branch, exact retry',async()=>{
    const requestId=randomUUID();
    const body={p_preview_id:previewId,p_branch_id:b1,p_request_id:requestId,p_product_id:p1,p_before_x:15,p_before_y:0,p_before_zoom:1,p_after_x:0,p_after_y:0,p_after_zoom:1};
    const action=await rpc(administrator.token,'premier_employee_preview_adjust_image',body);
    assert.equal(action.data.success,true);
    const retry=await rpc(administrator.token,'premier_employee_preview_adjust_image',body);assert.equal(retry.data.replayed,true);
    const cross=await rpc(administrator.token,'premier_employee_preview_adjust_image',{...body,p_request_id:randomUUID(),p_product_id:p2});
    assert.equal(cross.data.error,'PRODUCT_ACCESS_OR_VERSION_CHANGED');
    const rows=(await q('select actor_id,employee_id,product_id,branch_id from private.employee_preview_image_actions where request_id=$1',[requestId])).rows;
    assert.deepEqual(rows,[{actor_id:administrator.id,employee_id:employee.id,product_id:p1,branch_id:b1}]);
    assert.equal((await q('select image_position_x from public.products where id=$1',[p1])).rows[0].image_position_x,0);
    await q("update public.roles set permissions='[\"products.view\"]' where role=$1",[employeeRole]);
    assert.equal((await rpc(administrator.token,'premier_employee_preview_adjust_image',{...body,p_request_id:randomUUID()})).data.error,'EMPLOYEE_PERMISSION_REQUIRED');
  });
  await t.test('actual GoTrue sign-out revokes preview even if JWT signature remains valid',async()=>{
    const logout=await request(auth+'/logout?scope=local',{},administrator.token);assert.ok(logout.status<300,'logout failed '+logout.status);
    assert.equal((await q('select count(*)::int n from auth.sessions where id=$1',[claims.session_id])).rows[0].n,0);
    assert.equal((await preview(administrator.token,'context',b1,null,previewId)).data.error,'AUTH_SESSION_INVALID');
  });
 }finally{await conn.end();}
});
