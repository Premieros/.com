import {ALL_PERMISSIONS} from '../../src/lib/permissionDefs';
import {expect,test} from '@playwright/test';

test('mobile WebKit scroll layout: full stock count shows every active material in the real warehouse without guessing quantity',async({page})=>{
 test.setTimeout(150_000);
 const project=process.env.VITE_SUPABASE_URL;
 if(project!=='https://premier-browser-fixture.invalid')throw new Error('Isolated fixture required');
 const uid='00000000-0000-4000-8000-000000000341',branch='00000000-0000-4000-8000-000000000342',warehouse='00000000-0000-4000-8000-000000000343';
 const email='count-image@example.test';
 const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
 const encode=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url'),exp=Math.floor(Date.now()/1000)+3600;
 const session={access_token:[encode({alg:'none',typ:'JWT'}),encode({...user,sub:uid,exp}),'fixture-signature'].join('.'),refresh_token:'count-fixture',expires_in:3600,expires_at:exp,token_type:'bearer',user};
 const materials=[
  {id:'00000000-0000-4000-8000-000000000344',name:'Sugar fixture',code:'12345',branch_id:branch,is_active:true,unit:{name:'Kilogram',symbol:'kg'}},
  {id:'00000000-0000-4000-8000-000000000345',name:'Rice fixture',code:'67890',branch_id:branch,is_active:true,unit:{name:'Kilogram',symbol:'kg'}},
  {id:'00000000-0000-4000-8000-000000000348',name:'Legacy no unit',code:'LEGACY',branch_id:branch,is_active:true,unit_id:null,unit:null},
  {id:'00000000-0000-4000-8000-000000000346',name:'Foreign fixture',code:'67890',branch_id:'00000000-0000-4000-8000-000000000347',is_active:true,unit:{name:'Kilogram',symbol:'kg'}},
 ];
 let writes=0;
 await page.addInitScript(branchId=>{
  localStorage.setItem('pos_lang','ar');localStorage.setItem('pos_lang_preference_locked','1');
  localStorage.setItem('premier_active_branch',branchId);
  localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[branchId]}));
 },branch);
 await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
 await page.route(/^https?:\/\//,async route=>{
  const request=route.request(),url=new URL(request.url());
  if(['127.0.0.1','localhost'].includes(url.hostname))return route.continue();
  if(url.origin!==project)return route.abort();
  const json=(data:unknown)=>route.fulfill({json:data});
  if(url.pathname.endsWith('/token'))return json(session);
  if(url.pathname.endsWith('/auth/v1/user'))return json(user);
  if(url.pathname.endsWith('/get_login_email'))return json({success:true,email});
  if(url.pathname.endsWith('/record_login_success'))return json({success:true});
  if(/\/(stock_counts|raw_materials|raw_material_inventory|rpc\/.*(?:create|apply|approve|submit|save))$/.test(url.pathname)&&!['GET','HEAD'].includes(request.method())){writes++;return route.abort();}
  if(url.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Count Fixture',role:'owner',is_active:true,branch_id:branch,username:'count-fixture'}]);
  if(url.pathname.endsWith('/roles'))return json([{role:'owner',name_ar:'مدير تجريبي',name_en:'Fixture owner',scope:'global',permissions:ALL_PERMISSIONS,is_active:true}]);
  if(url.pathname.endsWith('/branches'))return json([{id:branch,name:'فرع تجريبي',is_active:true,organization_id:branch}]);
  if(url.pathname.endsWith('/warehouses'))return json([{id:warehouse,name:'Fixture warehouse',branch_id:branch,is_active:true,is_default:false},{id:'inactive',name:'Inactive warehouse',branch_id:branch,is_active:false},{id:'foreign',name:'Foreign warehouse',branch_id:'00000000-0000-4000-8000-000000000347',is_active:true}]);
  if(url.pathname.endsWith('/raw_materials'))return json(materials);
  if(url.pathname.endsWith('/organizations')||url.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({id:branch,name:'Fixture restaurant',business_type:'restaurant',business_profile:{}});
  if(url.pathname.endsWith('/subscription_status'))return json({expired:false});
  if(url.pathname.endsWith('/settings'))return json({id:1,currency:'EGP',language:'ar',theme:'light'});
  return json([]);
 });
 await page.goto('/#/login');
 await page.locator('#login-username').fill('count-fixture');await page.locator('#login-pin').fill('1234');
 await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();await expect(page).toHaveURL(/#\/dashboard$/);
 await page.goto('/#/stock-counts?new=1');
 const count=page.getByRole('dialog').first();
 await expect(count).toBeVisible();
 await page.setViewportSize({width:390,height:844});
 const warehouseSelect=count.locator('select').nth(1);
 await expect(warehouseSelect).toHaveValue(warehouse);
 expect(await warehouseSelect.locator('option').evaluateAll(opts=>opts.map(o=>(o as HTMLOptionElement).value))).toEqual([warehouse]);
 const rawSelect=count.locator('select').nth(3);
 await expect(rawSelect.locator('option').filter({hasText:'Sugar fixture'})).toHaveCount(1);
 await expect(rawSelect.locator('option').filter({hasText:'Rice fixture'})).toHaveCount(1);
 await expect(rawSelect.locator('option').filter({hasText:'Legacy no unit'})).toContainText('وحدة غير محددة');
 await expect(rawSelect.locator('option').filter({hasText:'Foreign fixture'})).toHaveCount(0);
 await count.locator('select').nth(2).selectOption('full');
 await expect(count.getByTestId('stock-count-full-material')).toHaveCount(3);
 await expect(count.getByTestId('stock-count-full-material').filter({hasText:'Legacy no unit'})).toContainText('وحدة غير محددة');
 const quantities=count.locator('input[type=number]');
 await expect(quantities).toHaveCount(3);
 for(const input of await quantities.all())await expect(input).toHaveValue('');
 await count.getByRole('button',{name:/^(حفظ|Save)$/}).click();
 expect(writes).toBe(0);
 await expect(count).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});
