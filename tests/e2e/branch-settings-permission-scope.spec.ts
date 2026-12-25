import { expect, test, type Page } from '@playwright/test';
import { ALL_PERMISSIONS, DEFAULT_ROLE_PERMISSIONS } from '../../src/lib/permissionDefs';

const project=process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const uid='00000000-0000-4000-8000-000000008101';
const primary='00000000-0000-4000-8000-000000008102';
const assigned='00000000-0000-4000-8000-000000008103';
const org='00000000-0000-4000-8000-000000008104';
async function fixture(page:Page, role:'owner'|'cashier') {
 const email='branch-settings-fixture@example.test';
 const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
 const base64=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
 const exp=Math.floor(Date.now()/1000)+3600;
 const session={access_token:[base64({alg:'none',typ:'JWT'}),base64({...user,sub:uid,exp}),'mock-scope-signature'].join('.'),refresh_token:'mock-scope-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
 const writes:Array<{branch:string|null;body:Record<string,unknown>}>=[];
 let confirmWrite=true;
 const rows=[{branch_id:primary,tax_rate:14,tax_enabled:true,auto_close_shift_at_day_end:false},{branch_id:assigned,tax_rate:15,tax_enabled:true,auto_close_shift_at_day_end:false}];
 await page.addInitScript(()=>{
  localStorage.setItem('pos_lang','en');localStorage.setItem('pos_lang_preference_locked','1');
  localStorage.setItem('pos_theme','light');localStorage.setItem('pos_theme_preference_locked','1');
 });
 await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(['127.0.0.1','localhost'].includes(url.hostname))return route.continue();
  const json=(value:unknown)=>route.fulfill({json:value});
  if(url.origin!==project)return route.fulfill({status:200,contentType:route.request().resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
  if(url.pathname.endsWith('/token'))return json(session);
  if(url.pathname.endsWith('/auth/v1/user'))return json(user);
  if(url.pathname.endsWith('/get_login_email'))return json({success:true,email});
  if(url.pathname.endsWith('/record_login_success'))return json({success:true});
  if(url.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Scope fixture',role,is_active:true,branch_id:primary,username:'scope-fixture'}]);
  if(url.pathname.endsWith('/roles'))return json([{role,name_ar:role,name_en:role,is_active:true,permissions:role==='owner'?ALL_PERMISSIONS:DEFAULT_ROLE_PERMISSIONS[role]}]);
  if(url.pathname.endsWith('/branches'))return json([{id:primary,name:'Primary Branch',is_active:true,organization_id:org},{id:assigned,name:'Explicitly Assigned Branch',is_active:true,organization_id:org}]);
  if(url.pathname.endsWith('/organizations')||url.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({name:'Synthetic restaurant',business_type:'restaurant',business_profile:{}});
  if(url.pathname.endsWith('/subscription_status'))return json({expired:false});
  if(url.pathname.endsWith('/settings'))return json({id:1,tax_rate:14,tax_enabled:true,currency:'EGP',language:'en',theme:'light'});
  if(url.pathname.endsWith('/branch_settings')){
   if(route.request().method()==='PATCH'){
    const b=url.searchParams.get('branch_id');
    const body=route.request().postDataJSON() as Record<string,unknown>;
    writes.push({branch:b,body});
    const row=rows.find(r=>b==='eq.'+r.branch_id);
    if(!row||!confirmWrite)return json(null);
    if(typeof body.tax_rate==='number')row.tax_rate=body.tax_rate;
    return json({branch_id:row.branch_id});
   }
   return json(rows);
  }
  return json([]);
 });
 await page.goto('/#/login');
 await page.locator('#login-username').fill('scope-fixture');
 await page.locator('#login-pin').fill('1234');
 await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
 await expect(page).toHaveURL(/#\/dashboard$/);
 return {writes,denyFutureWrite(){confirmWrite=false;}};
}
test('permission-authorized ordinary owner selects and saves the explicitly assigned settings branch',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const {writes,denyFutureWrite}=await fixture(page,'owner');
 await page.goto('/#/settings');
 const selector=page.getByRole('combobox',{name:'Settings branch'});
 await expect(selector).toHaveValue(primary);
 await expect(selector.locator('option')).toHaveCount(2);
 const rail=page.getByTestId('settings-section-rail');
 for(const name of ['Branch Profile & Receipts','Tax','Business Day & Shifts','Inventory & Negative Stock','InstaPay & Bank Transfer','Customer Orders & Menu','Branch Staff','Appearance & Theme','Language'])await expect(rail.getByRole('button',{name,exact:true})).toBeVisible();
 await selector.selectOption(assigned);
 await rail.getByRole('button',{name:'Tax',exact:true}).click();
 const tax=page.getByPlaceholder('Blank = inherit default rate');
 await expect(tax).toHaveValue('15');
 await tax.fill('17');
 await page.getByRole('button',{name:'Save Tax Settings'}).click();
 await expect(page.getByText('Branch settings saved successfully',{exact:true})).toBeVisible();
 expect(writes).toHaveLength(1);
 expect(writes[0]).toMatchObject({branch:'eq.'+assigned,body:{tax_rate:17}});
 expect(writes[0].body.branch_id).toBeUndefined();
 // Simulate a revoked row (PostgREST success response with no matching row).
 denyFutureWrite();
 await tax.fill('18');
 await page.getByRole('button',{name:'Save Tax Settings'}).click();
 await expect(page.getByText('Failed to save branch settings',{exact:true})).toBeVisible();
 expect(writes).toHaveLength(2);
});
test('cashier without settings.manage cannot open the settings route',async({page})=>{
 const {writes}=await fixture(page,'cashier');
 await page.goto('/#/settings');
 await expect(page.getByTestId('settings-section-rail')).toHaveCount(0);
 expect(writes).toHaveLength(0);
});
