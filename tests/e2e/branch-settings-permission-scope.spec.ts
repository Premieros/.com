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
 let loginLookups=0, tokenExchanges=0;
 const issuedQrBranches:string[]=[];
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
  if(url.pathname.endsWith('/token')){tokenExchanges++;return json(session);}
  if(url.pathname.endsWith('/auth/v1/user'))return json(user);
  if(url.pathname.endsWith('/get_login_email')){loginLookups++;return json({success:true,email});}
  if(url.pathname.endsWith('/record_login_success'))return json({success:true});
  if(url.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Scope fixture',role,is_active:true,branch_id:primary,username:'scope-fixture'}]);
  if(url.pathname.endsWith('/roles'))return json([{role,name_ar:role,name_en:role,is_active: true, scope: 'global', branch_id: null,permissions:role==='owner'?ALL_PERMISSIONS:DEFAULT_ROLE_PERMISSIONS[role]}]);
  if(url.pathname.endsWith('/branches'))return json([{id:primary,name:'Primary Branch',is_active:true,organization_id:org},{id:assigned,name:'Explicitly Assigned Branch',is_active:true,organization_id:org}]);
  if(url.pathname.endsWith('/organizations')||url.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({name:'Synthetic restaurant',business_type:'restaurant',business_profile:{}});
  if(url.pathname.endsWith('/qr_settings'))return json({enabled:true,appearance:{brand_name:'Synthetic restaurant'},reviewer_roles:[],checkin_enabled:false,recovery_pin_enabled:false});
  if(url.pathname.endsWith('/qr_configuration'))return json([]);
  if(url.pathname.endsWith('/qr_branch_code')){
    const b=route.request().postDataJSON().p_branch as string;
    issuedQrBranches.push(b);
    return json(b===assigned?'public-assigned-fixture':'public-primary-fixture');
  }
  if(url.pathname.endsWith('/subscription_status'))return json({expired:false});
  if(url.pathname.endsWith('/settings'))return json({id:1,tax_rate:14,tax_enabled:true,currency:'EGP',language:'en',theme:'light'});
  if(url.pathname.endsWith('/branch_settings')){
   if(route.request().method()==='PATCH'){
    const b=url.searchParams.get('branch_id');
    const body=route.request().postDataJSON() as Record<string,unknown>;
    writes.push({branch:b,body});
    const row=rows.find(r=>b==='eq.'+r.branch_id);
    if(!row||!confirmWrite)return json(null);
    Object.assign(row,body);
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
 expect(loginLookups).toBe(1);
 expect(tokenExchanges).toBe(1);
 return {writes,issuedQrBranches,denyFutureWrite(){confirmWrite=false;}};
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
 expect(Object.keys(writes[0].body).sort()).toEqual(['tax_enabled','tax_rate','updated_at']);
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

test('each branch settings save sends only the fields displayed by that section',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const {writes}=await fixture(page,'owner');
 await page.goto('/#/settings');
 const rail=page.getByTestId('settings-section-rail');
 const selector=page.getByRole('combobox',{name:'Settings branch'});
 await expect(selector).toHaveValue(primary);
 await selector.selectOption(assigned);
 const sections=[
  {tab:'Branch Profile & Receipts',save:'Save Branch Profile',keys:['customer_receipt_width_mm','customer_receipt_layout','kitchen_receipt_print_enabled','kitchen_receipt_width_mm','kitchen_receipt_heading','receipt_header','receipt_footer','logo_url']},
  {tab:'Tax',save:'Save Tax Settings',keys:['tax_rate','tax_enabled']},
  {tab:'Business Day & Shifts',save:'Save Business Day Settings',keys:['business_day_mode','business_day_start','business_day_end','auto_close_shift_at_day_end']},
  {tab:'Inventory & Negative Stock',save:'Save Inventory Settings',keys:['low_stock_threshold','allow_negative_stock']},
  {tab:'InstaPay & Bank Transfer',save:'Save Payment Settings',keys:['manual_transfer_enabled','instapay_handle','bank_transfer_details']},
 ];
 for(const [i,section] of sections.entries()){
  await rail.getByRole('button',{name:section.tab,exact:true}).click();
  const save=page.getByRole('button',{name:section.save,exact:true});
  await expect(save).toBeEnabled();
  if(i===0){const kitchen=page.getByRole('switch',{name:'Automatically print kitchen tickets'});await expect(kitchen).toBeChecked();await kitchen.uncheck();}
  await save.click();
  await expect.poll(()=>writes.length).toBe(i+1);
  await expect(save).toBeEnabled();
  expect(writes[i].branch).toBe('eq.'+assigned);
  expect(Object.keys(writes[i].body).sort()).toEqual([...section.keys,'updated_at'].sort());
  if(i===0)expect(writes[i].body.kitchen_receipt_print_enabled).toBe(false);
 }
 expect(writes.every(w=>w.branch==='eq.'+assigned)).toBeTruthy();
});

for (const width of [390, 1440]) {
 test(`${width === 390 ? 'mobile WebKit scroll layout: ' : ''}settings section search preserves selected branch and unsaved draft at ${width}px`, async ({page}) => {
  await page.setViewportSize({width,height:900});
  const {writes}=await fixture(page,'owner');
  await page.goto('/#/settings');
  const selector=page.getByRole('combobox',{name:'Settings branch'});
  await expect(selector).toHaveValue(primary);
  await selector.selectOption(assigned);
  const rail=page.getByTestId('settings-section-rail');
  await rail.getByRole('button',{name:'Tax',exact:true}).click();
  const tax=page.getByPlaceholder('Blank = inherit default rate');
  await expect(tax).toHaveValue('15');
  await tax.fill('17');
  const search=page.getByRole('searchbox',{name:'Search settings sections'});
  await search.fill('stock');
  await expect(rail.getByRole('button',{name:'Inventory & Negative Stock'})).toBeVisible();
  await expect(rail.getByRole('button',{name:'Tax',exact:true})).toHaveCount(0);
  await expect(tax).toHaveValue('17');
  await expect(selector).toHaveValue(assigned);
  await search.fill('no matching section');
  await expect(rail.getByRole('status')).toHaveText('No matching settings sections');
  await page.getByRole('button',{name:'Clear settings search'}).click();
  await expect(search).toHaveValue('');
  await expect(rail.getByRole('button',{name:'Tax',exact:true})).toBeVisible();
  await expect(tax).toHaveValue('17');
  expect(writes).toHaveLength(0);
 });
}

test('mobile WebKit scroll layout: public ordering links follow selected branch without saving settings',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const {writes,issuedQrBranches}=await fixture(page,'owner');
 await page.goto('/#/settings');
 const selector=page.getByRole('combobox',{name:'Settings branch'});
 await expect(selector).toHaveValue(primary);
 await selector.selectOption(assigned);
 await page.getByTestId('settings-section-rail').getByRole('button',{name:'Customer Orders & Menu',exact:true}).click();
 await page.getByText('إعداد المنيو وإنشاء رموز QR للطباعة',{exact:true}).click();
 const generate=page.getByRole('button',{name:'إنشاء / عرض رمز الفرع الثابت'});
 await expect(generate).toBeEnabled();
 await generate.click();
 const field=page.getByLabel('رابط طلب العملاء');
 const expected='https://premieros.pages.dev/#/qr/public-assigned-fixture';
 await expect(field).toHaveValue(expected);
 await expect(page.getByRole('link',{name:'فتح المتجر'})).toHaveAttribute('href',expected);
 await expect(page.getByRole('link',{name:'مشاركة واتساب'})).toHaveAttribute('href','https://wa.me/?text='+encodeURIComponent(expected));
 await expect(page.getByRole('link',{name:'مشاركة فيسبوك'})).toHaveAttribute('href','https://www.facebook.com/sharer/sharer.php?u='+encodeURIComponent(expected));
 await expect(page.getByText('تحميل الرمز PNG',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'طباعة رمز QR',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'جرّب صوت الطلب الجديد'})).toBeVisible();
 await selector.selectOption(primary);
 await expect(field).toHaveCount(0);
 await page.getByText('إعداد المنيو وإنشاء رموز QR للطباعة',{exact:true}).click();
 await expect(generate).toBeEnabled();
 await generate.click();
 await expect(field).toHaveValue('https://premieros.pages.dev/#/qr/public-primary-fixture');
 expect(issuedQrBranches).toEqual([assigned,primary]);
 expect(writes).toHaveLength(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
