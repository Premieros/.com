import { expect, test } from '@playwright/test';

// Synthetic scoped user list; no production users or password changes.
const project=process.env.VITE_SUPABASE_URL||'https://premier-browser-fixture.invalid';
const uid='00000000-0000-4000-8000-000000009741',branch='00000000-0000-4000-8000-000000009742',org='00000000-0000-4000-8000-000000009743',email='users-review-fixture@example.test',date='2026-01-01T00:00:00Z';
for(const m of [{lang:'ar',theme:'light',width:320,height:640},{lang:'en',theme:'light',width:390,height:844},{lang:'en',theme:'light',width:1024,height:768},{lang:'ar',theme:'dark',width:390,height:844}] as const){
 test(`mobile WebKit scroll layout: populated users view-only ${m.lang} ${m.theme} ${m.width}`,async({page},info)=>{
  await page.setViewportSize({width:m.width,height:m.height});
  const long='a-very-long-synthetic-user-email-address-for-full-width-layout-regression@example.test';
  const rows=Array.from({length:30},(_,i)=>({id:`00000000-0000-4000-8000-${String(9750+i).padStart(12,'0')}`,branch_id:branch,email:i===0?long:`user-${i}@example.test`,username:`reviewed-user-${i}`,full_name:`Synthetic user ${i+1}`,role:'cashier',is_active:true,created_at:date}));
  const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};const exp=Math.floor(Date.now()/1000)+3600;const enc=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
  const session={access_token:[enc({alg:'none',typ:'JWT'}),enc({...user,sub:uid,exp}),'synthetic-signature'].join('.'),refresh_token:'synthetic-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
  const profile={id:uid,email,full_name:'Users reviewer',role:'review_users',branch_id:branch,organization_id:org,is_active:true,created_at:date,username:'users-review-fixture'};const reads:string[]=[];const writes:string[]=[];
  await page.addInitScript(({lang,theme})=>{localStorage.setItem('pos_lang',lang);localStorage.setItem('pos_lang_preference_locked','1');localStorage.setItem('pos_theme',theme);localStorage.setItem('pos_theme_preference_locked','1');},{lang:m.lang,theme:m.theme});
  await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
  await page.route('**/*',async route=>{
   const u=new URL(route.request().url());const method=route.request().method();const json=(v:unknown)=>route.fulfill({json:v});
   if(['127.0.0.1','localhost'].includes(u.hostname))return route.continue();
   if(u.origin!==project)return route.fulfill({status:200,contentType:route.request().resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
   if(u.pathname.endsWith('/token'))return json(session);
   if(u.pathname.endsWith('/auth/v1/user'))return json(user);
   if(u.pathname.endsWith('/get_login_email'))return json({success:true,email});
   if(u.pathname.endsWith('/record_login_success'))return json({success:true});
   if(u.pathname.endsWith('/users')){
    if(method!=='GET'&&method!=='HEAD'){writes.push(method);return route.fulfill({status:403,json:{message:'No user writes'}});}
    if(u.searchParams.get('id')===`eq.${uid}`)return json([profile]);
    const scope=u.searchParams.get('or')??'';reads.push(scope);if(scope!==`(branch_id.eq.${branch})`&&scope!==`branch_id.eq.${branch}`)return json([]);
    return route.fulfill({json:rows,headers:{'content-range':'0-29/30'}});
   }
   if(u.pathname.endsWith('/roles'))return json([{role:'review_users',name_ar:'عرض فقط',name_en:'View only',scope:'branch',branch_id:branch,is_active:true,permissions:['dashboard.view','users.view'],updated_at:date}]);
   if(u.pathname.endsWith('/branches'))return json([{id:branch,name:'Authorized Branch A',name_en:'Authorized Branch A',organization_id:org,is_active:true,created_at:date}]);
   if(u.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({business_type:'restaurant',business_profile:null});
   if(u.pathname.includes('/rpc/')&&/\b(create|delete|update|set_user|change_user)_/.test(u.pathname)){writes.push(u.pathname);return route.fulfill({status:403,json:{message:'No mutation'}});}
   return json([]);
  });
  await page.goto('/#/login');await page.locator('#login-username').fill('users-review-fixture');await page.locator('#login-pin').fill('1234');await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();await expect(page).toHaveURL(/#\/dashboard$/);
  await page.goto('/#/users');const root=page.getByTestId('users-page');await expect(root).toBeVisible();
  const register=root.getByTestId('users-table-panel');await expect(register).toHaveClass(/premier-register-workspace/);await expect(register.locator('.premier-panel-surface')).toHaveCount(0);const row=page.getByTestId('page-top-controls');await expect(row.getByTestId('users-search')).toBeVisible();
  await expect(row).toHaveCSS('flex-wrap','nowrap');await expect(register.getByTestId('users-register-tools')).toHaveCount(0);
  const branchTrigger=row.getByTestId('branch-scope-indicator');
  if(await branchTrigger.count()){const centers=await Promise.all([branchTrigger,row.getByTestId('users-search')].map(async el=>{const b=(await el.boundingBox())!;return b.y+b.height/2;}));expect(Math.abs(centers[0]-centers[1])).toBeLessThanOrEqual(3);}
  await expect(page.getByTestId('app-shell')).toHaveCSS('color-scheme',m.theme);
  const table=root.getByTestId('data-table-scroll');await expect(table).toBeVisible();await expect(table.locator('tbody tr')).toHaveCount(30);
  const dates=table.locator('tbody td').filter({hasText:/2026/});await expect(dates).toHaveCount(30);
  for(const cell of await dates.all()){const value=(await cell.textContent())??'';expect(value).not.toMatch(/[٠-٩۰-۹]/);expect(value).toMatch(m.lang==='ar'?/يناير/:/Jan/);}
  const tableTools=root.getByTestId('data-table-tools-row');await expect(tableTools).toHaveCSS('flex-wrap','nowrap');
  const columns=tableTools.getByTestId('data-table-columns');const summary=columns.locator('summary');await summary.scrollIntoViewIfNeeded();await summary.click();
  const chooser=columns.locator(':scope > div');await expect(chooser).toBeVisible();
  const checkbox=chooser.getByRole('checkbox',{name:m.lang==='ar'?'البريد الإلكتروني':'Email',exact:true});await checkbox.scrollIntoViewIfNeeded();
  await expect.poll(()=>checkbox.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
  const before=await table.locator('thead th').count();await checkbox.uncheck();await expect(table.locator('thead th')).toHaveCount(before-1);await checkbox.check();await expect(table.locator('thead th')).toHaveCount(before);await checkbox.focus();await page.keyboard.press('Escape');await expect(chooser).toBeHidden();await expect(summary).toBeFocused();
  const text=table.locator('tbody td').filter({hasText:long}).first();await expect(text).toHaveText(long);await expect.poll(()=>text.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await expect.poll(()=>table.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);await expect.poll(()=>table.evaluate((el,rtl)=>{el.scrollLeft=rtl?-el.scrollWidth:el.scrollWidth;return Math.abs(el.scrollLeft)>0;},m.lang==='ar')).toBe(true);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await expect(page.getByTestId('users-add')).toHaveCount(0);await expect(table.getByTitle(/^(Edit|Delete user|تعديل|حذف المستخدم)$/)).toHaveCount(0);
  const search=page.getByTestId('users-search');await search.fill(long);await expect(table.locator('tbody tr')).toHaveCount(1);await search.fill('');await expect(table.locator('tbody tr')).toHaveCount(30);
  if(m.width<640){const toggle=root.getByTestId('data-table-view-toggle');await expect(toggle).toBeVisible();await toggle.getByRole('button').nth(1).click();await expect(table).toBeHidden();await expect(root.getByTestId('data-table-mobile-rows')).toBeVisible();await toggle.getByRole('button').first().click();await expect(table).toBeVisible();await expect(root.getByTestId('data-table-mobile-rows')).toBeHidden();}
  expect(reads.length).toBeGreaterThan(0);expect(reads.every(x=>x===`(branch_id.eq.${branch})`||x===`branch_id.eq.${branch}`)).toBe(true);expect(writes).toEqual([]);
  await info.attach(`users-register-${m.lang}-${m.theme}-${m.width}`,{body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
 });
}
