import { ALL_PERMISSIONS } from '../../src/lib/permissionDefs';
import { expect, test } from '@playwright/test';

test('an aggregated branch edit preserves the record branch and customer balance; zero affected rows do not succeed', async ({page})=>{
 const project=process.env.VITE_SUPABASE_URL||'https://hvqlkapynjfjikqithvd.supabase.co';
 const uid='00000000-0000-4000-8000-000000008811',primary='00000000-0000-4000-8000-000000008812',secondary='00000000-0000-4000-8000-000000008813',org='00000000-0000-4000-8000-000000008814';
 const warehouse='00000000-0000-4000-8000-000000008815',customer='00000000-0000-4000-8000-000000008816';
 const email='master-scope-fixture@example.test';
 const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
 const b64=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
 const exp=Math.floor(Date.now()/1000)+3600;
 const session={access_token:[b64({alg:'none',typ:'JWT'}),b64({...user,sub:uid,exp}),'mock-master-scope'].join('.'),refresh_token:'mock-master-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
 const customerRow={id:customer,branch_id:secondary,name:'CI Customer B',name_en:null,phone:null,email:null,address:null,tax_number:null,notes:null,balance:321,customer_type:'customer',created_at:'2026-12-01T00:00:00Z'};
 const warehouseRow={id:warehouse,branch_id:secondary,name:'CI Warehouse B',address:'Fixture',is_active:true,created_at:'2026-12-01T00:00:00Z',branch:{id:secondary,name:'Secondary branch'}};
 const patches:{table:string; branch:string|null; id:string|null; payload:Record<string,unknown>}[]=[];
 let warehouseAttempts=0;
 await page.addInitScript(({primary,secondary})=>{
  localStorage.setItem('pos_lang','en');localStorage.setItem('pos_lang_preference_locked','1');
  localStorage.setItem('premier_active_branch',primary);
  localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[primary,secondary]}));
 },{primary,secondary});
 await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(['127.0.0.1','localhost'].includes(url.hostname))return route.continue();
  if(url.origin!==project)return route.fulfill({status:200,contentType:request.resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
  const json=(value:unknown)=>route.fulfill({json:value});
  if(url.pathname.endsWith('/token'))return json(session);
  if(url.pathname.endsWith('/auth/v1/user'))return json(user);
  if(url.pathname.endsWith('/get_login_email'))return json({success:true,email});
  if(url.pathname.endsWith('/record_login_success'))return json({success:true});
  if(url.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'CI owner',role:'owner',is_active:true,branch_id:primary,username:'master-scope-fixture'}]);
  if(url.pathname.endsWith('/roles'))return json([{role:'owner',name_ar:'Owner',name_en:'Owner',is_active:true,permissions:ALL_PERMISSIONS}]);
  if(url.pathname.endsWith('/branches'))return json([{id:primary,name:'Primary branch',organization_id:org,is_active:true},{id:secondary,name:'Secondary branch',organization_id:org,is_active:true}]);
  if(url.pathname.endsWith('/organizations')||url.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({id:org,name:'CI organization',business_type:'restaurant',business_profile:{}});
  if(url.pathname.endsWith('/subscription_status'))return json({expired:false});
  if(url.pathname.endsWith('/settings'))return json({id:1,tax_rate:14,tax_enabled:true,currency:'EGP',language:'en',theme:'light'});
  for(const [table,row] of [['customers',customerRow],['warehouses',warehouseRow]] as const){
   if(!url.pathname.endsWith('/'+table))continue;
   if(request.method()==='PATCH'){
    patches.push({table,branch:url.searchParams.get('branch_id'),id:url.searchParams.get('id'),payload:request.postDataJSON()});
    if(table==='warehouses' && ++warehouseAttempts===1)return json([]);
    return json({id:row.id,branch_id:row.branch_id});
   }
   if(request.method()==='GET')return route.fulfill({status:200,contentType:'application/json',headers:{'content-range':'0-0/1'},body:JSON.stringify([row])});
   return route.abort();
  }
  return json([]);
 });
 await page.setViewportSize({width:1440,height:900});
 await page.goto('/#/login');
 await page.locator('#login-username').fill('master-scope-fixture');
 await page.locator('#login-pin').fill('1234');
 await page.locator('form').getByRole('button',{name:/Sign in|دخول/i}).click();
 await expect(page).toHaveURL(/#\/dashboard$/);
 await page.goto('/#/warehouses');
 await page.getByText('CI Warehouse B',{exact:true}).first().click();
 const dialog=page.getByRole('dialog');
 await expect(dialog).toBeVisible();
 await expect(dialog.getByLabel('Branch',{exact:true})).toHaveValue('Secondary branch');
 await dialog.getByRole('textbox',{name:/^Name\s*\*?$/i}).fill('CI Warehouse Updated');
 await dialog.getByRole('button',{name:'Save',exact:true}).click();
 await expect.poll(()=>patches.length).toBe(1);
 await expect(dialog).toBeVisible();
 expect(patches[0]).toMatchObject({table:'warehouses',branch:'eq.'+secondary,id:'eq.'+warehouse,payload:{name:'CI Warehouse Updated'}});
 expect(patches[0].payload).not.toHaveProperty('branch_id');
 await dialog.getByRole('button',{name:'Save',exact:true}).click();
 await expect(dialog).toHaveCount(0);
 await page.goto('/#/customers');
 await page.getByText('CI Customer B',{exact:true}).first().click();
 await page.getByRole('button',{name:'Edit',exact:true}).click();
 await expect(dialog.getByLabel('Branch',{exact:true})).toHaveValue('Secondary branch');
 await dialog.getByRole('textbox',{name:/^Name\s*\*?$/i}).fill('CI Customer Updated');
 await dialog.getByRole('button',{name:'Save',exact:true}).click();
 await expect(dialog).toHaveCount(0);
 expect(patches[2]).toMatchObject({table:'customers',branch:'eq.'+secondary,id:'eq.'+customer,payload:{name:'CI Customer Updated'}});
 expect(patches[2].payload).not.toHaveProperty('branch_id');
 expect(patches[2].payload).not.toHaveProperty('balance');
});
