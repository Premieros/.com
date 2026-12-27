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
 const purchaseOptionReads:{table:string;filter:string|null}[]=[];
 let purchaseWrites=0;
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
  if (/\/(suppliers|warehouses|products|raw_materials)$/.test(url.pathname)) {
   const table=url.pathname.split('/').pop()!;
   const filter=url.searchParams.get('branch_id');
   if (!['GET','HEAD'].includes(route.request().method())) { purchaseWrites++; return route.abort(); }
   purchaseOptionReads.push({table,filter});
   const target=filter==='eq.'+assigned?assigned:primary;
   const prefix=target===assigned?'Assigned':'Primary';
   return json([{id:target+'-'+table,branch_id:target,name:prefix+' '+table,is_active:true,unit_id:'fixture-unit',unit:{name:'KG',symbol:'kg'}}]);
  }
  if(url.pathname.endsWith('/measurement_units'))return json([{id:'fixture-unit',name:'KG',symbol:'kg',is_active:true}]);
  if(/\/(?:purchases|rpc\/.*(?:purchase|document_number))$/.test(url.pathname)&&!['GET','HEAD'].includes(route.request().method())){purchaseWrites++;return route.abort();}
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
  if(url.pathname.endsWith('/get_bank_reconciliation')) return json({success:true,header:mockHeader,statement_lines:[{id:'line-1',statement_date:'2026-12-01',description:'Fixture line',reference:'CI',amount:10,matched_journal_entry_id:null}],book_candidates:[]});
  return json([]);
 });
 await page.goto('/#/login');
 await page.locator('#login-username').fill('scope-fixture');
 await page.locator('#login-pin').fill('1234');
 await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
 await expect(page).toHaveURL(/#\/dashboard$/);
 return {accountReads,overviewReads,reconciliationReads,purchaseOptionReads,purchaseWrites:()=>purchaseWrites};
}
test('ordinary permission holder uses shared single-branch treasury selector and aggregate narrowing, then reconciliation',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const {accountReads,overviewReads,reconciliationReads}=await fixture(page,'owner');
 await page.goto('/#/treasury');
 const selector=page.getByTestId('treasury-branch-panel').locator('select');
 await expect(selector).toHaveCount(0);
 await expect(page.getByTestId('treasury-active-branch')).toContainText('Primary Branch');
 await expect.poll(()=>overviewReads.includes(primary)).toBeTruthy();
 overviewReads.length=0;
 await page.getByTestId('branch-scope-indicator').click();
 await page.getByTestId('branch-scope-option-'+assigned).click();
 await expect(page.getByTestId('treasury-active-branch')).toContainText('Explicitly Assigned Branch');
 await expect(selector).toHaveCount(0);
 await expect.poll(()=>overviewReads.includes(assigned)).toBeTruthy();
 expect(overviewReads.every(id=>id===assigned)).toBeTruthy();

 // When several branches are deliberately included, retain the local
 // narrowing control and demonstrate both scopes actually load.
 overviewReads.length=0;
 await page.getByTestId('branch-scope-indicator').click();
 await page.getByTestId('all-branches-option').click();
 await expect(selector).toBeVisible();
 await expect(selector.locator('option')).toHaveCount(3);
 await expect.poll(()=>overviewReads.includes(primary)&&overviewReads.includes(assigned)).toBeTruthy();
 await page.getByTestId('branch-scope-indicator').click();
 overviewReads.length=0;
 await selector.selectOption(assigned);
 await expect(selector).toHaveCount(0);
 await expect(page.getByTestId('treasury-active-branch')).toContainText('Explicitly Assigned Branch');
 await expect.poll(()=>overviewReads.includes(assigned)).toBeTruthy();
 expect(overviewReads.every(id=>id===assigned)).toBeTruthy();
 await page.goto('/#/reconciliation');
 const recon=page.getByTestId('reconciliation-branch-panel').locator('select');
 await expect(recon).toHaveValue(assigned);
 await expect(recon.locator('option')).toHaveCount(3);
 await expect.poll(()=>accountReads.includes('eq.'+assigned)).toBeTruthy();
 await expect.poll(()=>reconciliationReads.some(v=>v.includes(assigned))).toBeTruthy();
 accountReads.length=0;
 await recon.selectOption(primary);
 await expect(recon).toHaveValue(primary);
 await expect.poll(()=>accountReads.includes('eq.'+primary)).toBeTruthy();
 expect(accountReads.every(id=>id==='eq.'+primary)).toBeTruthy();
});


test('reconciliation view is independent of accounts view and shows no mutation controls',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const {reconciliationReads}=await fixture(page,'owner',['dashboard.view','accounting.reconciliation.view']);
 await page.goto('/#/reconciliation');
 await expect(page.getByTestId('reconciliation-page')).toBeVisible();
 await expect.poll(()=>reconciliationReads.length).toBeGreaterThan(0);
 await expect(page.getByTestId('reconciliation-page').getByRole('button',{name:'Reconciliation',exact:true})).toHaveCount(0);
 await page.getByTestId('reconciliation-table-panel').getByRole('button',{name:'View',exact:true}).click();
 const dialog=page.getByRole('dialog');
 await expect(dialog.getByText('Fixture line')).toBeVisible();
 await expect(dialog.getByRole('button',{name:/add statement line|complete/i})).toHaveCount(0);
 await expect(dialog.locator('select')).toHaveCount(0);
});

