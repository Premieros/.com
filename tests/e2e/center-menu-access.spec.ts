import { expect, test, type Page } from '@playwright/test';
import { ALL_PERMISSIONS, DEFAULT_ROLE_PERMISSIONS, type Permission } from '../../src/lib/permissionDefs';

const project=process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const uid='00000000-0000-4000-8000-000000008101';
const primary='00000000-0000-4000-8000-000000008102';
const assigned='00000000-0000-4000-8000-000000008103';
const org='00000000-0000-4000-8000-000000008104';
const reconciliationId='00000000-0000-4000-8000-000000008105';
const mockHeader={id:reconciliationId,branch_id:primary,status:'open',statement_date:'2026-12-01',statement_balance:100,book_balance:90,difference:10,account_name:'Fixture bank',treasury_account:{account_name:'Fixture bank',account_type:'bank'}};
async function fixture(page:Page, role:'owner'|'cashier', permissions?:Permission[]) {
 const email='branch-settings-fixture@example.test';
 const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
 const base64=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
 const exp=Math.floor(Date.now()/1000)+3600;
 const session={access_token:[base64({alg:'none',typ:'JWT'}),base64({...user,sub:uid,exp}),'mock-scope-signature'].join('.'),refresh_token:'mock-scope-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
 const accountReads:string[]=[];
 const overviewReads:string[]=[];
 const reconciliationReads:string[]=[];
 const openingReads:string[]=[];
 const employeeId='00000000-0000-4000-8000-000000008106';
 let employeeBalanceReady=false;
 let employeeStatementReady=false;
 const employeeCalls:string[]=[];
 let employeeWrites=0;
 let openingWrites=0;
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
  if(url.pathname.endsWith('/roles'))return json([{role,name_ar:role,name_en:role,is_active: true, scope: 'global', branch_id: null,permissions:permissions??(role==='owner'?ALL_PERMISSIONS:DEFAULT_ROLE_PERMISSIONS[role])}]);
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
  if(url.pathname.endsWith('/bank_reconciliations')){
   reconciliationReads.push(url.searchParams.get('branch_id')||'');
   return json(permissions?[mockHeader]:[]);
  }
  if(url.pathname.endsWith('/preview_opening_balances')) {
   const body=route.request().postDataJSON() as {p_branch_id:string}; openingReads.push(body.p_branch_id);
   return json({success:true,branch_id:body.p_branch_id,finished:84,raw:15,total:99,has_opening:false,can_post:true});
  }
  if(url.pathname.endsWith('/seed_opening_balances')){openingWrites++;return json({success:true,total:99});}
  if(url.pathname.endsWith('/customers')&&url.searchParams.get('customer_type')==='eq.employee'){
   if(route.request().method()!=='GET')employeeWrites++;
   return json([{id:employeeId,name:'Fixture employee',name_en:null,phone:null,email:null,address:null,notes:null,branch_id:primary,customer_type:'employee'}]);
  }
  if(url.pathname.endsWith('/get_employee_receivable_balances')){
   const body=route.request().postDataJSON() as {p_branch_id:string};
   employeeCalls.push(body.p_branch_id);
   return json(employeeBalanceReady?[{customer_id:employeeId,open_amount:125,bucket_0_30:125,bucket_31_60:0,bucket_61_90:0,bucket_90_plus:0}]:[]);
  }
  if(url.pathname.endsWith('/get_party_statement'))return json(employeeStatementReady?{party_id:employeeId,side:'ar',rows:[]}:{party_id:employeeId,side:'ar'});
  if(url.pathname.endsWith('/receive_employee_receivable_payment')){employeeWrites++;return json({success:false});}
  if(url.pathname.endsWith('/get_bank_reconciliation')) return json({success:true,header:mockHeader,statement_lines:[{id:'line-1',statement_date:'2026-12-01',description:'Fixture line',reference:'CI',amount:10,matched_journal_entry_id:null}],book_candidates:[]});
  return json([]);
 });
 await page.goto('/#/login');
 await page.locator('#login-username').fill('scope-fixture');
 await page.locator('#login-pin').fill('1234');
 await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
 await expect(page).toHaveURL(/#\/dashboard$/);
 return {accountReads,overviewReads,reconciliationReads,openingReads,openingWrites:()=>openingWrites,employeeCalls,employeeWrites:()=>employeeWrites,readyEmployeeBalance:()=>{employeeBalanceReady=true;},readyEmployeeStatement:()=>{employeeStatementReady=true;}};
}
test('reconciliation-only user reaches the finance center without exposing other financial screens',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const {overviewReads,reconciliationReads}=await fixture(page,'owner',['dashboard.view','accounting.reconciliation.view']);
 await page.goto('/#/finance');
 const nav=page.getByTestId('finance-center-navigation');
 await expect(nav).toBeVisible();
 await expect(nav.locator('a')).toHaveCount(1);
 await expect(nav.getByTestId('finance-center-reconciliation')).toBeVisible();
 await expect(page.getByTestId('reconciliation-page')).toBeVisible();
 await expect.poll(()=>reconciliationReads.length).toBeGreaterThan(0);
 await expect(nav.getByTestId('finance-center-collections')).toHaveCount(0);
 await expect(nav.getByTestId('finance-center-treasury')).toHaveCount(0);
 expect(overviewReads).toHaveLength(0);
 await page.goto('/#/treasury');
 await expect(page.getByTestId('treasury-page')).toHaveCount(0);
 expect(overviewReads).toHaveLength(0);
});
test('finance center preserves distinct authorized treasury, reconciliation, AR and AP shortcuts',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 await fixture(page,'owner');
 await page.goto('/#/finance');
 const nav=page.getByTestId('finance-center-navigation');
 for(const id of ['treasury','accounts','journal','collections','supplier-payments','reconciliation']) {
   await expect(nav.getByTestId('finance-center-'+id)).toBeVisible();
 }
 await expect(nav.getByTestId('finance-center-collections')).toHaveAttribute('href', /page=/);
 await expect(nav.getByTestId('finance-center-supplier-payments')).toHaveAttribute('href', /view=ap/);
});

