import { expect, test, type Page } from '@playwright/test';
import { APP_ROUTES } from '../../src/core/navigation/routes';

const previewDir = process.env.PREMIER_BACKOFFICE_PREVIEW_DIR;
const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const uid = '00000000-0000-4000-8000-000000009001';
const branch = '00000000-0000-4000-8000-000000009002';
const customer = '00000000-0000-4000-8000-000000009003';
const supplier = '00000000-0000-4000-8000-000000009004';
const account = '00000000-0000-4000-8000-000000009005';
const journal = '00000000-0000-4000-8000-000000009006';
const now = new Date().toISOString();
const arParty = { customer_id: customer, name: 'Fixture Customer', phone: '01000000001', open_amount: 275, bucket_0_30: 125, bucket_31_60: 100, bucket_61_90: 50, bucket_90_plus: 0 };
const apParty = { supplier_id: supplier, name: 'Fixture Supplier', phone: '01000000002', open_amount: 180, bucket_0_30: 80, bucket_31_60: 100, bucket_61_90: 0, bucket_90_plus: 0 };

async function fixture(page: Page, lang: 'ar' | 'en', theme: 'dark' | 'light', profile: 'default' | 'tourism' | 'restaurant' = 'default', treasury = false) {
  const email = 'backoffice-fixture@example.test';
  const user = { id: uid, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
  const encode = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = { access_token: [encode({ alg:'none', typ:'JWT' }), encode({ ...user, sub:uid, exp }), 'mock-backoffice-signature'].join('.'), refresh_token:'mock-refresh', expires_at:exp, expires_in:3600, token_type:'bearer', user };
  const writes: string[] = [];
  const journalReads: Record<string,unknown>[] = [];
  await page.addInitScript(({lang,theme}) => {
    localStorage.setItem('pos_lang',lang); localStorage.setItem('pos_lang_preference_locked','1');
    localStorage.setItem('pos_theme',theme); localStorage.setItem('pos_theme_preference_locked','1');
  }, {lang,theme});
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, ws => ws.onMessage(() => {}));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (['127.0.0.1','localhost'].includes(url.hostname)) return route.continue();
    if (url.origin !== project) return route.fulfill({status:200,contentType: route.request().resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
    const json = (value: unknown) => route.fulfill({json:value});
    const rows = (value: object[]) => route.fulfill({json:value,headers:{'content-range':value.length ? `0-${value.length-1}/${value.length}` : '*/0'}});
    const name=url.pathname.split('/').pop();
    if (name==='token') return json(session);
    if (url.pathname.endsWith('/auth/v1/user')) return json(user);
    if (name==='get_login_email') return json({success:true,email});
    if (name==='record_login_success') return json({success:true});
    if (url.pathname.includes('/rest/v1/') && !url.pathname.includes('/rpc/') && !['GET','HEAD'].includes(route.request().method())) {
      writes.push(url.pathname); return route.fulfill({status:403,json:{message:'No test writes permitted'}});
    }
    if (name==='users') return rows([{id:uid,email,full_name:'Fixture Manager',role:'super_admin',is_active:true,branch_id:branch,username:'fixture-manager',created_at:now}]);
    if (name==='branches') return rows([{id:branch,name:'Fixture Branch',name_en:'Fixture Branch',is_active:true,created_at:now,...(profile!=='default'?{organization_id:branch}:{})}]);
    if (profile!=='default' && name==='get_branch_business_runtime') return json({name:'Fixture Organization',business_type:profile,business_profile:null});
    if (profile==='tourism' && name==='business_records') return rows([{id:'fixture-record',organization_id:branch,branch_id:branch,record_type:'booking',title:'Fixture Booking',status:'open',amount:600,currency:'EGP',created_at:now}]);
    if (name==='customers') return rows([{id:customer,name:arParty.name,phone:arParty.phone,branch_id:branch,balance:275,customer_type:'customer',created_at:now}]);
    if (name==='suppliers') return rows([{id:supplier,name:apParty.name,phone:apParty.phone,branch_id:branch,balance:180,created_at:now}]);
    if (name==='chart_of_accounts') return rows([{id:account,branch_id:branch,code:'1001',name:'Fixture Cash',name_en:'Fixture Cash',account_type:'asset',is_active:true,is_system:false,created_at:now}]);
    if (name==='premier_mcp_connections') return json({success:true,connections:[],activity:[]});
    if (name==='list_modifier_groups_admin') return json({success:true,groups:[]});
    if (treasury && name==='get_accessible_treasury_accounts') return json([
      {id:account,branch_id:branch,branch_name:'Fixture Branch',scope:'branch',kind:'branch_cash',account_type:'cash',account_name:'Fixture Cash',code:'1001',opening_balance:100,balance:250},
      {id:supplier,branch_id:branch,branch_name:'Fixture Branch',scope:'branch',kind:'bank',account_type:'bank',account_name:'Fixture Bank',code:'1002',opening_balance:200,balance:450},
    ]);
    if (treasury && name==='get_branch_treasury_day_close_reconciliation') return json({success:true,rows:Array.from({length:12},(_,i)=>({
      daily_close_id:`close-${i}`,business_date:`2026-12-${String(21-i).padStart(2,'0')}`,closed_at:`2026-12-${String(21-i).padStart(2,'0')}T22:00:00Z`,is_latest:i===0,
      cash_sales:80,bank_sales:20,credit_sales:0,net_sales:100,expenses:10,cash_purchases:5,total_balance_after_close:700-i*50,movement_details:[],
    }))});
    if (treasury && name==='treasury_transactions') return rows(Array.from({length:20},(_,i)=>({
      id:`00000000-0000-4000-8000-${String(9500+i).padStart(12,'0')}`,branch_id:branch,transaction_type:'deposit',amount:10+i,created_at:now,
      reference_number:`TX-SCROLL-${String(i+1).padStart(2,'0')}`,from_account_id:null,to_account_id:account,to_account:{account_name:'Fixture Cash'},created_by:null,
    })));
    if (name==='get_trial_balance') return json([{code:'1001',balance:1234,debit:1234,credit:0}]);
    if (name==='get_ar_aging') return json([arParty]);
    if (name==='get_ap_aging') return json([apParty]);
    if (name==='get_journals') {
      const body = route.request().postDataJSON() as Record<string,unknown>; journalReads.push(body);
      return json([{id:journal,entry_number:'FIX-J-01',entry_date:now,description:'Fixture balanced posting',reference_type:'manual',debit_total:88,credit_total:88,lines:[]}]);
    }
    if (name==='journal_entries') return json({posting_status:'POSTED',reversal_of:null});
    if (url.pathname.includes('/rpc/') && /(?:^post_|^reverse_|^process_|^receive_|^set_|^complete_|^delete_|^guard_payment)/.test(name??'')) {
      writes.push(url.pathname); return route.fulfill({status:403,json:{message:'No test writes permitted'}});
    }
    return rows([]);
  });
  await page.goto('/#/login');
  await page.locator('#login-username').fill('fixture-manager');
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  return {writes,journalReads};
}