test('accounts view alone cannot load bank reconciliation data',async({page})=>{
 const {reconciliationReads}=await fixture(page,'owner',['dashboard.view','accounts.view']);
 await page.goto('/#/reconciliation');
 await expect(page.getByTestId('reconciliation-page')).toHaveCount(0);
 expect(reconciliationReads).toHaveLength(0);
});

test('treasury deposit and withdrawal are independent actions for an ordinary role', async ({page}) => {
 await page.setViewportSize({width:1440,height:900});
 await fixture(page,'owner',['dashboard.view','accounts.view','accounting.treasury.deposit']);
 await page.goto('/#/treasury');
 const surface=page.getByTestId('treasury-page');
 await expect(surface).toBeVisible();
 await expect(page.getByRole('button',{name:'Deposit',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:/^(withdrawal|withdraw|transfer)$/i})).toHaveCount(0);
 await page.getByRole('button',{name:'Deposit',exact:true}).click();
 await expect(page.getByRole('dialog')).toBeVisible();
 await page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true}).click();
 await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('old chart management does not expose treasury deposit or withdrawal', async ({page}) => {
 await fixture(page,'owner',['dashboard.view','accounts.view','accounts.manage']);
 await page.goto('/#/treasury');
 const surface=page.getByTestId('treasury-page');
 await expect(surface).toBeVisible();
 await expect(page.getByRole('button',{name:/^(deposit|withdrawal|withdraw|transfer)$/i})).toHaveCount(0);
});

test('withdraw-only treasury role cannot deposit or transfer', async ({page})=>{
 await page.setViewportSize({width:1440,height:900});
 await fixture(page,'owner',['dashboard.view','accounts.view','accounting.treasury.withdraw']);
 await page.goto('/#/treasury');
 await expect(page.getByTestId('treasury-page')).toBeVisible();
 await expect(page.getByRole('button',{name:'Withdrawal',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:/^(deposit|transfer)$/i})).toHaveCount(0);
 await page.getByRole('button',{name:'Withdrawal',exact:true}).click();
 await expect(page.getByRole('dialog')).toBeVisible();
 await page.getByRole('dialog').getByRole('button',{name:'Cancel',exact:true}).click();
 await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('purchase creation uses one selected branch and reloads exact metadata for an aggregate branch choice',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const {purchaseOptionReads,purchaseWrites}=await fixture(page,'owner');
 await page.goto('/#/purchases?new=1');
 const dialog=page.getByRole('dialog');
 await expect(dialog).toBeVisible();
 await expect(dialog.getByTestId('purchase-active-branch')).toContainText('Primary Branch');
 await expect(dialog.getByRole('combobox',{name:/^Supplier(?:\s*\*)?$/})).toHaveValue(primary+'-suppliers');
 await expect(dialog.getByRole('combobox',{name:'Product 1',exact:true}).locator('option').last()).toHaveText('Primary products');
 await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
 await page.getByTestId('branch-scope-indicator').click();
 await page.getByTestId('all-branches-option').click();
 await page.getByTestId('branch-scope-indicator').click();
 await page.goto('/#/purchases?new=1');
 await expect(dialog).toBeVisible();
 const branch=dialog.getByRole('combobox',{name:'Branch',exact:true});
 await expect(branch).toHaveValue(primary);
 await expect(branch.locator('option')).toHaveCount(3);
 purchaseOptionReads.length=0;
 await branch.selectOption(assigned);
 await expect(dialog.getByRole('combobox',{name:/^Supplier(?:\s*\*)?$/}).locator('option').last()).toHaveText('Assigned suppliers');
 await expect(dialog.getByRole('combobox',{name:'Warehouse',exact:true}).locator('option').last()).toHaveText('Assigned warehouses');
 const product=dialog.getByRole('combobox',{name:'Product 1',exact:true});
 await expect(product.locator('option').last()).toHaveText('Assigned products');
 await expect(product.locator('option')).toHaveCount(2);
 expect(purchaseOptionReads.filter(r=>['suppliers','warehouses','products','raw_materials'].includes(r.table)).every(r=>r.filter==='eq.'+assigned)).toBeTruthy();
 expect(new Set(purchaseOptionReads.map(r=>r.table)).size).toBe(4);
 await product.selectOption(assigned+'-products');
 await expect(branch).toBeDisabled();
 await dialog.getByLabel('Quantity 1',{exact:true}).fill('8');
 await expect(product).toHaveValue(assigned+'-products');
 await expect(dialog.getByLabel('Quantity 1',{exact:true})).toHaveValue('8');
 await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
 expect(purchaseWrites()).toBe(0);
});