test('opening-balance viewer can reach only its finance destination and cannot post',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const {openingReads,openingWrites}=await fixture(page,'owner',['dashboard.view','accounting.opening_balances.view']);
 await page.goto('/#/finance');
 const nav=page.getByTestId('finance-center-navigation');
 await expect(nav).toBeVisible();
 await expect(nav.locator('a')).toHaveCount(1);
 await expect(nav.getByTestId('finance-center-opening-balances')).toBeVisible();
 await page.goto('/#/opening-balances');
 const pageSurface=page.getByTestId('opening-balances-page');
 await expect(pageSurface).toBeVisible();
 await expect(pageSurface.getByTestId('opening-balances-values')).toBeVisible();
 await expect.poll(()=>openingReads.includes(primary)).toBeTruthy();
 await expect(pageSurface.getByRole('button',{name:'Post Opening Balances'})).toHaveCount(0);
 expect(openingWrites()).toBe(0);
 await page.goto('/#/accounts');
 await expect(page).toHaveURL(/#\/dashboard$/);
 await expect(page.getByTestId('accounts-page')).toHaveCount(0);
});
test('legacy accounts grants alone do not expose the opening balance route',async({page})=>{
 const {openingReads,openingWrites}=await fixture(page,'owner',['dashboard.view','accounts.view','accounts.manage']);
 await page.goto('/#/finance');
 await expect(page.getByTestId('finance-center-opening-balances')).toHaveCount(0);
 await page.goto('/#/opening-balances');
 await expect(page).toHaveURL(/#\/dashboard$/);
 await expect(page.getByTestId('opening-balances-page')).toHaveCount(0);
 expect(openingReads).toHaveLength(0);
 expect(openingWrites()).toBe(0);
});


test('employee receivables distinguish a missing balance and malformed statement from verified data',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const f=await fixture(page,'owner',['dashboard.view','accounts.view','customers.view']);
 await page.goto('/#/employee-receivables');
 const surface=page.getByTestId('employee-receivables-page');
 await expect(surface).toBeVisible();
 const branch=surface.getByRole('combobox',{name:'Branch',exact:true});
 if(await branch.count())await branch.selectOption(primary);
 await expect(surface.getByRole('alert')).toContainText('Employee receivables unavailable');
 await expect(surface.getByText('Fixture employee',{exact:true})).toHaveCount(0);
 await expect(page.getByRole('group',{name:'Page tools'}).getByText('—',{exact:true})).toBeVisible();
 f.readyEmployeeBalance();
 await surface.getByRole('button',{name:'Retry',exact:true}).click();
 await expect(surface.getByRole('button',{name:/Fixture employee/})).toBeVisible();
 await expect(surface.getByRole('alert')).toHaveCount(0);
 await surface.getByRole('button',{name:'Statement',exact:true}).click();
 const detail=page.getByTestId('employee-receivable-detail-page');
 await expect(detail.getByRole('alert')).toContainText('Verified statement unavailable');
 await expect(detail.getByText('Approved opening balance',{exact:true})).toHaveCount(0);
 f.readyEmployeeStatement();
 await detail.getByRole('button',{name:'Retry',exact:true}).click();
 await expect(detail.getByText('Approved opening balance',{exact:true}).filter({visible:true})).toBeVisible();
 expect(f.employeeCalls.every(id=>id===primary)).toBeTruthy();
 expect(f.employeeCalls.length).toBeGreaterThanOrEqual(3);
 expect(f.employeeWrites()).toBe(0);
});