test('customer supplier and accounts tables preserve cards, row and search actions',async({page}, info)=>{
  await page.setViewportSize({width:1440,height:900});
  const {writes}=await fixture(page,'en','light');
  await page.goto('/#/customers');
  await expect(page.getByRole('heading',{name:arParty.name})).toBeVisible();
  await page.getByTitle('Table view').click();
  const customerTable=page.getByTestId('customers-table-panel').getByTestId('premier-ant-table');
  await expect(customerTable).toContainText(arParty.name);
  await customerTable.getByText(arParty.name,{exact:true}).click();
  await expect(page.getByTestId('customer-detail-statement')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByTitle('Compact list').click();
  await expect(page.getByTestId('customers-table-panel')).toContainText(arParty.name);
  await page.getByTitle('Cards view').click();
  await expect(page.getByRole('heading',{name:arParty.name})).toBeVisible();
  await page.goto('/#/suppliers');
  await page.getByTitle('Table view').click();
  await expect(page.getByTestId('suppliers-table-panel').getByTestId('premier-ant-table')).toContainText(apParty.name);
  await page.getByTitle('Cards view').click();
  await expect(page.getByTestId('suppliers-table-panel')).toContainText(apParty.name);
  await page.goto('/#/accounts');
  const accounts=page.getByTestId('accounts-table-panel');
  const accountTable=accounts.getByTestId('premier-ant-table');
  await expect(accountTable).toContainText('Fixture Cash');
  await expect(accountTable).toContainText('1001');
  await accountTable.getByRole('button',{name:'Edit',exact:true}).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByTestId('accounts-search').fill('not-matching');
  await expect(accountTable.getByText('Fixture Cash',{exact:true})).toHaveCount(0);
  await page.getByTestId('accounts-search').fill('1001');
  await expect(accountTable).toContainText('Fixture Cash');
  const sidebar = page.getByTestId('app-sidebar');
  await expect(sidebar).toHaveAttribute('data-desktop-collapsed', 'false');
  await sidebar.getByTestId('desktop-sidebar-toggle').click();
  await expect(sidebar).toHaveAttribute('data-desktop-collapsed', 'true');
  await expect.poll(async()=> (await page.getByTestId('design-content-surface').boundingBox())!.width).toBeGreaterThan(1296);
  await info.attach('accounts-wide',{body:await page.screenshot({animations:'disabled',...(previewDir?{path:previewDir+'/Accounts.png'}:{})}),contentType:'image/png'});
  expect(writes).toEqual([]);
});

test('collection and supplier aging preserve amounts, tabs and real row actions without posting',async({page},info)=>{
  await page.setViewportSize({width:1440,height:900});
  const {writes}=await fixture(page,'ar','light');
  await page.goto('/#/payments');
  const ar=page.getByTestId('payments-ar-aging-panel').getByTestId('premier-ant-table');
  await expect(ar).toContainText(arParty.name);
  await expect(ar).toContainText('275');
  await expect(ar).toContainText('125');
  await expect(ar.getByRole('button',{name:/تحصيل/})).toBeVisible();
  await page.getByTestId('payments-search').fill('missing');
  await expect(ar.getByText(arParty.name,{exact:true})).toHaveCount(0);
  await page.getByTestId('payments-search').fill('Fixture');
  await expect(ar).toContainText(arParty.name);
  await page.getByRole('button',{name:/سندات الدفع للموردين/}).click();
  const ap=page.getByTestId('payments-ap-aging-panel').getByTestId('premier-ant-table');
  await expect(ap).toContainText(apParty.name);
  await expect(ap).toContainText('180.00');
  await expect(ap).toContainText('0.00');
  await expect(page.getByRole('button',{name:'سندات الدفع للموردين'})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByTestId('payments-ap-table-panel')).toBeVisible();
  await info.attach('payments-wide',{body:await page.screenshot({animations:'disabled',...(previewDir?{path:previewDir+'/Payments.png'}:{})}),contentType:'image/png'});
  await page.setViewportSize({width:390,height:844});
  await expect(ap).toBeHidden();
  await expect(page.getByTestId('payments-ap-aging-panel')).toContainText(apParty.name);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  await info.attach('payments-mobile',{body:await page.screenshot({animations:'disabled',...(previewDir?{path:previewDir+'/Payments-mobile.png'}:{})}),contentType:'image/png'});
  expect(writes).toEqual([]);
});

test('journal keeps original full screen register and normal view, including scoped read and equal totals',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const {writes,journalReads}=await fixture(page,'en','light');
 await page.goto('/#/journal');
 const fullscreen=page.getByTestId('journal-expanded-workspace');
 await expect(fullscreen).toHaveCount(0);
 await expect(page.getByTestId('app-header')).toBeVisible();
 await expect(page.getByTestId('journal-table-panel')).toContainText('FIX-J-01');
 await page.getByRole('button',{name:'Expand table',exact:true}).click();
 await expect(fullscreen).toContainText('FIX-J-01');
 await expect(fullscreen.getByTestId('premier-ant-table')).toHaveCount(0);
 await fullscreen.getByRole('button',{name:/Exit|Close|Collapse|Normal/i}).click();
 const normal=page.getByTestId('journal-table-panel').getByTestId('premier-ant-table');
 await expect(normal).toContainText('FIX-J-01');
 await expect(normal).toContainText('88');
 await expect.poll(()=>journalReads.some(x=>x.p_branch_id===branch)).toBe(true);
 expect(writes).toEqual([]);
});

