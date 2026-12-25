import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

test('lab UI delegates catalog through real isolated PostgreSQL, restores administrator',async({page})=>{
  test.skip(process.env.CI_EMPLOYEE_PREVIEW_BROWSER!=='true','Dedicated isolated employee-preview lab only');
  const dbUrl=process.env.SUPABASE_DB_URL;
  if(!dbUrl || !['127.0.0.1','localhost','[::1]'].includes(new URL(dbUrl).hostname)) throw Error('LOCAL_DATABASE_REQUIRED');
  const db=new pg.Client({connectionString:dbUrl}); await db.connect();
  const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
  const [org,otherOrg,b1,b2,foreign,admin,otherAdmin,worker,denied,inactive,foreignWorker,owner,adminSid,otherAdminSid,workerSid,adminSid2,p1,p2,pForeign]=Array.from({length:19},()=>randomUUID());
  const allowedRole='delegation_browser_'+randomUUID().slice(0,8), deniedRole='delegation_browser_'+randomUUID().slice(0,8);
  const identity=async(user:string,sid:string)=>q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[user,JSON.stringify({sub:user,role:'authenticated',aud:'authenticated',exp:Math.floor(Date.now()/1000)+3600,session_id:sid})]);
  try {
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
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
      await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,$3,$4,$5,$6)",[user,user+'@ci.invalid','Lab '+String(user).slice(0,8),roleName,branch,active]);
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
    await q("update public.products set image_url='https://ci.invalid/image.png',image_position_x=15,image_position_y=-10,image_zoom=1.25 where id=$1",[p1]);
    const project=process.env.VITE_SUPABASE_URL||'https://hvqlkapynjfjikqithvd.supabase.co';
    const email=admin+'@ci.invalid';
    const user={id:admin,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
    const encode=(x:object)=>Buffer.from(JSON.stringify(x)).toString('base64url');
    const exp=Math.floor(Date.now()/1000)+3600;
    const session={access_token:[encode({alg:'none',typ:'JWT'}),encode({...user,sub:admin,exp,session_id:adminSid}),'lab-only-signature'].join('.'),refresh_token:'lab-only-refresh',expires_at:exp,expires_in:3600,token_type:'bearer',user};
    const calls:string[]=[], unexpected:string[]=[];
    let exclusive=false;
    const imageCalls:string[]=[];
    await page.addInitScript(({branch})=>{
      localStorage.setItem('pos_lang','en');localStorage.setItem('pos_lang_preference_locked','1');
      localStorage.setItem('pos_theme','light');localStorage.setItem('pos_theme_preference_locked','1');
      localStorage.setItem('premier_active_branch',branch);
    },{branch:b1});
    await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(['127.0.0.1','localhost'].includes(url.hostname))return route.continue();
      if(url.origin!==project)return route.fulfill({status:200,body:''});
      const json=(value:unknown)=>route.fulfill({json:value});
      const rows=(value:object[])=>route.fulfill({json:value,headers:{'content-range':value.length?'0-'+(value.length-1)+'/'+value.length:'*/0'}});
      const name=url.pathname.split('/').pop();
      if(name==='token')return json(session);
      if(url.pathname.endsWith('/auth/v1/user'))return json(user);
      if(name==='get_login_email')return json({success:true,email});
      if(name==='record_login_success')return json({success:true});
      if(name==='premier_employee_preview_adjust_image'){
        const body=route.request().postDataJSON();
        imageCalls.push(body.p_request_id);
        await identity(admin,adminSid);await q('SET LOCAL ROLE authenticated');
        let value;
        try {value=(await q('select public.premier_employee_preview_adjust_image($1,$2,$3,$4,$5::smallint,$6::smallint,$7,$8::smallint,$9::smallint,$10) v',[body.p_preview_id,body.p_branch_id,body.p_request_id,body.p_product_id,body.p_before_x,body.p_before_y,body.p_before_zoom,body.p_after_x,body.p_after_y,body.p_after_zoom])).rows[0].v;}
        finally{await q('RESET ROLE');}
        if(imageCalls.length===1){expect(value.success).toBe(true);return route.abort();}
        return json(value);
      }
      if(name==='premier_employee_preview'){
        const body=route.request().postDataJSON();
        calls.push(body.p_action);
        exclusive=true;
        await identity(admin,adminSid);await q('SET LOCAL ROLE authenticated');
        let value;
        try {value=(await q('select public.premier_employee_preview($1,$2,$3,$4,$5,$6) v',[body.p_action,body.p_branch_id,body.p_employee_id,body.p_preview_id,body.p_request_id,body.p_offset])).rows[0].v;}
        finally{await q('RESET ROLE');}
        if(body.p_action==='end'&&value.success)exclusive=false;
        return json(value);
      }
      if(exclusive && !(name==='users'&&url.searchParams.get('id')==='eq.'+admin)){
        unexpected.push(url.pathname);return route.fulfill({status:403,json:{message:'No admin transport in preview'}});
      }
      if(name==='users')return rows([{id:admin,email,full_name:'Lab administrator',role:'super_admin',is_active:true,branch_id:b1,username:'lab-admin'}]);
      if(name==='branches')return rows([{id:b1,name:'Branch one',name_en:'Branch one',is_active:true,organization_id:org}]);
      if(name==='organizations')return json({id:org,name:'Delegation lab',business_type:'retail'});
      return rows([]);
    });
    await page.goto('/#/login');
    await page.locator('#login-username').fill('lab-admin');await page.locator('#login-pin').fill('1234');
    await page.locator('form').getByRole('button',{name:/Sign in|دخول/i}).click();
    await expect(page).toHaveURL(/#\/dashboard$/);
    await page.getByTestId('user-menu-button').click();
    await page.getByTestId('open-employee-preview').click();
    await expect(page.getByTestId('employee-pick-'+worker)).toBeVisible();
    await expect(page.getByTestId('employee-pick-'+foreignWorker)).toHaveCount(0);
    await expect(page.getByTestId('employee-pick-'+inactive)).toHaveCount(0);
    await page.getByTestId('employee-pick-'+worker).click();
    await expect(page.getByTestId('employee-preview-identity')).toContainText('Lab '+worker.slice(0,8));
    await expect(page.getByTestId('employee-preview-catalog')).toContainText('Lab product one');
    await expect(page.getByTestId('employee-preview-catalog')).not.toContainText('Lab product two');
    await expect(page.getByTestId('employee-preview-catalog')).not.toContainText('Lab foreign product');
    await expect(page.getByTestId('user-menu-button')).toHaveCount(0);
    await expect(page.getByTestId('employee-image-reset-'+p1)).toHaveCount(0);
    await expect(page.getByTestId('employee-stock-denied')).toBeVisible();
    await q("update public.roles set permissions='[\"products.view\",\"products.edit\",\"inventory.view\"]' where role=$1",[allowedRole]);
    await page.getByTestId('employee-preview-refresh').click();
    await expect(page.getByTestId('employee-image-reset-'+p1)).toBeEnabled();
    await expect(page.getByTestId('employee-stock-balances')).toContainText('Lab warehouse one');
    await expect(page.getByTestId('employee-stock-balances')).toContainText('-3');
    await expect(page.getByTestId('employee-stock-balances')).not.toContainText('Lab warehouse two');
    await page.getByTestId('employee-image-reset-'+p1).click();
    await expect(page.getByTestId('employee-image-retry')).toBeVisible();
    await expect(page.getByTestId('employee-preview-error')).toBeVisible();
    await page.getByTestId('employee-image-retry').click();
    await expect(page.getByTestId('employee-image-saved')).toBeVisible();
    await expect(page.getByTestId('employee-image-reset-'+p1)).toBeDisabled();
    expect(imageCalls).toHaveLength(2);expect(imageCalls[0]).toBe(imageCalls[1]);
    const imageAudit=(await q('select actor_id,employee_id,branch_id,product_id from private.employee_preview_image_actions where actor_id=$1',[admin])).rows;
    expect(imageAudit).toEqual([{actor_id:admin,employee_id:worker,branch_id:b1,product_id:p1}]);
    const saved=(await q('select image_position_x,image_position_y,image_zoom from public.products where id=$1',[p1])).rows[0];
    expect([saved.image_position_x,saved.image_position_y,Number(saved.image_zoom)]).toEqual([0,0,1]);
    await page.evaluate(()=>{location.hash='#/products';});
    await expect(page.getByTestId('employee-preview-screen')).toBeVisible();
    await q("update public.roles set permissions='[]' where role=$1",[allowedRole]);
    await page.getByTestId('employee-preview-refresh').click();
    await expect(page.getByTestId('employee-preview-catalog-denied')).toBeVisible();
    await expect(page.getByTestId('employee-stock-denied')).toBeVisible();
    await expect(page.getByTestId('employee-stock-balances')).toHaveCount(0);
    await expect(page.getByTestId('employee-preview-catalog')).toHaveCount(0);
    await q("update public.roles set permissions='[\"products.view\"]' where role=$1",[allowedRole]);
    await page.getByTestId('employee-preview-refresh').click();
    await expect(page.getByTestId('employee-preview-catalog')).toContainText('Lab product one');
    await q("update private.employee_preview_sessions set started_at=now()-interval '20 minutes',expires_at=now()-interval '1 minute' where actor_id=$1",[admin]);
    await page.getByTestId('employee-preview-refresh').click();
    await expect(page.getByTestId('employee-preview-error')).toBeVisible();
    await expect(page.getByTestId('employee-preview-catalog')).toHaveCount(0);
    await page.getByTestId('employee-preview-return').click();
    await expect(page.getByTestId('user-menu-button')).toBeVisible();
    await expect(page.getByTestId('employee-preview-screen')).toHaveCount(0);
    expect(unexpected).toEqual([]);
    expect(calls.filter(x=>x==='begin')).toHaveLength(1);
    expect(calls).toContain('catalog');expect(calls).toContain('end');
    const audit=(await q("select actor_id,employee_id,branch_id,event_kind from private.employee_preview_events where actor_id=$1",[admin])).rows;
    expect(audit.every(r=>r.actor_id===admin&&r.employee_id===worker&&r.branch_id===b1)).toBe(true);
    expect(audit.filter(r=>r.event_kind==='began')).toHaveLength(1);
    expect(audit.filter(r=>r.event_kind==='catalog_read').length).toBeGreaterThan(0);
    expect(audit.filter(r=>r.event_kind==='expired')).toHaveLength(1);
  }finally{await q('ROLLBACK');await db.end();}
});
