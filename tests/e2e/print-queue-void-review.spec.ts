import { expect, test, type Page } from '@playwright/test';
import { ALL_PERMISSIONS, DEFAULT_ROLE_PERMISSIONS } from '../../src/lib/permissionDefs';

const project='https://premier-browser-fixture.invalid';
test.skip(process.env.VITE_SUPABASE_URL!==project,'Requires isolated synthetic browser configuration');
// Exercise the existing non-Windows browser queue. Ordinary Windows UA without
// a bridge is a separate pre-existing UI issue with an independent fixture.
test.use({userAgent:'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'});
const uid='00000000-0000-4000-8000-000000008101';
const primary='00000000-0000-4000-8000-000000008102';
const assigned='00000000-0000-4000-8000-000000008103';
const org='00000000-0000-4000-8000-000000008104';
async function fixture(page:Page, role:'owner'|'cashier',lang:'en'|'ar') {
 const email='branch-settings-fixture@example.test';
 const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
 const base64=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
 const exp=Math.floor(Date.now()/1000)+3600;
 const session={access_token:[base64({alg:'none',typ:'JWT'}),base64({...user,sub:uid,exp}),'mock-scope-signature'].join('.'),refresh_token:'mock-scope-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
 const printReads:Array<Record<string,unknown>>=[];
 const printWrites:string[]=[];let rejectReview=false;
 const jobs=[
 {id:'00000000-0000-4000-8000-000000009101',branch_id:primary,kind:'kitchen',station_code:'bar',status:'pending',attempts:0,created_at:'2026-12-30T01:37:00Z',payload:{text:'Order: FRESH-101'}},
 {id:'00000000-0000-4000-8000-000000009102',branch_id:primary,kind:'kitchen',station_code:'bar',status:'pending',attempts:1,created_at:'2026-10-30T01:37:00Z',payload:{text:'Order: HELD-102'},last_error:'PROOF_ORIGINAL_ERROR'},
 {id:'00000000-0000-4000-8000-000000009103',branch_id:primary,kind:'kitchen',station_code:'bar',status:'superseded',attempts:0,created_at:'2026-10-30T01:37:00Z',payload:{text:'Order: CLEARED-103'}},
 {id:'00000000-0000-4000-8000-000000009104',branch_id:primary,kind:'kitchen',station_code:'bar',status:'pending',attempts:1,created_at:'2026-10-30T01:37:00Z',idempotency_key:'kitchen-void:old-proof:bar',payload:{event:'kitchen_void',void_id:'old-proof',text:'Order: LEGACY-104'},last_error:'LEGACY_ORIGINAL_ERROR'},
 ];
 const writes:Array<{branch:string|null;body:Record<string,unknown>}>=[];
 let confirmWrite=true;
 let loginLookups=0, tokenExchanges=0;
 const issuedQrBranches:string[]=[];
 const rows=[{branch_id:primary,tax_rate:14,tax_enabled:true,auto_close_shift_at_day_end:false},{branch_id:assigned,tax_rate:15,tax_enabled:true,auto_close_shift_at_day_end:false}];
 await page.addInitScript((lang)=>{
  localStorage.setItem('pos_lang',lang);localStorage.setItem('pos_lang_preference_locked','1');
  localStorage.setItem('pos_theme','light');localStorage.setItem('pos_theme_preference_locked','1');
 },lang);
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
  if(url.pathname.endsWith('/cloud_print_jobs')){
  if(route.request().method()!=='GET'){printWrites.push(url.pathname);return json(null);}
  printReads.push({query:url.searchParams.get('branch_id')});
  return json(url.searchParams.get('branch_id')==='eq.'+primary?jobs:[]);
 }
 if(url.pathname.endsWith('/get_cloud_print_void_review')){
  const body=route.request().postDataJSON();printReads.push(body);
  if(rejectReview)return route.fulfill({status:503,json:{message:'CI review unavailable'}});
  return json(body.p_branch_id===primary?[{job_id:jobs[1].id,review_state:'deferred_native_busy'}]:[]);
 }
 if(/(?:handoff|claim|enqueue|ack)/.test(url.pathname) && /print/.test(url.pathname) && route.request().method()==='POST'){printWrites.push(url.pathname);return json({success:false});}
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
 return {writes,issuedQrBranches,printReads,printWrites,jobs,rejectReview(){rejectReview=true;},denyFutureWrite(){confirmWrite=false;}};
}

for(const lang of ['en','ar'] as const)test('print queue displays review and cancellation separately, keeps original errors and no manual action '+lang,async({page})=>{
 const f=await fixture(page,'owner',lang);
 await page.goto('/#/settings');
 await page.getByTestId('settings-printer-launcher').click();
 const panel=page.getByRole('dialog');
 // Select an allowed branch via UI, no saving/enabling device in the fixture.
 const select=panel.locator('select:has(option[value="'+primary+'"])');
 const cloud=panel.getByRole('checkbox',{name:lang==='ar'?'تفعيل الطباعة السحابية':'Enable cloud printing'});
 await expect(select).toHaveCount(1);
 if(await select.isDisabled())await cloud.check();
 await select.selectOption(primary);
 await expect(panel.getByText('FRESH-101',{exact:true})).toBeVisible();
 await expect(panel.getByText('HELD-102',{exact:true})).toHaveCount(0);
 await expect(panel.getByText('CLEARED-103',{exact:true})).toHaveCount(0);
 await expect(panel.getByText('LEGACY-104',{exact:true})).toBeVisible();
 await expect(panel.getByText('LEGACY_ORIGINAL_ERROR',{exact:true})).toBeVisible();
 const legacy=panel.getByRole('row').filter({hasText:'LEGACY-104'});
 await expect(legacy.getByRole('button',{name:lang==='ar'?'طباعة يدوية':'Manual print'})).toHaveCount(0);
 await panel.getByRole('button',{name:lang==='ar'?'مراجعة الإلغاء (1)':'Void review (1)',exact:true}).click();
 const held=panel.getByRole('row').filter({hasText:'HELD-102'});
 await expect(held).toBeVisible();
 await expect(held.getByText('PROOF_ORIGINAL_ERROR',{exact:true})).toBeVisible();
 await expect(held.getByRole('button',{name:lang==='ar'?'طباعة يدوية':'Manual print'})).toHaveCount(0);
 await panel.getByRole('button',{name:lang==='ar'?'أُلغي قبل الطباعة (1)':'Cancelled before printing (1)',exact:true}).click();
 const cancelled=panel.getByRole('row').filter({hasText:'CLEARED-103'});
 await expect(cancelled).toBeVisible();
 await expect(cancelled.getByRole('button',{name:lang==='ar'?'طباعة يدوية':'Manual print'})).toHaveCount(0);
 expect(f.printReads.some(x=>x.p_branch_id===primary && Array.isArray(x.p_job_ids) && x.p_job_ids.length===3 && !x.p_job_ids.includes(f.jobs[2].id))).toBe(true);
 await select.selectOption(assigned);
 await expect(panel.getByText('CLEARED-103',{exact:true})).toHaveCount(0);
 await expect.poll(()=>f.printReads.some(x=>x.query==='eq.'+assigned)).toBe(true);
 await select.selectOption(primary);
 await expect(panel.getByText('CLEARED-103',{exact:true})).toBeVisible();
 f.rejectReview();
 await panel.getByRole('button',{name:lang==='ar'?'تحديث الطابور':'Refresh queue'}).click();
 await expect(panel.getByText(lang==='ar'?/تعذر التحقق من تذاكر الإلغاء/:/Cancellation review could not be verified/)).toBeVisible();
 await expect(panel.getByText('CLEARED-103',{exact:true})).toHaveCount(0);
 await expect(panel.getByRole('button',{name:lang==='ar'?'طباعة يدوية':'Manual print'})).toHaveCount(0);
 expect(f.printWrites).toHaveLength(0);expect(f.writes).toHaveLength(0);
});