test('reviewed administration and financial routes retain their surfaces in RTL desktop and mobile',async({page})=>{
  await page.setViewportSize({width:1280,height:820});
  const {writes}=await fixture(page,'ar','dark');
  const routes=[
    [APP_ROUTES.treasury,'treasury-page'],[APP_ROUTES.reconciliation,'reconciliation-page'],
    [APP_ROUTES.expenses,'expenses-page'],[APP_ROUTES.shifts,'shifts-page'],
    [APP_ROUTES.branches,'branches-page'],[APP_ROUTES.users,'users-page'],
    [APP_ROUTES.auditLog,'audit-log-page'],
    [APP_ROUTES.openingBalances,'opening-balances-page'],[APP_ROUTES.employeeReceivables,'employee-receivables-page'],
  ];
  for(const [route,id] of routes){
    await page.goto('/#'+route);
    const surface=page.getByTestId(id);
    await expect(surface).toBeVisible();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-premier-fluid-workspace','true');
    await expect(page.locator('html')).toHaveAttribute('dir','rtl');
    await page.setViewportSize({width:390,height:844});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    await expect(surface).toBeVisible();
    await page.setViewportSize({width:1280,height:820});
  }
  await page.goto('/#/business-records');
  await expect(page).toHaveURL(/#\/dashboard$/);
  await expect(page.getByTestId('business-records-page')).toHaveCount(0);
  await expect(page.getByTestId('app-shell')).not.toHaveAttribute('data-premier-fluid-workspace','true');
  await expect(page.getByTestId('workspace-section-navigation')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('business records remain restricted to supported profiles and present the actual authorized record',async({page})=>{
  await page.setViewportSize({width:1280,height:820});
  const {writes}=await fixture(page,'en','light','tourism');
  await page.goto('/#/business-records');
  await expect(page.getByTestId('business-records-page').getByTestId('premier-ant-table')).toContainText('Fixture Booking');
  await expect(page.getByRole('button',{name:'Add record'})).toBeVisible();
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByTestId('business-records-page')).toContainText('Fixture Booking');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  expect(writes).toEqual([]);
});

test('failed aging read never presents a zero financial summary',async({page})=>{
  await page.setViewportSize({width:1280,height:820});
  await fixture(page,'en','light');
  await page.route('**/rest/v1/rpc/get_ap_aging', route=>route.fulfill({status:503,json:{message:'Synthetic unavailable read'}}));
  await page.goto('/#/payments?view=ap');
  await expect(page.getByText('Could not load outstanding balances',{exact:true})).toBeVisible();
  const kpis=page.getByTestId('payments-page').locator('.premier-stat-card');
  await expect(kpis).toHaveCount(4);
  for(const card of await kpis.all()) await expect(card.locator('div').last()).toContainText('—');
});


test('centers have one navigation row and formerly blank destinations open real, authorized pages',async({page},info)=>{
  await page.setViewportSize({width:1440,height:900});
  const {writes}=await fixture(page,'ar','light');
  await page.goto('/#/inventory-center');
  const stockNav=page.getByTestId('inventory-center-navigation');
  await expect(stockNav).toBeVisible();
  await expect(page.getByTestId('workspace-section-navigation')).toHaveCount(0);
  await expect(page.getByTestId('stock-health-page')).toBeVisible();
  await expect(page.locator('.premier-center-content')).toHaveAttribute('data-premier-fluid-workspace','true');
  await expect(stockNav.getByTestId('inventory-center-health')).toHaveAttribute('aria-current','page');
  await stockNav.getByTestId('inventory-center-warehouses').click();
  await expect(page.getByTestId('warehouses-page')).toBeVisible();
  await expect(stockNav.getByTestId('inventory-center-warehouses')).toHaveAttribute('aria-current','page');
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  await expect(stockNav.getByTestId('inventory-center-warehouses')).toBeInViewport();
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/#/administration');
  const admin=page.getByTestId('admin-center-navigation');
  await expect(admin).toBeVisible();
  await expect(page.getByTestId('workspace-section-navigation')).toHaveCount(0);
  await admin.getByTestId('admin-center-integrations').click();
  await expect(page.getByTestId('integrations-hub')).toBeVisible();
  await expect(admin.getByTestId('admin-center-integrations')).toHaveAttribute('aria-current','page');
  const clearance = page.getByTestId('integration-zatca-clearance');
  await expect(clearance.getByText('الفاتورة الضريبية القياسية — Clearance',{exact:true})).toHaveCSS('white-space','normal');
  await clearance.click();
  await expect(page.getByTestId('app-detail-zatca-clearance')).toContainText('غير متصل بمزوّد الخدمة');
  await page.getByRole('button',{name:'كل التطبيقات'}).click();
  await expect(clearance).toBeVisible();
  await info.attach('administration-center',{body:await page.screenshot({animations:'disabled',...(previewDir?{path:previewDir+'/Administration-center.png'}:{})}),contentType:'image/png'});
  await page.goto('/#/people');
  await expect(page.getByTestId('people-center-navigation')).toBeVisible();
  await expect(page.getByTestId('customers-page')).toBeVisible();
  await page.goto('/#/finance');
  await expect(page.getByTestId('finance-center-navigation')).toBeVisible();
  await page.getByTestId('finance-center-collections').click();
  await expect(page.getByTestId('payments-ar-aging-panel')).toContainText(arParty.name);
  expect(writes).toEqual([]);
});

test('specialized report, permissions, health, integrations and import/export views use content-first layout',async({page})=>{
  await page.setViewportSize({width:1280,height:820});
  const {writes}=await fixture(page,'ar','dark','restaurant');
  const routes=[
    [APP_ROUTES.costingCenter,'costing-center-page'], [APP_ROUTES.inventory,'inventory-page'],
    [APP_ROUTES.productModifiers,'product-modifiers-page'],[APP_ROUTES.productModifierOptions,'product-modifier-options-page'],[APP_ROUTES.products+'/setup','product-setup-wizard-page'],
    [APP_ROUTES.approvals,'approval-center-page'],[APP_ROUTES.permissions,'permissions-contract-workspace'],
    [APP_ROUTES.systemHealth,'system-health-page'],[APP_ROUTES.importExport,'import-export-center'],
    [APP_ROUTES.integrations,'integrations-hub'],[APP_ROUTES.aiConnections,'ai-connections-page'],
    [APP_ROUTES.orderHours,'order-hours-page'],[APP_ROUTES.consumptionReport,'consumption-report-workspace'],
    [APP_ROUTES.monthReview,'month-close-review-page'],[APP_ROUTES.periodDocuments,'period-close-documents'],
  ];
  for(const [route,id] of routes){
    await page.goto('/#'+route);
    const pageRoot=page.getByTestId(id);
    await expect(pageRoot,route).toBeVisible();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-premier-fluid-workspace','true');
    await page.setViewportSize({width:390,height:844});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth),{message:'Viewport overflow: '+route}).toBe(390);
    await expect(pageRoot).toBeVisible();
    await page.setViewportSize({width:1280,height:820});
  }
  expect(writes).toEqual([]);
});


for (const mode of [{lang:'en',width:1280,height:650},{lang:'ar',width:390,height:640}] as const) {
  test(`treasury stacked tables show every loaded row and scroll with the page (${mode.lang})`,async({page})=>{
    await page.setViewportSize({width:mode.width,height:mode.height});
    const {writes}=await fixture(page,mode.lang,'light','default',true);
    await page.goto('/#/treasury');
    const balances=page.getByTestId('treasury-balances-panel');
    const daily=page.getByTestId('treasury-day-close-reconciliation-panel');
    const movements=page.getByTestId('treasury-transactions-panel');
    await expect(balances.getByText('Fixture Bank',{exact:true}).filter({visible:true})).toBeVisible();
    await expect(daily.getByText('2026-12-10',{exact:true}).filter({visible:true})).toBeVisible();
    await expect(movements.getByText('TX-SCROLL-20',{exact:true}).filter({visible:true})).toBeVisible();
    if(mode.width>=640) {
      const table=movements.getByTestId('data-table-scroll');
      await expect(movements.getByTestId('premier-ant-table')).toBeVisible();
      await expect(table.locator('tbody tr[data-row-key]')).toHaveCount(20);
      await expect.poll(()=>table.evaluate(el=>el.scrollHeight-el.clientHeight)).toBeLessThan(3);
      await expect.poll(()=>table.evaluate(el=>el.clientHeight)).toBeGreaterThan(400);
    }
    for(const panel of [balances,daily,movements]) await expect(panel.locator('[data-table-viewport]')).toHaveCount(0);
    const first=movements.getByText('TX-SCROLL-10',{exact:true}).filter({visible:true});
    await first.evaluate(el=>el.scrollIntoView({block:'center',inline:'nearest'}));
    const box=(await first.boundingBox())!;
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    const before=await page.evaluate(()=>window.scrollY);
    await page.mouse.wheel(0,-220);
    await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeLessThan(before);
    // Start a separate wheel gesture after Chromium's wheel transaction ends,
    // and re-center the same row so it cannot be obscured by the fixed header.
    await page.waitForTimeout(400);
    await first.evaluate(el=>el.scrollIntoView({block:'center',inline:'nearest'}));
    const downBox=(await first.boundingBox())!;
    await page.mouse.move(downBox.x+downBox.width/2,downBox.y+downBox.height/2);
    const beforeDown=await page.evaluate(()=>window.scrollY);
    await page.mouse.wheel(0,240);
    await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeGreaterThan(beforeDown);
    expect(writes).toEqual([]);
  });
}

test('Arabic account review uses active organization and readable bounded candidate list',async({page})=>{
  await page.setViewportSize({width:1280,height:900});
  const {writes}=await fixture(page,'ar','light','restaurant');
  const orgRequests:unknown[]=[];
  await page.route('**/rpc/*organization_account_sync*',async route=>{writes.push(route.request().url());return route.fulfill({status:403,json:{message:'No writes in layout test'}});});
  await page.route('**/rpc/get_organization_account_sync_workbench_v2',async route=>{
    const args=route.request().postDataJSON() as {p_organization_id:string|null,p_limit:number};
    orgRequests.push(args.p_organization_id);
    const source=(code:string)=>({code,name:`حساب تجريبي ${code}`,name_en:`Demo ${code}`,account_type:'asset',is_system:true,is_active:true});
    const candidates=Array.from({length:23},(_,i)=>({branch_account_id:`synthetic-${i}`,branch_id:branch,branch_name:'فرع تجريبي',organization_id:branch,organization_name:'مؤسسة تجريبية',code:String(1000+i),mapping_status:'UNMAPPED_BRANCH_ACCOUNT',plan_status:'READY',operation:'LINK_NEW',source:source(String(1000+i)),master:null}));
    return route.fulfill({json:{success:true,organizations:[{id:branch,name:'مؤسسة تجريبية'}],requests:[],candidates,can_review:true,shadow_only:true}});
  });
  await page.goto('/#/accounts');
  await page.getByTestId('organization-account-sync-toggle').click();
  const panel=page.getByTestId('organization-account-sync-workbench');
  await expect(panel.getByTestId('coa-loaded-count')).toHaveText('23 من 23 نتيجة محمّلة');
  expect(orgRequests.length).toBeGreaterThan(0);
  expect(orgRequests.every(value=>value===branch)).toBe(true);
  await expect(panel.getByText('غير مربوط بدليل المؤسسة',{exact:true})).toHaveCount(20);
  await expect(panel.getByText('UNMAPPED_BRANCH_ACCOUNT',{exact:true})).toHaveCount(0);
  await panel.getByTestId('coa-candidate-pagination').getByRole('button',{name:'التالي'}).click();
  await expect(panel.getByText('جاهز للتقديم للموافقة',{exact:true})).toHaveCount(3);
  await panel.getByRole('searchbox',{name:'بحث في الحسابات'}).fill('1022');
  await expect(panel.getByText('غير مربوط بدليل المؤسسة',{exact:true})).toHaveCount(1);
  await panel.getByRole('button',{name:'عرض الفروق'}).click();
  await expect(panel.getByRole('button',{name:'إرسال للموافقة'})).toBeDisabled();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(writes).toEqual([]);
  await page.screenshot({path:'/tmp/premier-account-review-ar.png',animations:'disabled'});
});

for (const lang of ['ar','en'] as const) {
  test(`shared frame is stable across routes in ${lang}`, async ({page}) => {
    test.setTimeout(120_000);
    await page.setViewportSize({width:1440,height:900});
    const {writes}=await fixture(page,lang,'light');
    const routes=[
      [APP_ROUTES.dashboard,'dashboard-permission-kpis'],
      [APP_ROUTES.products,'products-page'],
      [APP_ROUTES.treasury,'treasury-page'],
      [APP_ROUTES.journal,'journal-page'],
      [APP_ROUTES.reports,'unified-reports-center'],
      [APP_ROUTES.users,'users-page'],
    ];
    for (const width of [1440,390]) {
      await page.setViewportSize({width,height:900});
      let baseline: number[] | undefined;
      for (const [route,id] of routes) {
        await page.goto('/#'+route);
        const surface=page.getByTestId(id);
        // All samples run through the real router and layout, with synthetic reads only.
        await expect(surface).toBeVisible();
        const header=page.getByTestId('app-header');
        const tools=page.getByTestId('page-top-controls');
        await expect(tools.getByTestId('page-branch-wrapper')).toBeVisible();
        await expect(header.getByTestId('branch-scope-indicator')).toHaveCount(0);
        const h=await header.boundingBox();
        const t=await tools.boundingBox();
        const sidebar=await page.getByTestId('app-sidebar').boundingBox();
        expect(h).not.toBeNull(); expect(t).not.toBeNull();
        const geometry=[h!.x,h!.y,h!.width,h!.height,t!.x,t!.y,t!.width,width>=1024?sidebar!.width:0].map(Math.round);
        if (!baseline) baseline=geometry;
        expect(geometry).toEqual(baseline);
        await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
        await expect(page.locator('[data-testid^="nav-group-more-"]')).toHaveCount(0);
        if (route===APP_ROUTES.journal) {
          await expect(page.getByTestId('journal-expanded-workspace')).toHaveCount(0);
          await expect(tools.getByTestId('journal-search')).toBeVisible();
          await tools.getByTestId('workspace-filters').locator('summary').click();
          await expect(tools.getByTestId('workspace-filter-target').getByRole('combobox')).toBeVisible();
          await page.keyboard.press('Escape');
        }
      }
    }
    expect(writes).toEqual([]);
  });
}

test('company knowledge uses explicit branch and draft consent in the actual settings screen',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const {writes}=await fixture(page,'en','light');
  const requests:Record<string,unknown>[]=[];
  const documents:Record<string,unknown>[]=[];
  await page.route('**/rest/v1/rpc/premier_company_knowledge_manage',async route=>{
    const req=route.request().postDataJSON();
    requests.push(req);
    if(req.p_branch_id!==branch)return route.fulfill({json:{success:false,error:'BRANCH_NOT_ALLOWED'}});
    if(req.p_action==='list')return route.fulfill({json:{success:true,branch_id:branch,documents}});
    if(req.p_action==='save'){
      documents.push({id:req.p_args.id,title:req.p_args.title,version:1,published:req.p_args.publish});
      return route.fulfill({json:{success:true,branch_id:branch,id:req.p_args.id,version:1,published:req.p_args.publish}});
    }
    return route.fulfill({status:403,json:{success:false}});
  });
  await page.goto('/#'+APP_ROUTES.aiConnections);
  await expect(page.getByRole('heading',{name:'Company knowledge for AI'})).toBeVisible();
  expect(requests).toEqual([]);
  await page.getByLabel('Select branch').selectOption(branch);
  await expect(page.getByText('No sources.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'New text source'}).click();
  await page.getByLabel('Source title').fill('Fixture policy');
  await page.getByLabel('Source text').fill('Synthetic company guidance');
  await expect(page.getByRole('checkbox',{name:/I explicitly approve/})).not.toBeChecked();
  await page.getByRole('button',{name:'Save source'}).click();
  await expect(page.getByText('Change confirmed.')).toBeVisible();
  await expect(page.getByText('Fixture policy',{exact:true})).toBeVisible();
  expect(requests.filter(x=>x.p_action==='save')).toEqual([expect.objectContaining({p_branch_id:branch,p_args:expect.objectContaining({publish:false,body:'Synthetic company guidance'})})]);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  expect(writes).toEqual([]);
});

for (const lang of ['ar','en'] as const) {
  test(`mobile WebKit scroll layout: raw inventory one row toolbar ${lang}`,async({page}, info)=>{
    test.setTimeout(90_000);
    await page.setViewportSize({width:1280,height:1024});
    const {writes}=await fixture(page,lang,'light','restaurant');
    const material1='00000000-0000-4000-8000-000000009071';
    const material2='00000000-0000-4000-8000-000000009072';
    const warehouse='00000000-0000-4000-8000-000000009073';
    const label='Synthetic long raw material name for readable table';
    await page.route('**/rest/v1/raw_materials?*', route=>route.fulfill({json:[{id:material1,branch_id:branch,name:label,min_stock:2,measurement_unit:{symbol:'kg'}},{id:material2,branch_id:branch,name:'Synthetic zero stock',min_stock:1,measurement_unit:{symbol:'kg'}}]}));
    await page.route('**/rest/v1/warehouses?*', route=>route.fulfill({json:[{id:warehouse,branch_id:branch,name:'Synthetic warehouse'}]}));
    await page.route('**/rest/v1/raw_material_warehouse_inventory?*', route=>route.fulfill({json:[{raw_material_id:material1,branch_id:branch,warehouse_id:warehouse,quantity:5},{raw_material_id:material2,branch_id:branch,warehouse_id:warehouse,quantity:0}]}));
    await page.route('**/rest/v1/raw_material_current_costs?*', route=>route.fulfill({json:[{raw_material_id:material1,unit_cost:7},{raw_material_id:material2,unit_cost:4}]}));
    for(const path of ['/inventory','/operations?page=%2Finventory']) {
      await page.goto('/#'+path);
      const panel=page.getByTestId('raw-material-branch-stock-panel');
      await expect(panel).toBeVisible();
      const row1=panel.getByTestId(`raw-stock-row-${material1}-${warehouse}`);
      const row2=panel.getByTestId(`raw-stock-row-${material2}-${warehouse}`);
      await expect(panel).toHaveCSS('box-shadow','none');
      await expect(panel).toHaveCSS('border-top-width','0px');
      await expect(panel).toHaveCSS('padding-left','0px');
      await expect(panel.locator(':scope > .premier-register-heading')).toBeVisible();
      await expect(panel.locator('.premier-panel-surface')).toHaveCount(0);
      if(path.startsWith('/operations')) {
        await expect(page.locator('.premier-center-frame')).toHaveCSS('box-shadow','none');
        await expect(page.locator('.premier-center-frame')).toHaveCSS('border-top-width','0px');
        await expect(page.locator('.premier-center-content')).toHaveCSS('padding-left','0px');
      }
      const toolbar=panel.getByTestId('raw-stock-filters');
      const tabs=toolbar.getByTestId('raw-stock-status-tabs');
      const all=tabs.getByRole('tab',{name:lang==='ar'?'الكل':'All',exact:true});
      const zero=tabs.getByRole('tab',{name:lang==='ar'?'رصيد صفر':'Zero balance',exact:true});
      const search=toolbar.getByTestId('raw-stock-search');
      const select=toolbar.getByTestId('raw-stock-warehouse-select');
      await expect(row1).toContainText(label);
      await expect(row2).toBeVisible();
      for(const width of [1280,390,320]) {
        await page.setViewportSize({width,height:width===1280?1024:844});
        const expectedHeight=width>=1024?40:44;
        // Measure settled geometry, not an intermediate browser resize frame.
        await expect.poll(async()=>{
          const bounds=await Promise.all([all,zero,search,select].map(control=>control.boundingBox()));
          if(bounds.some(b=>!b))return Infinity;
          return Math.max(...bounds.map(b=>Math.max(Math.abs(b!.y-bounds[0]!.y),Math.abs(b!.height-expectedHeight))));
        },{message:path+' '+width+' fixed row geometry'}).toBeLessThanOrEqual(1);
        await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
        await select.scrollIntoViewIfNeeded();
        await select.selectOption(warehouse);
        await search.scrollIntoViewIfNeeded();
        await search.fill('long raw material');
        await expect(row1).toBeVisible();
        await expect(row2).toHaveCount(0);
        await search.clear();
        await zero.scrollIntoViewIfNeeded();
        await zero.click();
        await expect(row2).toBeVisible();
        await expect(row1).toHaveCount(0);
        await all.click();
        await expect(row1).toBeVisible();
        await expect(row2).toBeVisible();
        await expect(panel.getByTestId('raw-stock-table')).toHaveCSS('overflow-x','auto');
        await select.scrollIntoViewIfNeeded();
        await select.selectOption('');
      }
      await page.setViewportSize({width:1280,height:1024});
      await info.attach(`quiet-raw-stock-${lang}-${path.startsWith('/operations')?'embedded':'direct'}`,{body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
    }
    expect(writes).toEqual([]);
  });
}

for (const mode of [{lang:'ar',theme:'light'},{lang:'en',theme:'light'},{lang:'ar',theme:'dark'}] as const) {
  test(`mobile WebKit scroll layout: quiet treasury register and balances ${mode.lang}/${mode.theme}`, async({page},info)=>{
    const {lang,theme}=mode;
    test.setTimeout(100_000);
    await page.setViewportSize({width:1280,height:900});
    const {writes}=await fixture(page,lang,theme,'default',true);
    await page.goto('/#/treasury');
    if(theme==='dark') await expect(page.locator('html')).toHaveClass(/dark/);
    const register=page.getByTestId('treasury-register');
    await expect(register).toBeVisible();
    const toolbar=register.getByTestId('treasury-register-tools');
    const branch=toolbar.getByRole('button',{name:lang==='ar'?'خزنة الفرع':'Branch Treasury',exact:true});
    const main=toolbar.getByRole('button',{name:lang==='ar'?'الخزنة الرئيسية':'Main Treasury',exact:true});
    const summary=register.getByTestId('treasury-summary-strip');
    const metrics=summary.locator(':scope > .premier-stat-card');
    const balances=register.getByTestId('treasury-balances-panel');
    const daily=register.getByTestId('treasury-day-close-reconciliation-panel');
    const movements=register.getByTestId('treasury-transactions-panel');
    for (const width of [1280,390,320]) {
      await page.setViewportSize({width,height:900});
      await expect(metrics).toHaveCount(4);
      await expect(metrics.nth(0)).toContainText('700');
      await expect(metrics.nth(1)).toContainText('250');
      await expect(metrics.nth(2)).toContainText('450');
      await expect(page.getByTestId('app-shell')).toHaveCSS('color-scheme',theme);
      if(width<640) {
        const filters=balances.getByTestId('data-table-mobile-filters');
        const select=filters.locator('select');
        await expect(filters).toHaveCSS('background-color',theme==='dark'?'rgb(32, 39, 49)':'rgb(255, 255, 255)');
        await expect(select).toHaveCSS('background-color',theme==='dark'?'rgb(32, 39, 49)':'rgb(255, 255, 255)');
        await expect(select).toHaveCSS('color',theme==='dark'?'rgb(238, 242, 248)':'rgb(17, 24, 39)');
      }
      await expect(summary).toHaveCSS('display','flex');
      await expect(summary).toHaveCSS('flex-wrap','nowrap');
      await expect(metrics.first()).toHaveCSS('box-shadow','none');
      await expect.poll(async()=>{
        const boxes=await Promise.all((await metrics.all()).map(metric=>metric.boundingBox()));
        return boxes.some(b=>!b)?Infinity:Math.max(...boxes.map(b=>Math.abs(b!.y-boxes[0]!.y)));
      }).toBeLessThanOrEqual(1);
      await expect.poll(async()=>Math.abs((await branch.boundingBox())!.y-(await main.boundingBox())!.y)).toBeLessThanOrEqual(1);
      for(const panel of [balances,daily,movements]) {
        await expect(panel).toHaveClass(/premier-register-workspace/);
        await expect(panel.locator('[data-table-viewport]')).toHaveCount(0);
        await expect(panel.getByTestId('data-table-scroll')).toHaveCSS('overflow-x','auto');
      }
      await expect(balances.getByText('Fixture Bank',{exact:true}).filter({visible:true})).toBeVisible();
      await expect(daily.getByText('2026-12-10',{exact:true}).filter({visible:true})).toBeVisible();
      await expect(movements.getByText('TX-SCROLL-20',{exact:true}).filter({visible:true})).toBeVisible();
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
      await main.scrollIntoViewIfNeeded(); await main.click(); await expect(daily).toHaveCount(0);
      await branch.scrollIntoViewIfNeeded(); await branch.click(); await expect(daily).toBeVisible();
      if(width===1280||width===390) {
        await page.evaluate(()=>window.scrollTo(0,0));
        await info.attach(`treasury-quiet-${lang}-${theme}-${width}`,{body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
      }
    }
    expect(writes).toEqual([]);
  });
}

for (const locale of ['ar','en'] as const) {
  test(`mobile WebKit scroll layout: single row treasury and journal actions ${locale}`, async ({page})=>{
    await page.setViewportSize({width:320,height:640});
    const {writes}=await fixture(page,locale,'light','restaurant',true);
    for(const path of ['/treasury','/journal']){
      await page.goto('/#'+path);
      const tools=page.getByTestId('page-top-controls');
      await expect(tools).toBeVisible();
      await expect(tools).toHaveCSS('flex-wrap','nowrap');
      const branch=tools.getByTestId('branch-scope-indicator');
      const actionButtons=path==='/treasury' ? [
        tools.getByRole('button',{name:/^(Deposit|إيداع)$/i}),
        tools.getByRole('button',{name:/^(Withdrawal|Withdraw|سحب)$/i}),
        tools.getByRole('button',{name:/^(Transfer|تحويل)$/i}),
      ] : [tools.getByTestId('journal-search'), tools.getByRole('button',{name:/Expand table|تكبير الجدول/}),tools.getByTestId('workspace-filters').locator('summary')];
      const box=await Promise.all([branch,...actionButtons].map(async a=>{await expect(a).toBeVisible();const b=(await a.boundingBox())!;return b.y+b.height/2;}));
      expect(Math.max(...box)-Math.min(...box)).toBeLessThanOrEqual(3);
      await expect.poll(()=>tools.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
      if(path==='/treasury'){
        for(const action of actionButtons){
          await action.scrollIntoViewIfNeeded();await action.click();
          const dialog=page.getByTestId('modal-panel');await expect(dialog).toBeVisible();
          await page.getByTestId('modal-header').getByRole('button').click();await expect(dialog).toHaveCount(0);
        }
      }else{
        const trigger=tools.getByTestId('workspace-filters').locator('summary');
        await trigger.scrollIntoViewIfNeeded();await trigger.click();
        const popup=tools.getByTestId('workspace-filters').locator(':scope > div');
        await expect(popup).toBeVisible();
        const field=popup.locator('select').first();
        await field.scrollIntoViewIfNeeded();
        await expect.poll(()=>field.evaluate(el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));})).toBe(true);
        await field.focus();await page.keyboard.press('Escape');await expect(popup).toBeHidden();await expect(trigger).toBeFocused();
      }
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    }
    expect(writes).toEqual([]);
  });
}

for(const mode of [{lang:'ar',motion:'no-preference'},{lang:'en',motion:'reduce'}] as const){
  test(`mobile WebKit scroll layout: reviewed register motion ${mode.lang} ${mode.motion}`,async({page})=>{
    await page.setViewportSize({width:390,height:844});
    await page.emulateMedia({reducedMotion:mode.motion});
    await page.addInitScript(()=>{
      const w=window as Window & {__registerMotionEvents?:string[]};
      w.__registerMotionEvents=[];
      document.addEventListener('animationstart',event=>{
        if(event.animationName==='premier-register-reveal' && event.target instanceof HTMLElement)
          w.__registerMotionEvents?.push(event.target.getAttribute('data-testid')??'');
      });
    });
    const {writes}=await fixture(page,mode.lang,'light','default',true);
    await page.goto('/#/treasury');
    const header=page.getByTestId('app-header');await expect(header).toBeVisible();
    const tools=page.getByTestId('page-top-controls');await expect(tools).toBeVisible();
    const shell=page.getByTestId('app-shell');await expect(shell).toHaveAttribute('data-premier-register-motion','true');
    const treasury=page.getByTestId('treasury-page');await expect(treasury).toBeVisible();
    await expect(treasury).toHaveCSS('animation-name',mode.motion==='reduce'?'none':'premier-register-reveal');
    await expect(tools).toHaveCSS('animation-name','none');
    await expect(header).toHaveCSS('animation-name','none');
    await expect.poll(()=>treasury.evaluate(el=>getComputedStyle(el).opacity)).toBe('1');
    const bounds=await header.boundingBox();
    await header.evaluate(el=>el.setAttribute('data-motion-stable-header','1'));
    const journalLink=page.getByTestId('workspace-section-journal');
    await journalLink.scrollIntoViewIfNeeded();await journalLink.click();
    await expect(page).toHaveURL(/#\/journal$/);
    const journalPage=page.getByTestId('journal-page');await expect(journalPage).toBeVisible();
    await expect(journalPage).toHaveCSS('animation-name',mode.motion==='reduce'?'none':'premier-register-reveal');
    await expect(header).toHaveAttribute('data-motion-stable-header','1');
    expect(await header.boundingBox()).toEqual(bounds);
    const treasuryLink=page.getByTestId('workspace-section-treasury');
    await treasuryLink.scrollIntoViewIfNeeded();await treasuryLink.click();
    await expect(page).toHaveURL(/#\/treasury$/);
    await expect(treasury).toBeVisible();
    await expect(header).toHaveAttribute('data-motion-stable-header','1');
    await expect.poll(()=>treasury.evaluate(el=>getComputedStyle(el).opacity)).toBe('1');
    expect(await header.boundingBox()).toEqual(bounds);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    const events=()=>page.evaluate(()=>(window as Window & {__registerMotionEvents?: string[]}).__registerMotionEvents??[]);
    if(mode.motion==='reduce') expect(await events()).toEqual([]);
    else {await expect.poll(events).toContain('journal-page');await expect.poll(events).toContain('treasury-page');}
    const count=(await events()).length;
    const register=page.getByTestId('treasury-register');const main=register.getByTestId('treasury-register-tools').getByRole('button',{name:mode.lang==='ar'?'الخزنة الرئيسية':'Main Treasury',exact:true});
    const branchButton=register.getByTestId('treasury-register-tools').getByRole('button',{name:mode.lang==='ar'?'خزنة الفرع':'Branch Treasury',exact:true});
    await main.scrollIntoViewIfNeeded();await main.click();
    await expect(register.getByTestId('treasury-day-close-reconciliation-panel')).toHaveCount(0);
    await branchButton.scrollIntoViewIfNeeded();await branchButton.click();
    await expect(register.getByTestId('treasury-day-close-reconciliation-panel')).toBeVisible();
    expect((await events()).length).toBe(count);
    expect(writes).toEqual([]);
  });
}
