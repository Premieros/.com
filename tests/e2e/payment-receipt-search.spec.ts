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
 const accountReads:string[]=[];
 const overviewReads:string[]=[];
 const reconciliationReads:string[]=[];
 const receiptReads:{table:string;scope:string;filter:string}[]=[];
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
  if(url.pathname.endsWith('/roles'))return json([{role,name_ar:role,name_en:role,is_active: true, scope: 'global', branch_id: null,permissions:role==='owner'?ALL_PERMISSIONS:DEFAULT_ROLE_PERMISSIONS[role]}]);
  if(url.pathname.endsWith('/branches'))return json([{id:primary,name:'Primary Branch',is_active:true,organization_id:org},{id:assigned,name:'Explicitly Assigned Branch',is_active:true,organization_id:org}]);
  if(url.pathname.endsWith('/organizations')||url.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({name:'Synthetic restaurant',business_type:'restaurant',business_profile:{}});
  if(url.pathname.endsWith('/subscription_status'))return json({expired:false});
  if(url.pathname.endsWith('/settings'))return json({id:1,tax_rate:14,tax_enabled:true,currency:'EGP',language:'en',theme:'light'});
  if(url.pathname.endsWith('/branch_settings')) return json([]);
  if(url.pathname.endsWith('/get_accessible_treasury_accounts')){
   const body=route.request().postDataJSON() as {p_branch_id:string}; overviewReads.push(body.p_branch_id);
   return json([]);
  }
  if(url.pathname.endsWith('/get_branch_treasury_day_close_reconciliation')) return json({success:true,rows:[]});
  if(url.pathname.endsWith('/treasury_accounts')){
   accountReads.push(url.searchParams.get('branch_id')||'');
   return json([]);
  }
  if(url.pathname.endsWith('/customer_payments')||url.pathname.endsWith('/supplier_payments')){
   receiptReads.push({table:url.pathname.split('/').pop()!,scope:url.searchParams.get('branch_id')||'',filter:url.searchParams.get('or')||''});
   return json([]);
  }
  if(url.pathname.endsWith('/bank_reconciliations')){
   reconciliationReads.push(url.searchParams.get('branch_id')||'');
   return json([]);
  }
  return json([]);
 });
 await page.goto('/#/login');
 await page.locator('#login-username').fill('scope-fixture');
 await page.locator('#login-pin').fill('1234');
 await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
 await expect(page).toHaveURL(/#\/dashboard$/);
 return {accountReads,overviewReads,reconciliationReads,receiptReads};
}

test('receipt search is server-side within branch scope for both collections and supplier payments',async({page})=>{
 await page.setViewportSize({width:1280,height:800});
 const {receiptReads}=await fixture(page,'owner');
 await page.goto('/#/payments');
 const receipt=page.getByTestId('payments-receipt-search');
 await expect(receipt).toBeVisible();
 await receipt.fill('REC-123');
 await expect.poll(()=>receiptReads.some(row=>row.table==='customer_payments'&&row.scope.includes(primary)&&row.filter.includes('reference_number.ilike.*REC-123*'))).toBeTruthy();
 await expect(page.getByTestId('payments-search')).toHaveValue('');
 await page.goto('/#/payments?view=ap');
 await expect(receipt).toBeVisible();
 await receipt.fill('PAY-456');
 await expect.poll(()=>receiptReads.some(row=>row.table==='supplier_payments'&&row.scope.includes(primary)&&row.filter.includes('reference_number.ilike.*PAY-456*'))).toBeTruthy();
 await expect(page.getByTestId('payments-search')).toHaveValue('');
 receiptReads.length=0;
 await receipt.fill('');
 await expect.poll(()=>receiptReads.some(row=>row.table==='supplier_payments'&&row.scope.includes(primary)&&!row.filter.includes('reference_number.ilike'))).toBeTruthy();
});
