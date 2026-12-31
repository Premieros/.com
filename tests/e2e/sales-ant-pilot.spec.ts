import { expect, test, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { readFileSync } from 'node:fs';
import { reportDatePreset } from '../../src/features/reporting/reportDatePresets';
import { ALL_PERMISSIONS, DEFAULT_ROLE_PERMISSIONS, type Permission } from '../../src/lib/permissionDefs';

const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const uid = '00000000-0000-4000-8000-000000009001';
const branch = '00000000-0000-4000-8000-000000009002';
const warehouse = '00000000-0000-4000-8000-000000009003';
const secondReportBranch = '00000000-0000-4000-8000-000000009021';
const foreignReportBranch = '00000000-0000-4000-8000-000000009022';
const rows = Array.from({ length: 21 }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(9100+i).padStart(12,'0')}`,
  invoice_number: `DEMO-${121-i}`, source_order_id: null, subtotal: 100+i, discount_amount: 0,
  tax_amount: 0, total: 100+i, paid_amount: 100+i, refunded_amount: i===20?120:0, payment_method:'cash',
  status:i===20?'returned':'completed', notes:null, created_at:new Date(Date.UTC(2026,11,20,12,0,21-i)).toISOString(),
  customer_id:null, branch_id:branch, order_type:'quick', guest_count:null, is_archived:false,
  customer:{name:`Synthetic customer ${i+1}`}, source_order:null, sale_items:[],
}));

async function fixture(page:Page, lang:'ar'|'en', theme:'light'|'dark', restaurant=false, role:'super_admin'|'owner'|'cashier'='super_admin',cashPreview=false, grants?: Permission[], groupedProductFixture=false) {
  const email='sales-ui-fixture@example.test';
  const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
  const base64=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
  const exp=Math.floor(Date.now()/1000)+3600;
  const session={access_token:[base64({alg:'none',typ:'JWT'}),base64({...user,sub:uid,exp}),'mock-sales-signature'].join('.'),refresh_token:'mock-sales-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
  const queries:URL[]=[];
  const writes:string[]=[];
  const installFixture=async(target:Page)=>{
  await target.addInitScript(({lang,theme})=>{
    localStorage.setItem('pos_lang',lang);localStorage.setItem('pos_lang_preference_locked','1');
    localStorage.setItem('pos_theme',theme);localStorage.setItem('pos_theme_preference_locked','1');
  },{lang,theme});
  await target.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
  await target.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(['127.0.0.1','localhost'].includes(url.hostname))return route.continue();
    const json=(value:unknown)=>route.fulfill({json:value});
    if(url.origin!==project)return route.fulfill({status:200,contentType:route.request().resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
    if(url.pathname.endsWith('/token'))return json(session);
    if(url.pathname.endsWith('/auth/v1/user'))return json(user);
    if(url.pathname.endsWith('/get_login_email'))return json({success:true,email});
    if(url.pathname.endsWith('/record_login_success'))return json({success:true});
    if(cashPreview&&/\/(?:process_sale[^/]*|create_order|update_order|send_to_kitchen|guard_sale[^/]*)$/.test(url.pathname)){
      writes.push(url.pathname);return route.fulfill({status:403,json:{message:'No writes permitted in checkout preview'}});
    }
    if(cashPreview&&url.pathname.endsWith('/products'))return json([{id:'cash-preview-product',name:'Synthetic 153.25 item',name_en:'Synthetic 153.25 item',sale_price:153.25,barcode:'123456',product_type:'ready',branch_id:branch,is_active:true,category_id:null}]);
    if(cashPreview&&url.pathname.endsWith('/v_current_stock_position')){
      if(url.searchParams.get('branch_id')!=='eq.'+branch||url.searchParams.get('warehouse_id')!=='eq.'+warehouse)return json([]);
      return json([{item_type:'product',item_id:'cash-preview-product',quantity:7}]);
    }
    if(cashPreview&&url.pathname.endsWith('/rpc/get_pos_cart_product_availability')){
      const args=route.request().postDataJSON();
      if(args.p_branch_id!==branch||args.p_warehouse_id!==warehouse)return json([]);
      return json([{product_id:'cash-preview-product',available_quantity:6}]);
    }
    if(cashPreview&&url.pathname.endsWith('/settings'))return json({id:1,currency:'EGP',tax_enabled:false,tax_rate:0,language:'en'});
    if(cashPreview&&url.pathname.endsWith('/branch_settings'))return json([{branch_id:branch,tax_enabled:false,tax_rate:0}]);
    if(url.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Sales fixture',role,is_active:true,branch_id:branch}]);
    if(url.pathname.endsWith('/roles'))return json([{role,name_ar:role,name_en:role,is_active:true,scope:'global',branch_id:null,permissions:grants ?? (role==='owner'?ALL_PERMISSIONS:DEFAULT_ROLE_PERMISSIONS[role])}]);
    if(restaurant&&url.pathname.endsWith('/organizations'))return route.fulfill({status:403,json:{message:'Direct organization read is denied for this branch-only fixture'}});
    if(restaurant&&url.pathname.endsWith('/get_active_shift'))return json({open:true,shift:{id:'00000000-0000-4000-8000-000000009099',opening_amount:0,expected:0,opened_at:new Date().toISOString()}});
    if(url.pathname.endsWith('/branches'))return json([{id:branch,name:'Synthetic branch',is_active:true,...(restaurant?{organization_id:branch}:{})},...(groupedProductFixture?[{id:secondReportBranch,name:'Synthetic branch B',is_active:true,...(restaurant?{organization_id:branch}:{})}]:[])]);
    if(restaurant&&groupedProductFixture&&url.pathname.endsWith('/rpc/get_organization_module_catalog')){
      expect(route.request().postDataJSON()).toEqual({p_organization_id:branch});
      return json([{feature_key:'inventory',enabled:true},{feature_key:'reports',enabled:true},{feature_key:'catalog',enabled:true}]);
    }
    if(restaurant&&url.pathname.endsWith('/rpc/get_branch_business_runtime')){
      const args=route.request().postDataJSON();
      if(groupedProductFixture)expect([branch,secondReportBranch]).toContain(args.p_branch_id);
      else expect(args).toEqual({p_branch_id:branch});
      return json({name:cashPreview?'Synthetic Retail':'Synthetic Restaurant',business_type:cashPreview?'retail':'restaurant',business_profile:{}});
    }
    if(url.pathname.endsWith('/warehouses'))return json([{id:warehouse,branch_id:branch,name:'Synthetic warehouse',is_active:true}]);
    if(url.pathname.endsWith('/get_trial_balance')){
      const args=route.request().postDataJSON() as Record<string,unknown>;
      if(args.p_branch_id!==branch)return json([]);
      return json([{code:'1000',name:'خزنة تجريبية',name_en:'Synthetic cash',account_type:'asset',debit:150,credit:0,balance:150},{code:'4000',name:'إيراد تجريبي',name_en:'Synthetic revenue',account_type:'revenue',debit:0,credit:150,balance:-150}]);
    }
    if(url.pathname.endsWith('/get_stock_valuation')){
      const args=route.request().postDataJSON() as Record<string,unknown>;
      if(args.p_branch_id!==branch||args.p_warehouse_id&&args.p_warehouse_id!==warehouse)return json([]);
      return json([{product_id:'00000000-0000-4000-8000-000000009004',product_name:'Synthetic Stock A',barcode:'12345',sku:'STOCK-A',warehouse_id:warehouse,warehouse_name:'Synthetic warehouse',branch_id:branch,quantity:7,unit_cost:5,total_value:35},{product_id:'00000000-0000-4000-8000-000000009005',product_name:'Synthetic Stock B',barcode:'12346',sku:'STOCK-B',warehouse_id:warehouse,warehouse_name:'Synthetic warehouse',branch_id:branch,quantity:2,unit_cost:10,total_value:20}]);
    }
    if(url.pathname.endsWith('/sales')){
      if(route.request().method()!=='GET'&&route.request().method()!=='HEAD'){writes.push(route.request().method());return route.fulfill({status:403,json:{message:'writes forbidden in fixture'}})}
      queries.push(url);
      const params=url.searchParams;
      const reportQuery=(params.get('select')||'').includes('cashier:users!fk_sales_cashier');
      if(!['eq.'+branch,'in.('+branch+')'].includes(params.get('branch_id')||'')||(!reportQuery&&params.get('is_archived')!=='eq.false'))return json([]);
      if(params.get('id'))return json(rows.filter(r=>params.get('id')==='eq.'+r.id));
      const filter=params.get('status');
      let result=filter?rows.filter(r=>filter==='eq.'+r.status):rows;
      const or=params.get('or')??'';
      if(or.includes('created_at.lt'))result=result.slice(20);
      if(or.includes('invoice_number.ilike'))result=result.filter(r=>or.includes(r.invoice_number));
      const offset=Number(params.get('offset')||0),limit=Number(params.get('limit')||20);
      return route.fulfill({json:result.slice(offset,offset+limit),headers:{'content-range':`0-${Math.max(0,result.length-1)}/${result.length}`}});
    }
    return json([]);
  });
  };
  await installFixture(page);
  await page.goto('/#/login');
  await page.locator('#login-username').fill('sales-ui-fixture');
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  // Only the report-boundary tests opt in. Close the authenticated dashboard
  // document before registering observers on a fresh page in the same context.
  const openReportPage=async()=>{
    const context=page.context(),viewport=page.viewportSize();
    await page.close();
    const next=await context.newPage();
    if(viewport)await next.setViewportSize(viewport);
    await installFixture(next);
    return next;
  };
  return { queries,writes,openReportPage };
}

async function expectFixtureActor(page:Page){
  // Supabase persists the session from the real synthetic login in localStorage.
  // Read only the user ID, never the token or credential values.
  const actor=await page.evaluate(()=>{
    const key=Object.keys(localStorage).find(key=>key.startsWith('sb-')&&key.endsWith('-auth-token'));
    return key?JSON.parse(localStorage.getItem(key)||'null')?.user?.id:null;
  });
  expect(actor).toBe(uid);
}
for(const mode of [{lang:'en',theme:'light',width:1440},{lang:'ar',theme:'dark',width:390}] as const){
 test(`Sales UI pilot preserves all four indicators, invoice actions and authorized source scope (${mode.lang}/${mode.width})`,async({page},info)=>{
   await page.setViewportSize({width:mode.width,height:900});
   const {queries,writes}=await fixture(page,mode.lang,mode.theme);
   await page.goto('/#/sales');
   const panel=page.getByTestId('sales-table-panel');
   await expect(panel).toBeVisible();
   await expect(panel.getByText('DEMO-121',{exact:true}).filter({visible:true}).first()).toBeVisible();
   await expect(page.locator('html')).toHaveAttribute('dir',mode.lang==='ar'?'rtl':'ltr');
   for(const title of mode.lang==='ar'?['الفواتير المعروضة','إجمالي الفواتير','إجمالي المحصل','المرتجعات']:['Loaded invoices','Total amount','Collected','Refunded'])await expect(page.getByText(title,{exact:true}).first()).toBeVisible();
   await expect(page.getByTestId('sales-search')).toBeVisible();
   await expect(page.getByTestId('sales-view-date')).toBeVisible();
   await expect(page.getByTestId('sales-toggle-filters')).toBeVisible();
   await expect(page.getByTestId('design-pagination')).toBeVisible();
   if(mode.width>600){
     await expect(panel.getByTestId('premier-ant-table')).toBeVisible();
     await expect(panel.getByTestId('premier-ant-table').locator('tbody tr[data-row-key]')).toHaveCount(20);
     await expect(panel.getByTestId('premier-ant-table').getByRole('button',{name:'Filter: Total'})).toBeVisible();
     await expect(panel.getByTestId('data-table-total-total')).toBeVisible();
     const locator=panel.getByTestId('premier-ant-table').locator('tbody tr[data-row-key]').first();
     await expect(locator.getByTitle('Preview customer receipt')).toBeVisible();
     await expect(locator.getByTitle('Reprint receipt')).toBeVisible();
     await expect(locator.getByTitle('Refund item or invoice')).toBeVisible();
     await locator.focus();await locator.press('Enter');
     await expect(page.getByRole('dialog',{name:'Invoice Details'})).toBeVisible();
     await page.keyboard.press('Escape');
     await expect(page.getByRole('dialog',{name:'Invoice Details'})).toBeHidden();
   }else{
     await expect(panel.getByTestId('premier-ant-table')).toBeHidden();
     await expect(panel.getByTestId('data-table-mobile-filters')).toBeVisible();
     await expect(panel.getByRole('button',{name:'فتح السجل'}).filter({visible:true}).first()).toBeVisible();
   }
   await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   expect(queries.some(q=>q.searchParams.get('limit')==='20'&&q.searchParams.get('is_archived')==='eq.false'&&q.searchParams.get('branch_id')===`in.(${branch})`)).toBe(true);
   expect(writes).toEqual([]);
   await info.attach('sales-pilot',{body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
 });
}

test('stock valuation pilot retains current-cost indicators, branch scope, warehouse filter, search and Excel action',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  const {writes}=await fixture(page,'en','light');
  await page.goto('/#/stock-valuation');
  const panel=page.getByTestId('valuation-table-panel');
  await expect(panel.getByTestId('premier-ant-table')).toBeVisible();
  await expect(page.getByTestId('valuation-summary-panel')).toContainText('55');
  await expect(page.getByTestId('valuation-summary-panel')).toContainText('9');
  await expect(panel.getByText('Synthetic Stock A',{exact:true}).filter({visible:true}).first()).toBeVisible();
  await expect(panel.getByText('Synthetic Stock B',{exact:true}).filter({visible:true}).first()).toBeVisible();
  const valuationSearch = page.getByTestId('page-top-controls').getByTestId('valuation-search');
  await expect(valuationSearch).toBeVisible();
  await valuationSearch.fill('12345');
  await expect(panel.getByTestId('premier-ant-table').locator('tbody tr[data-row-key]')).toHaveCount(1);
  await expect(page.getByTestId('valuation-summary-panel')).toContainText('55');
  await expect(page.getByRole('button',{name:/Export.*Excel/i}).first()).toBeEnabled();
  expect(writes).toEqual([]);
});

test('operational sales report keeps result scope, original invoice link, sort and unpaged totals',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  const {writes}=await fixture(page,'en','light');
  await page.goto('/#/reports/view?type=sales&from=2026-12-19&to=2026-12-21');
  const table=page.locator('[data-testid="report-results-table"][data-premier-ant-table="true"]');
  await expect(table).toBeVisible();
  await expect(table.getByRole('button',{name:'Open source sale DEMO-121'})).toBeVisible();
  await expect(table.getByRole('button',{name:'Sort by Invoice',exact:true})).toBeVisible();
  await expect(page.getByTestId('report-table-search')).toBeVisible();
  await expect(page.getByTestId('report-table-page-size')).toBeVisible();
  await page.getByTestId('report-table-page-size').selectOption('10');
  await expect(table.locator('tbody tr[data-row-key]')).toHaveCount(10);
  const total=table.locator('[data-testid="data-table-total-Refunded"]');
  await expect(total).toBeVisible();
  const before=await total.innerText();
  await page.getByRole('button',{name:'Next',exact:true}).click();
  await expect(table.getByRole('button',{name:'Open source sale DEMO-111'})).toBeVisible();
  expect(await total.innerText()).toBe(before);
  await page.getByTestId('report-table-search').fill('DEMO-121');
  await expect(table.locator('tbody tr[data-row-key]')).toHaveCount(1);
  await expect(table.getByRole('button',{name:'Open source sale DEMO-121'})).toBeVisible();
  expect(writes).toEqual([]);
});

test('Odoo-style report directory preserves authorized report selection, favorites and original source filters', async ({page},info) => {
  await page.setViewportSize({width:1440,height:900});
  const {writes}=await fixture(page,'en','light');
  await page.goto('/#/reports?from=2026-12-19&to=2026-12-21');
  const selector=page.getByTestId('reports-single-type-select');
  await expect(selector).toHaveValue('overview');
  await expect(page.getByTestId('reports-inline-directory')).toHaveCount(0);
  const overviewPicker=page.getByTestId('toggle-reports-directory');
  await expect(overviewPicker).toHaveCount(1);
  await expect(overviewPicker).toHaveText('Find & favorites');
  await overviewPicker.focus();
  await page.keyboard.press('Enter');
  const directory=page.getByTestId('premier-reports-directory');
  await expect(directory).toBeVisible();
  // This fixture has no loaded restaurant organization; consumption is not
  // asserted available until the explicitly authorized restaurant test.
  await expect(directory.getByTestId('open-consumption-workspace')).toHaveCount(0);
  const search=directory.getByRole('searchbox');
  await search.fill('Sales Report');
  const sale=directory.getByRole('button',{name:/Sales Report Comprehensive sales summary/i});
  await expect(sale).toBeVisible();
  const favorite=sale.locator('..').getByRole('button',{name:'Add favorite'});
  await favorite.click();
  await directory.getByTestId('reports-favorites-only').click();
  await expect(sale).toBeVisible();
  await expect(directory.getByTestId('reports-directory-count')).toContainText('1 reports');
  await page.screenshot({path:'/tmp/premier-odoo-directory.png',animations:'disabled'});
  await sale.click();
  await expect(page).toHaveURL(/type=sales.*from=2026-12-19.*to=2026-12-21/);
  await expect(selector).toHaveValue('sales');
  await expect(page.getByTestId('report-source-summary')).toBeVisible();
  await page.getByTestId('report-table-page-size').selectOption('10');
  await page.getByTestId('report-group-by').selectOption('Payment Method');
  await expect(page.getByTestId('report-pivot-row')).toHaveValue('Payment Method');
  await page.getByTestId('report-pivot-column').selectOption('Status');
  await expect(page.getByTestId('report-pivot-table')).toBeVisible();
  await expect(page.getByTestId('report-pivot-grand-total')).toHaveText('21');
  await expect(page.getByTestId('report-table-page-size')).toBeHidden();
  await expect(page.getByTestId('report-pivot-grand-total')).toHaveText('21');
  await page.getByTestId('report-pivot-measure').selectOption('Refunded');
  await expect(page.getByTestId('report-pivot-grand-total')).toContainText('120');
  await info.attach('pivot-workspace',{body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
  await page.screenshot({path:'/tmp/premier-odoo-pivot.png',animations:'disabled'});
  await expect(page.getByTestId('report-view-graph')).toHaveCount(0);
  await expect(page.getByTestId('report-pivot-graph')).toHaveCount(0);
  await expect(page.getByTestId('report-pivot-grand-total')).toContainText('120');
  await page.getByTestId('report-group-by').selectOption('');
  const results=page.locator('[data-testid="report-results-table"][data-premier-ant-table="true"]');
  await expect(results.getByRole('button',{name:'Open source sale DEMO-121'})).toBeVisible();
  await expect(results.locator('xpath=ancestor::*[@data-table-viewport][1]')).toHaveCSS('overscroll-behavior-y','auto');
  expect(writes).toEqual([]);
});

test('Reports entry has no KPI/charts and selected report exports the same authorized rows', async ({page}) => {
  await page.setViewportSize({width:1440,height:900});
  const {queries,writes,openReportPage}=await fixture(page,'en','light');
  // Close the dashboard document before installing the report-only observers.
  // Hash navigation alone may overlap its already-started async overview reads.
  page=await openReportPage();
  queries.length=0;
  const overviewRequests:string[]=[];
  await page.route('**/rest/v1/rpc/get_dashboard_sales_snapshot', async route => {
    overviewRequests.push('dashboard');
    await route.fallback();
  });
  await page.route('**/rest/v1/rpc/get_income_statement', async route => {
    overviewRequests.push('income');
    await route.fallback();
  });
  await page.goto('/#/reports?from=2026-12-19&to=2026-12-21');
  await expect(page.getByTestId('premier-reports-content')).toContainText('Select a report and date range');
  await expectFixtureActor(page);
  await expect(page.getByTestId('reports-performance-summary')).toHaveCount(0);
  await expect(page.getByTestId('reports-daily-sales-chart')).toHaveCount(0);
  await expect(page.getByTestId('income-completion-checklist')).toHaveCount(0);
  await page.getByTestId('toggle-reports-directory').click();
  const directory=page.getByTestId('premier-reports-directory');
  await directory.getByRole('searchbox').fill('Sales Report');
  await directory.getByRole('button',{name:/Sales Report Comprehensive sales summary/i}).click();
  const table=page.locator('[data-testid="report-results-table"][data-premier-ant-table="true"]');
  await expect(table.getByRole('button',{name:'Open source sale DEMO-121'})).toBeVisible();
  await expect(page.getByTestId('report-view-graph')).toHaveCount(0);
  await expect(page.getByTestId('premier-report-chart')).toHaveCount(0);
  await page.getByTestId('report-table-search').fill('DEMO-121');
  await expect(table.locator('tbody tr[data-row-key]')).toHaveCount(1);
  await page.getByTestId('report-export-menu').click();
  await expect(page.getByTestId('report-export-options')).toBeVisible();
  const downloadPromise=page.waitForEvent('download');
  await page.getByTestId('report-quick-export-excel').click();
  const download=await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/report_sales.*\.xlsx$/);
  const path=await download.path();
  const workbook=XLSX.read(readFileSync(path!), { type: 'buffer' });
  // The first sheet is the export's metadata; inspect every worksheet for the actual data rows.
  const cells=JSON.stringify(workbook.SheetNames.map(name => XLSX.utils.sheet_to_json(workbook.Sheets[name],{header:1})));
  expect(cells).toContain('DEMO-121');
  expect(cells).not.toContain('DEMO-120');
  const reportReads=queries.filter(url=>(url.searchParams.get('select')||'').includes('cashier:users!fk_sales_cashier'));
  expect(reportReads.length).toBeGreaterThan(0);
  expect(reportReads.every(url=>['eq.'+branch,'in.('+branch+')'].includes(url.searchParams.get('branch_id')||''))).toBe(true);
  expect(overviewRequests).toEqual([]);
  expect(writes).toEqual([]);
});

test('Reports picker preserves restricted grants and exact authorized branch scope without overview reads', async ({page}) => {
  await page.setViewportSize({width:1440,height:900});
  // Synthetic cashier explicitly granted operational report view only; financial and export remain denied.
  const grants:Permission[]=[...DEFAULT_ROLE_PERMISSIONS.cashier,'reports.view'];
  const foreignBranch='00000000-0000-4000-8000-000000099999';
  await page.addInitScript(({foreignBranch})=>{
    localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[foreignBranch]}));
  },{foreignBranch});
  const {queries,writes,openReportPage}=await fixture(page,'en','light',true,'cashier',false,grants);
  page=await openReportPage();
  await page.addInitScript(({foreignBranch})=>{
    localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[foreignBranch]}));
  },{foreignBranch});
  const forbiddenSummaryCalls:string[]=[];
  await page.route('**/rest/v1/rpc/get_dashboard_sales_snapshot', async route => {
    forbiddenSummaryCalls.push('dashboard');
    await route.fallback();
  });
  await page.route('**/rest/v1/rpc/get_income_statement', async route => {
    forbiddenSummaryCalls.push('income');
    await route.fallback();
  });
  await page.goto('/#/reports?from=2026-12-19&to=2026-12-21');
  await expect(page.getByTestId('premier-reports-content')).toContainText('Select a report and date range');
  await expectFixtureActor(page);
  await page.getByTestId('toggle-reports-directory').click();
  const directory=page.getByTestId('premier-reports-directory');
  await expect(directory.getByRole('button',{name:'Income Statement',exact:true})).toHaveCount(0);
  await expect(directory.getByRole('button',{name:'Trial Balance',exact:true})).toHaveCount(0);
  await expect(directory.getByTestId('open-consumption-workspace')).toHaveCount(0);
  await expect(page.getByTestId('reports-single-type-select').locator('option[value="special:recorded_raw_consumption"]')).toHaveCount(0);
  queries.length=0;
  await directory.getByRole('searchbox').fill('Sales Report');
  await directory.getByRole('button',{name:/Sales Report Comprehensive sales summary/i}).click();
  const table=page.locator('[data-testid="report-results-table"][data-premier-ant-table="true"]');
  await expect(table.getByRole('button',{name:'Open source sale DEMO-121'})).toBeVisible();
  await expect(page.getByTestId('report-export-menu')).toHaveCount(0);
  await expect(page.getByTestId('report-quick-export-excel')).toHaveCount(0);
  const reportReads=queries.filter(url=>(url.searchParams.get('select')||'').includes('cashier:users!fk_sales_cashier'));
  expect(reportReads.length).toBeGreaterThan(0);
  expect(reportReads.every(url=>['eq.'+branch,'in.('+branch+')'].includes(url.searchParams.get('branch_id')||''))).toBe(true);
  await page.goto('/#/reports/view?section=financial&view=income&from=2026-12-19&to=2026-12-21');
  await expect(page.getByRole('alert')).toContainText('Report unavailable for your permissions or business type');
  await expect(page.getByTestId('financial-reports-page')).toHaveCount(0);
  expect(forbiddenSummaryCalls).toEqual([]);
  expect(writes).toEqual([]);
});

test('Arabic mobile reports keep directory, comparison, pivot and financial statement without overflow', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  const {writes}=await fixture(page,'ar','dark');
  await page.goto('/#/reports?from=2026-12-19&to=2026-12-21');
  await expect(page.getByTestId('reports-inline-directory')).toBeHidden();
  await page.getByTestId('toggle-reports-directory').click();
  const dialog=page.getByRole('dialog',{name:'نوع التقرير'});
  await expect(dialog).toBeVisible();
  await dialog.getByRole('searchbox').fill('تقرير المبيعات');
  await dialog.getByRole('button',{name:/تقرير المبيعات ملخص شامل/i}).click();
  await expect(page.getByTestId('report-period-comparison')).toBeVisible();
  await expect(page.getByTestId('reports-mobile-results')).toBeVisible();
  await expect(page.getByTestId('reports-mobile-results')).toHaveCSS('overscroll-behavior-y','auto');
  const viewport=page.getByTestId('reports-mobile-results');
  const reportTable=viewport.getByTestId('report-results-table');
  await expect(reportTable.locator('thead th')).not.toHaveCount(0);
  await expect(reportTable.locator('tfoot')).toBeVisible();
  await expect.poll(()=>viewport.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
  const fullCell=reportTable.locator('tbody tr').first().locator('td').last();
  await expect(fullCell).toHaveCSS('white-space','nowrap');
  await expect.poll(()=>viewport.evaluate(el=>{el.scrollLeft=-el.scrollWidth; return Math.abs(el.scrollLeft)>0;})).toBe(true);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.getByTestId('report-group-by').selectOption('طريقة الدفع');
  await expect(page.getByTestId('report-pivot-row')).toHaveValue('طريقة الدفع');
  await expect(page.getByTestId('report-pivot-table')).toBeVisible();
  await page.getByTestId('report-pivot-column').selectOption('الحالة');
  await expect(page.getByTestId('report-pivot-table')).toContainText('نقدي');
  await expect(page.getByTestId('report-pivot-table')).toContainText('مكتمل');
  await expect(page.getByTestId('report-pivot-table')).not.toContainText('completed');

  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'/tmp/premier-odoo-mobile.png',animations:'disabled'});
  await page.goto('/#/reports/view?section=financial&view=trial_balance&from=2026-12-19&to=2026-12-21');
  const finance=page.getByTestId('financial-reports-page');
  await expect(finance).toBeVisible();
  await expect(finance.getByText('خزنة تجريبية',{exact:true})).toBeVisible();
  await expect(finance.getByText('إيراد تجريبي',{exact:true})).toBeVisible();
  await expect(finance.locator('table tbody tr')).toHaveCount(3);
  await expect(finance.locator('.overflow-x-auto:has(> table)').first()).toHaveCSS('overscroll-behavior-y','auto');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(writes).toEqual([]);
});

for(const lang of ['ar','en'] as const) {
  test(`Shared Premier header stays accessible and non-overlapping (${lang})`,async({page})=>{
    await page.setViewportSize({width:390,height:844});
    const {writes}=await fixture(page,lang,'light');
    await page.goto('/#/reports/view?type=sales&from=2026-12-19&to=2026-12-21');
    const header=page.getByTestId('app-header');
    await expect(header.getByTestId('page-title')).toBeVisible();
    for(const width of [320,390,768,1024,1440]){
      await page.setViewportSize({width,height:844});
      const boxes=await Promise.all(['app-header-navigation','contextual-header-controls','app-header-utilities'].map(id=>header.getByTestId(id).boundingBox()));
      expect(boxes.every(Boolean)).toBe(true);
      const sorted=boxes.map(box=>box!).sort((a,b)=>a.x-b.x);
      expect(sorted[0].x).toBeGreaterThanOrEqual(0);
      expect(sorted[2].x+sorted[2].width).toBeLessThanOrEqual(width+1);
      expect(sorted[0].x+sorted[0].width).toBeLessThanOrEqual(sorted[1].x+1);
      expect(sorted[1].x+sorted[1].width).toBeLessThanOrEqual(sorted[2].x+1);
      await expect(header.getByTestId('premier-header-logo')).toBeVisible();
      await expect(header.getByRole('heading',{level:1})).toHaveCount(1);
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    }
    expect(writes).toEqual([]);
  });
}

for (const lang of ['ar','en'] as const) {
  test(`Cashier refund counts stay counts in list, pivot and print; closing refunds remain money (${lang})`, async ({page}) => {
    await page.setViewportSize({width:1440,height:900});
    const {writes}=await fixture(page,lang,'light',true);
    const cashiers = ['Cashier A','Cashier B'];
    const sales = [0,0,1].map((cashier,i)=>({
      branch_id:branch, cashier_id:`fixture-${cashier}`, warehouse_id:warehouse, total:100+i*10,
      refunded_amount:20+i, status:'returned', payment_method:'cash', created_at:'2026-12-20T12:00:00Z',
      users:{full_name:cashiers[cashier]},
    }));
    await page.route('**/rest/v1/sales*', async route=>{
      const url=new URL(route.request().url());
      if(!(url.searchParams.get('select')||'').includes('users:users!fk_sales_cashier'))return route.fallback();
      expect(url.searchParams.get('branch_id')).toBe(`in.(${branch})`);
      await route.fulfill({json:sales,headers:{'content-range':'0-2/3'}});
    });
    await page.route('**/rest/v1/rpc/get_day_closing_range_report', async route=>{
      const args=route.request().postDataJSON();
      expect(args.p_branch_id).toBe(branch);
      await route.fulfill({json:{branch_id:branch,from_date:args.p_from_date,to_date:args.p_to_date,rows:[{
        business_date:'2026-12-20',daily_close_status:'closed',gross_sales:500,discounts:0,taxes:0,
        returns:125.5,net_sales:374.5,cash:374.5,card:0,transfer:0,credit:0,legacy_bank:0,other_payment:0,
        expenses:0,cash_purchases:0,cash_after_outflows:374.5,invoice_count:5,shift_count:1,
      }]}});
    });
    const isAr=lang==='ar', label=isAr?'المرتجعات':'Refunds';
    await page.goto('/#/reports/view?type=cashier_performance&from=2026-12-20&to=2026-12-20');
    const table=page.locator('[data-testid="report-results-table"][data-premier-ant-table="true"]');
    await expect(table.getByText('Cashier A',{exact:true})).toBeVisible();
    const headers=await table.locator('thead th').allTextContents();
    const index=headers.findIndex(value=>value.startsWith(label));
    expect(index).toBeGreaterThanOrEqual(0);
    for(const [i,name] of cashiers.entries()) {
      await expect(table.locator('tbody tr[data-row-key]').filter({hasText:name}).locator('td').nth(index)).toHaveText(String(2-i));
    }
    await expect(table.getByTestId('data-table-total-'+label)).toHaveText('3');
    await page.getByTestId('report-group-by').selectOption(isAr?'الموظف':'Employee');
    await expect(page.getByTestId('report-pivot-row')).toHaveValue(isAr?'الموظف':'Employee');
    await page.getByTestId('report-pivot-measure').selectOption(label);
    const pivot=page.getByTestId('report-pivot-table');
    await expect(pivot.getByRole('row').filter({hasText:'Cashier A'}).locator('td').last()).toHaveText('2');
    await expect(pivot.getByRole('row').filter({hasText:'Cashier B'}).locator('td').last()).toHaveText('1');
    await expect(page.getByTestId('report-pivot-grand-total')).toHaveText('3');
    await expect(page.getByTestId('report-view-graph')).toHaveCount(0);
    await expect(page.getByTestId('report-pivot-graph')).toHaveCount(0);
    await expect(page.getByTestId('report-pivot-grand-total')).toHaveText('3');
    const printRows=async(column:string)=>{
      await page.evaluate(()=>{
        window.open=(()=>({closed:true,document:{write:(html:string)=>{document.body.dataset.syntheticPrint=html;},close:()=>{}}})) as unknown as typeof window.open;
      });
      await page.getByTestId('report-quick-print').click();
      const values=await page.evaluate((key)=>{
        const html=document.body.dataset.syntheticPrint||'';
        const printed=new DOMParser().parseFromString(html,'text/html');
        const index=Array.from(printed.querySelectorAll('thead th')).findIndex(h=>h.textContent===key);
        if(index<0)throw new Error('Missing printed column '+key);
        return Array.from(printed.querySelectorAll('tbody tr')).map(row=>row.querySelectorAll('td')[index]?.textContent);
      }, column);
      return values;
    };
    expect((await printRows(label)).sort()).toEqual(['1','2']);
    await page.goto('/#/reports/view?type=daily_closing_range&from=2026-12-20&to=2026-12-20');
    const dailyLabel=isAr?'المرتجعات':'Returns';
    const daily=page.locator('[data-testid="report-results-table"][data-premier-ant-table="true"]');
    await expect(daily.getByTestId('data-table-total-'+dailyLabel)).toContainText('125.50');
    const dailyHeaders=await daily.locator('thead th').allTextContents();
    const dailyIndex=dailyHeaders.findIndex(value=>value.startsWith(dailyLabel));
    expect(dailyIndex).toBeGreaterThanOrEqual(0);
    const dailyValue=daily.locator('tbody tr[data-row-key]').first().locator('td').nth(dailyIndex);
    await expect(dailyValue).toContainText('125.50');
    await expect(dailyValue).toContainText(isAr?'ج.م':'EGP');
    const printed=await printRows(dailyLabel);
    expect(printed).toEqual([isAr?'125.50 ج.م':'125.50 EGP']);
    expect(writes).toEqual([]);
  });
}

for(const mode of [{lang:'en',width:1440},{lang:'ar',width:390}] as const) {
  test(`Compact report picker switches operational and financial reports with tools above results (${mode.lang})`, async ({page})=>{
    await page.setViewportSize({width:mode.width,height:900});
    const {writes}=await fixture(page,mode.lang,'light');
    await page.goto('/#/reports?from=2026-12-19&to=2026-12-21');
    const picker=page.getByTestId('reports-single-type-select');
    const overviewPicker=page.getByTestId('toggle-reports-directory');
    await expect(picker).toHaveValue('overview');
    await expect(overviewPicker).toHaveText(mode.lang==='ar'?'بحث ومفضلة':'Find & favorites');
    await page.getByTestId('unified-reports-center').evaluate(el=>el.setAttribute('data-fixture-mounted','same-workspace'));
    await expect(page.getByTestId('reports-inline-directory')).toHaveCount(0);
    await overviewPicker.click();
    const directory=page.getByTestId('premier-reports-directory');
    await directory.getByRole('searchbox').fill(mode.lang==='ar'?'تقرير المبيعات':'Sales Report');
    await directory.getByRole('button',{name:mode.lang==='ar'?/تقرير المبيعات ملخص شامل/i:/Sales Report Comprehensive sales summary/i}).click();
    await expect(picker).toHaveValue('sales');
    await expect(picker.locator('option:checked')).toHaveText(mode.lang==='ar'?'تقرير المبيعات':'Sales Report');
    await expect(page).toHaveURL(/#\/reports\?type=sales&from=2026-12-19&to=2026-12-21/);
    await expect(page.getByTestId('unified-reports-center')).toHaveAttribute('data-fixture-mounted','same-workspace');
    await expect(page.getByTestId('report-source-summary')).toBeVisible();
    const tools=page.getByTestId('workspace-actions');
    const tableActions=page.getByTestId('report-table-actions');
    const input=tableActions.getByTestId('report-table-search');
    await expect(input).toBeVisible();
    await expect(tools.getByTestId('report-group-by')).toBeVisible();
    await expect(tools.getByTestId('report-view-graph')).toHaveCount(0);
    await expect(tools.getByTestId('report-export-menu')).toBeEnabled();
    const printRow=page.getByTestId('report-print-row');
    await expect(printRow.getByTestId('report-quick-print')).toBeEnabled();
    await expect(tools.getByTestId('report-quick-print')).toHaveCount(0);
    await expect(tableActions.getByTestId('toggle-detail-filters')).toBeVisible();
    await expect(tableActions.getByTestId('report-output-actions')).toBeVisible();
    await expect(tools.getByTestId('report-date-range')).toBeVisible();
    await expect(page.getByTestId('page-branch-wrapper')).toBeVisible();
    await tools.getByTestId('report-export-menu').click();
    const outputs=page.getByTestId('report-export-options');
    await expect(outputs.getByTestId('report-quick-export-excel')).toBeEnabled();
    const exportBounds=await outputs.boundingBox();
    expect(exportBounds&&exportBounds.x>=0&&exportBounds.x+exportBounds.width<=mode.width).toBeTruthy();
    await expect(outputs.getByRole('button',{name:/CSV/i})).toBeEnabled();
    await page.keyboard.press('Escape');
    await tools.getByTestId('report-date-range').click();
    const calendar=page.getByTestId('report-date-popup');
    await expect(calendar).toBeVisible();
    const calendarBounds=await calendar.boundingBox();
    expect(calendarBounds&&calendarBounds.x>=0&&calendarBounds.x+calendarBounds.width<=mode.width).toBeTruthy();
    for(const preset of ['today','yesterday','this_week','last_week','this_month','last_month']) {
      await calendar.getByTestId('report-date-preset-'+preset).click();
      const range=reportDatePreset(preset as Parameters<typeof reportDatePreset>[0]);
      await expect(calendar.getByTestId('report-date-from')).toHaveValue(range.from);
      await expect(calendar.getByTestId('report-date-to')).toHaveValue(range.to);
    }
    await page.keyboard.press('Escape');
    await expect(tools.getByTestId('report-date-range')).toBeFocused();
    await expect(tools.getByTestId('report-date-range')).toContainText('2026-12-19');
    await tableActions.getByTestId('report-output-actions').click();
    await expect(page.getByRole('dialog',{name:mode.lang==='ar'?'الأعمدة والإخراج':'Columns and output'})).toBeVisible();
    await page.keyboard.press('Escape');
    const [bar, select, search, summary, printed]=await Promise.all([tools.boundingBox(),picker.boundingBox(),input.boundingBox(),page.getByTestId('report-source-summary').boundingBox(),printRow.boundingBox()]);
    expect(bar && select && search && summary && printed).toBeTruthy();
    // Stable localized heading; one actual report selector in visible primary tools.
    await expect(page.getByTestId('page-title')).toHaveText(mode.lang==='ar'?'التقارير':'Reports');
    await expect(page.getByTestId('workspace-primary-target').getByTestId('reports-single-type-select')).toHaveCount(1);
    await expect(page.getByTestId('reports-single-type-select')).toHaveCount(1);
    expect(select!.x).toBeGreaterThanOrEqual(0);
    expect(select!.x+select!.width).toBeLessThanOrEqual(mode.width);
    expect(select!.y).toBeLessThan(search!.y);
    expect(printed!.y).toBeGreaterThanOrEqual(bar!.y+bar!.height);
    expect(search!.y).toBeGreaterThanOrEqual(printed!.y+printed!.height);
    expect(summary!.y).toBeGreaterThanOrEqual(search!.y);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(mode.width);
    await input.fill('DEMO-121');
    await page.screenshot({path:`/tmp/premier-compact-report-${mode.lang}.png`,animations:'disabled'});
    await expect(page.getByTestId('report-source-summary')).toBeVisible();
    await tools.getByTestId('report-date-range').click();
    const datePopup=page.getByTestId('report-date-popup');
    await expect(datePopup.getByTestId('report-calendar-month')).toContainText('2026');
    await datePopup.getByTestId('report-calendar-previous').click();
    await expect(datePopup.getByTestId('report-calendar-day-2026-11-20')).toBeVisible();
    await datePopup.getByTestId('report-calendar-next').click();
    const startDay=datePopup.getByTestId('report-calendar-day-2026-12-20');
    await startDay.focus();
    await startDay.press('ArrowRight');
    await expect(datePopup.getByTestId('report-calendar-day-2026-12-21')).toBeFocused();
    await startDay.click();
    await datePopup.getByTestId('report-calendar-day-2026-12-21').click();
    await expect(datePopup.getByTestId('report-date-draft')).toHaveText('2026-12-20 — 2026-12-21');
    await datePopup.getByTestId('report-manual-date-toggle').click();
    await expect(datePopup.getByTestId('report-date-from')).toHaveValue('2026-12-20');
    await expect(datePopup.getByTestId('report-date-to')).toHaveValue('2026-12-21');
    await datePopup.getByTestId('report-date-from').fill('2026-12-22');
    await page.getByTestId('apply-report-date-range').click();
    await expect(datePopup.getByRole('alert')).toBeVisible();
    await expect(tools.getByTestId('report-date-range')).toContainText('2026-12-19');
    await datePopup.getByTestId('report-date-from').fill('2026-12-20');
    await page.getByTestId('apply-report-date-range').click();
    await expect(page.getByTestId('report-date-popup')).toBeHidden();
    await expect(tools.getByTestId('report-date-range')).toContainText('2026-12-20');
    await page.getByTestId('toggle-detail-filters').click();
    await expect(page.getByTestId('detail-filters-popup')).toContainText('2026-12-20');
    await expect(page.getByTestId('detail-filters-popup').locator('input[type=date]')).toHaveCount(0);
    await expect(page.getByTestId('detail-filters-popup').getByRole('button',{name:mode.lang==='ar'?'تطبيق':'Apply',exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('detail-filters-popup')).toBeHidden();
    await expect(page.getByTestId('report-view-toolbar')).toContainText('2026-12-20');
    await picker.selectOption('financial:trial_balance');
    await expect(picker).toHaveValue('financial:trial_balance');
    await expect(picker.locator('option:checked')).toHaveText(mode.lang==='ar'?'ميزان المراجعة':'Trial Balance');
    await expect(page).toHaveURL(/#\/reports\?section=financial&view=trial_balance&from=2026-12-20&to=2026-12-21/);
    await expect(page.getByTestId('unified-reports-center')).toHaveAttribute('data-fixture-mounted','same-workspace');
    await expect(page.getByTestId('report-results-table')).toHaveCount(0);
    await expect(page.getByTestId('financial-reports-page')).toBeVisible();
    await expect(page.getByTestId('report-date-range')).toBeVisible();
    await picker.selectOption('sales_by_payment');
    await expect(picker).toHaveValue('sales_by_payment');
    await expect(picker.locator('option:checked')).toHaveText(mode.lang==='ar'?'المبيعات حسب طريقة الدفع':'Sales by Payment');
    await expect(page).toHaveURL(/#\/reports\?type=sales_by_payment&from=2026-12-20&to=2026-12-21/);
    await expect(page.getByTestId('financial-reports-page')).toHaveCount(0);
    await expect(page.getByTestId('unified-reports-center')).toHaveAttribute('data-fixture-mounted','same-workspace');
    await picker.selectOption('overview');
    await expect(overviewPicker).toHaveText(mode.lang==='ar'?'بحث ومفضلة':'Find & favorites');
    await expect(picker).toHaveValue('overview');
    await expect(page.getByTestId('report-full-page')).toHaveCount(0);
    await expect(page.getByTestId('premier-reports-content')).toBeVisible();
    await overviewPicker.click();
    await expect(page.getByTestId('premier-reports-directory')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('premier-reports-directory')).toHaveCount(0);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(writes).toEqual([]);
  });
}

for(const role of ['owner','cashier','super_admin'] as const){
 test(`Branch restaurant POS restores service controls for ${role} with configured permissions`,async({page})=>{
   await page.setViewportSize({width:1440,height:900});
   await fixture(page,'en','light',true,role);
   await page.goto('/#/pos');
   await expect(page.getByTestId('pos-tables-landing-shell')).toBeVisible();
   for(const id of ['pos-tables-active-orders','pos-start-quick-order','pos-tables-start-delivery','pos-tables-start-drive-thru'])await expect(page.getByTestId(id)).toBeVisible();
   if(role==='cashier')await expect(page.getByTestId('pos-counter-kds')).toHaveCount(0);
   else await expect(page.getByTestId('pos-counter-kds')).toBeVisible();
   await page.getByTestId('pos-start-quick-order').click();
   await expect(page.getByTestId('pos-top-action-bar')).toBeVisible();
   await expect(page.getByTestId('pos-top-action-customer')).toBeVisible();
   await expect(page.getByTestId('pos-business-sale-header')).toHaveCount(0);
   // Do not perform a sale: hold/send/payment/receipt have cart and saved-order prerequisites.
 });
}

test('mobile WebKit scroll layout: nearby cash tender shortcuts change input only and preserve invoice totals',async({page})=>{
 await page.setViewportSize({width:1440,height:900});
 const {writes}=await fixture(page,'en','light',true,'owner',true);
 await page.goto('/#/pos');
 // Retail has no kitchen-send prerequisite; the restaurant guard remains intact.
 await expect(page.getByTestId('pos-business-sale-header')).toBeVisible();
 const product=page.getByTestId('pos-product-card-cash-preview-product');
 await expect(product).toBeVisible();
 await expect(product.getByTestId('pos-product-available-cash-preview-product')).toHaveAttribute('aria-label','Available to sell: 7');
 await product.getByRole('button',{name:'Add',exact:true}).click();
 await expect(page.getByText('Cart is empty',{exact:true})).toHaveCount(0);
 const pay=page.getByTestId('pos-panel-pay').or(page.getByTestId('pos-action-pay')).filter({visible:true}).first();
 await expect(pay).toBeEnabled();
 await pay.click();
 const panel=page.getByTestId('pos-payment-panel');
 await expect(panel).toBeVisible();
 const input=panel.getByRole('spinbutton',{name:'Amount entered'});
 await expect(input).toHaveValue('153.25');
 const suggestions=panel.getByTestId('pos-payment-cash-suggested');
 await expect(suggestions).toHaveCount(3);
 await expect(suggestions).toHaveText(['155.00 EGP','160.00 EGP','200.00 EGP']);
 await suggestions.first().click();
 await expect(input).toHaveValue('155');
 await expect(panel.getByTestId('pos-payment-allocation').getByText('Invoice total').locator('..')).toContainText('153.25 EGP');
 await page.setViewportSize({width:390,height:844});
 await suggestions.nth(1).click();
 await expect(input).toHaveValue('160');
 await panel.getByRole('button',{name:'Exact',exact:true}).click();
 await expect(input).toHaveValue('153.25');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 expect(writes).toHaveLength(0);
});

test('Grouped product report matches the complete authorized searched results in Excel, CSV and print', async ({page}) => {
  await page.setViewportSize({width:1440,height:900});
  await page.addInitScript(({branch,secondReportBranch,foreignReportBranch}) => {
    localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[branch,secondReportBranch,foreignReportBranch]}));
  },{branch,secondReportBranch,foreignReportBranch});
  const {writes}=await fixture(page,'en','light',false,'super_admin',false,undefined,true);
  const source = [branch,secondReportBranch].flatMap(branch_id => Array.from({length:17},(_,i)=>({
    branch_id, product_id:`00000000-0000-4000-8000-${String((branch_id===branch?100:200)+i).padStart(12,'0')}`,
    product_name:i===16?'Excluded product':`Keep product ${i+1}`, quantity:i===0?1:2,
    // Server-authoritative synthetic cents: first row includes a discount/refund result.
    net_cents:i===0?1201:250,
  })));
  let reads=0;
  await page.route('**/rest/v1/rpc/get_sales_by_product_report', async route=>{
    const args=route.request().postDataJSON();
    expect(args.p_branch_ids.slice().sort()).toEqual([branch,secondReportBranch].sort());
    expect(args.p_from).toBe('2026-11-30T22:00:00.000Z');
    expect(args.p_to).toBe('2026-12-31T22:00:00.000Z');
    reads++;
    await route.fulfill({json:source});
  });
  await page.goto('/#/reports/view?type=sales_by_product&from=2026-12-01&to=2026-12-31');
  await expect(page.getByTestId('product-sales-source-note')).toContainText('including recorded tax and charges');
  await expect(page.getByTestId('report-group-by')).toBeEnabled();
  await page.getByTestId('report-table-search').fill('Keep product');
  await page.getByTestId('report-group-by').selectOption('Product');
  await page.getByTestId('report-pivot-column').selectOption('Branch');
  const pivot=page.getByTestId('report-pivot-table');
  await expect(pivot).toBeVisible();
  await expect(page.getByTestId('report-pivot-measure').locator('option')).toHaveCount(1);
  await expect(pivot.locator('tbody tr')).toHaveCount(16);
  await expect(page.getByTestId('report-pivot-grand-total')).toHaveText('32');
  await expect(pivot.locator('tfoot td')).toHaveText(['16','16','32']);
  await expect(pivot).not.toContainText('Excluded');
  const visibleRows=await pivot.locator('tbody tr').evaluateAll(rows=>rows.map(row=>Array.from(row.querySelectorAll('th,td')).map(cell=>cell.textContent)));
  const verifyExport=async(button:string)=>{
    await page.getByTestId('report-export-menu').click();
    const downloadPromise=page.waitForEvent('download');
    await page.getByTestId(button).click();
    const download=await downloadPromise;
    const filename=download.suggestedFilename();
    const bytes=readFileSync((await download.path())!);
    return {filename,bytes};
  };
  const grouped=await verifyExport('report-quick-export-excel');
  expect(grouped.filename).toBe('report_sales_by_product_grouped_2026-12-01_2026-12-31.xlsx');
  const wb=XLSX.read(grouped.bytes,{type:'buffer'});
  const sheet=wb.Sheets.Grouped;
  const table=XLSX.utils.sheet_to_json<unknown[]>(sheet,{header:1});
  expect(table[0]).toEqual(['Product','Synthetic branch','Synthetic branch B','Loaded row count']);
  expect(table.slice(1,-1).map(row=>row.map(String))).toEqual(visibleRows);
  expect(table[table.length-1]).toEqual(['Total',16,16,32]);
  expect(sheet.D18).toMatchObject({t:'n',v:32});
  expect(JSON.stringify(wb.Sheets.Summary)).toContain('2026-12-31');
  expect(JSON.stringify(wb.Sheets.Summary)).toContain('Keep product');
  const details=await verifyExport('report-detail-export-excel');
  expect(details.filename).toContain('_detail_');
  const detailBook=XLSX.read(details.bytes,{type:'buffer'});
  const detailSheet=detailBook.Sheets[detailBook.SheetNames[detailBook.SheetNames.length-1]];
  expect(XLSX.utils.sheet_to_json(detailSheet)).toHaveLength(32);
  await page.getByTestId('report-export-menu').click();
  const csvPromise=page.waitForEvent('download');
  await page.getByRole('button',{name:'Grouped CSV export',exact:true}).click();
  const csv=await csvPromise;
  const csvText=readFileSync((await csv.path())!,'utf8').replace(/^\uFEFF/,'');
  const csvRows=csvText.split('\n');
  expect(csvRows[csvRows.length-1]).toBe('Total,16,16,32');
  expect(csvText).not.toContain('Excluded');
  await page.evaluate(()=>{
    window.open=(()=>({closed:true,document:{write:(html:string)=>{document.body.dataset.syntheticPrint=html;},close:()=>{}}})) as unknown as typeof window.open;
  });
  await page.getByTestId('report-quick-print').click();
  const printed=await page.evaluate(()=>{
    const doc=new DOMParser().parseFromString(document.body.dataset.syntheticPrint||'','text/html');
    return {rows:Array.from(doc.querySelectorAll('tbody tr')).map(row=>Array.from(row.querySelectorAll('td')).map(cell=>cell.textContent)),
      subtitle:doc.querySelector('.subtitle')?.textContent};
  });
  expect(printed.rows.slice(0,-1)).toEqual(visibleRows);
  expect(printed.rows[printed.rows.length-1]).toEqual(['Total','16','16','32']);
  expect(printed.subtitle).toContain('2026-12-31');
  expect(printed.subtitle).toContain('Keep product');
  expect(reads).toBeGreaterThan(0);
  expect(writes).toEqual([]);
});

const inventoryWarehouseB='00000000-0000-4000-8000-000000009023';
const inventoryPositions=[
  {branch_id:branch,warehouse_id:warehouse,item_type:'product',item_id:'product-1',item_name:'Ready boxes',quantity:-2,unit_cost:12,current_stock_value:-24,cost_source:'product_catalog_cost'},
  {branch_id:branch,warehouse_id:warehouse,item_type:'raw',item_id:'raw-1',item_name:'Approved zero raw',quantity:3.5,unit_cost:0,current_stock_value:0,cost_source:'published_raw_price'},
  {branch_id:secondReportBranch,warehouse_id:inventoryWarehouseB,item_type:'raw',item_id:'raw-2',item_name:'Missing price raw',quantity:7,unit_cost:0,current_stock_value:0,cost_source:'no_published_price_zero'},
  {branch_id:secondReportBranch,warehouse_id:inventoryWarehouseB,item_type:'manufactured',item_id:'unit-1',item_name:'Manufactured unit',quantity:5,unit_cost:4,current_stock_value:20,cost_source:'inventory_unit_catalog_cost'},
];
async function setupInventoryReport(page:Page, mode:'cost'|'quantity'|'legacy'){
  await page.addInitScript(({branch,secondReportBranch,foreignReportBranch})=>{
    localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[branch,secondReportBranch,foreignReportBranch]}));
  },{branch,secondReportBranch,foreignReportBranch});
  const grants:Permission[]=[...DEFAULT_ROLE_PERMISSIONS.cashier.filter(p=>p!=='inventory.view'),'reports.view','reports.export','reports.print',...(mode==='quantity'?['inventory.view' as const]:[])];
  const {writes,openReportPage}=await fixture(page,'en','light',true,mode==='cost'?'super_admin':'cashier',false,mode==='cost'?undefined:grants,true);
  if(mode==='quantity'){
    page=await openReportPage();
    await page.addInitScript(({branch,secondReportBranch,foreignReportBranch})=>{
      localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[branch,secondReportBranch,foreignReportBranch]}));
    },{branch,secondReportBranch,foreignReportBranch});
  }
  const reads:string[]=[];
  const metadata:Record<string,Array<Record<string,unknown>>>={
    warehouses:[{id:warehouse,branch_id:branch,name:'Warehouse A'},{id:inventoryWarehouseB,branch_id:secondReportBranch,name:'Warehouse B'}],
    products:[{id:'product-1',branch_id:branch,sku:'SKU-1'}],
    raw_materials:[{id:'raw-1',branch_id:branch,code:'R1',unit_id:'kg'},{id:'raw-2',branch_id:secondReportBranch,code:'R2',unit_id:'litre'}],
    inventory_units:[{id:'unit-1',branch_id:secondReportBranch,code:'M1'}],
    measurement_units:[{id:'kg',name:'Kilogram',symbol:'kg'},{id:'litre',name:'Litre',symbol:'L'}],
    product_units:[{id:'base-1',product_id:'product-1',unit_name:'box',is_base:true,conversion_factor:1,product:{branch_id:branch}}],
    branch_settings:[{branch_id:branch,currency:'EGP'},{branch_id:secondReportBranch,currency:'USD'}],
  };
  await page.route('**/rest/v1/*',async route=>{
    const url=new URL(route.request().url()),table=url.pathname.split('/').pop()||'';
    const scope=url.searchParams.get('branch_id')||'',select=url.searchParams.get('select')||'';
    if(table==='v_current_stock_position'||table==='v_stock_balances_unified'){
      reads.push(table);
      expect(route.request().method()).toBe('GET');
      expect(scope).toBe(`in.(${branch},${secondReportBranch})`);
      expect(table).toBe(mode==='cost'?'v_current_stock_position':'v_stock_balances_unified');
      if(mode!=='cost')expect(select).not.toContain('unit_cost');
      const warehouseFilter=url.searchParams.get('warehouse_id');
      const rows=inventoryPositions.filter(row=>!warehouseFilter||warehouseFilter==='eq.'+row.warehouse_id);
      return route.fulfill({json:rows.map(row=>mode==='cost'?row:{
        branch_id:row.branch_id,warehouse_id:row.warehouse_id,item_type:row.item_type,item_id:row.item_id,item_name:row.item_name,quantity:row.quantity,
      }),headers:{'content-range':`0-${Math.max(rows.length-1,0)}/${rows.length}`}});
    }
    if(table==='raw_material_batches'||table==='inventory_unit_batches'){
      reads.push(table);expect(mode).toBe('legacy');expect(scope).toBe(`in.(${branch},${secondReportBranch})`);
      return route.fulfill({json:table==='raw_material_batches'?[{branch_id:branch,warehouse_id:warehouse,quantity:3.5,raw_material:{id:'raw-1',name:'Legacy raw',code:'R1'},warehouse:{name:'Warehouse A'}}]:[{branch_id:secondReportBranch,warehouse_id:inventoryWarehouseB,quantity:5,unit:{id:'unit-1',name:'Legacy unit',barcode:'M1'},warehouse:{name:'Warehouse B'}}]});
    }
    if(table in metadata && (scope.startsWith('eq.')||scope.startsWith('in.')||table==='measurement_units'||table==='product_units')){
      if(table==='branch_settings')expect(mode).toBe('cost');
      const rows=metadata[table].filter(row=>!scope||scope.includes(String(row.branch_id)));
      return route.fulfill({json:rows,headers:{'content-range':`0-${Math.max(rows.length-1,0)}/${rows.length}`}});
    }
    await route.fallback();
  });
  await page.goto('/#/reports/view?type=inventory&from=2026-12-01&to=2026-12-31');
  await expect(page.getByTestId('reports-single-type-select')).toHaveValue('inventory');
  await expect(page.getByTestId('inventory-current-source')).toBeVisible();
  const result=page.locator('[data-testid="report-results-table"][data-premier-ant-table="true"]');
  await expect(result.getByText(mode==='legacy'?'Legacy raw':'Approved zero raw',{exact:true})).toBeVisible();
  if(mode==='quantity')await expectFixtureActor(page);
  return {writes,reads,result};
}
test('Inventory current levels keep different units and currencies separate and export the visible result',async({page})=>{
  // Keep the valid snapshot timestamp distinct from the URL's ignored period end.
  const snapshotTime=new Date('2026-12-20T12:34:56.000Z');
  await page.clock.setFixedTime(snapshotTime);
  await page.setViewportSize({width:1440,height:900});
  const {writes,reads,result}=await setupInventoryReport(page,'cost');
  const labels=await result.locator('thead th').allTextContents();
  const index=(key:string)=>labels.findIndex(value=>value.startsWith(key));
  const cell=(name:string,key:string)=>result.locator('tbody tr[data-row-key]').filter({hasText:name}).locator('td').nth(index(key));
  await expect(cell('Ready boxes','Measurement unit')).toHaveText('box');
  await expect(cell('Ready boxes','Quantity')).toHaveText('-2');
  await expect(cell('Approved zero raw','Measurement unit')).toHaveText('kg');
  await expect(cell('Approved zero raw','Current unit cost')).toHaveText('0');
  await expect(cell('Missing price raw','Measurement unit')).toHaveText('L');
  await expect(cell('Missing price raw','Current stock value')).toHaveText('Unavailable');
  await expect(cell('Manufactured unit','Measurement unit')).toHaveText('Not recorded');
  await expect(cell('Manufactured unit','Current currency')).toHaveText('USD');
  await expect(result.getByText('Forbidden')).toHaveCount(0);
  await expect(page.getByTestId('report-view-toolbar')).toContainText(snapshotTime.toISOString());
  await expect(page.getByTestId('report-view-toolbar')).not.toContainText('2026-12-31');
  await page.getByTestId('report-group-by').selectOption('Type');
  await page.getByTestId('report-pivot-column').selectOption('Branch');
  await expect(page.getByTestId('report-pivot-measure').locator('option')).toHaveCount(1);
  const pivot=page.getByTestId('report-pivot-table');
  await expect(page.getByTestId('report-pivot-grand-total')).toHaveText('4');
  const rows=await pivot.locator('tbody tr').evaluateAll(values=>values.map(row=>Array.from(row.querySelectorAll('th,td')).map(cell=>cell.textContent)));
  const download=async(button:string)=>{
    await page.getByTestId('report-export-menu').click();
    const promise=page.waitForEvent('download');
    await page.getByTestId(button).click();
    return await promise;
  };
  const grouped=await download('report-quick-export-excel');
  const wb=XLSX.read(readFileSync((await grouped.path())!),{type:'buffer'});
  const table=XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Grouped,{header:1});
  expect(table.slice(1,-1).map(row=>row.map(String))).toEqual(rows);
  expect(table[table.length-1]).toEqual(['Total',2,2,4]);
  expect(JSON.stringify(wb.Sheets.Summary)).toContain('Current snapshot read');
  expect(JSON.stringify(wb.Sheets.Summary)).not.toContain('2026-12-31');
  const detail=await download('report-detail-export-excel');
  const db=XLSX.read(readFileSync((await detail.path())!),{type:'buffer'});
  const detailRows=XLSX.utils.sheet_to_json<Record<string,unknown>>(db.Sheets[db.SheetNames[db.SheetNames.length-1]]);
  expect(detailRows).toEqual(expect.arrayContaining([
    expect.objectContaining({Item:'Approved zero raw','Current unit cost':0,'Current stock value':0}),
    expect.objectContaining({Item:'Missing price raw','Current stock value':'Unavailable'}),
    expect.objectContaining({Item:'Ready boxes',Quantity:-2,'Current currency':'EGP'}),
  ]));
  await page.getByTestId('report-export-menu').click();
  const csvPromise=page.waitForEvent('download');
  await page.getByRole('button',{name:'Grouped CSV export',exact:true}).click();
  const csv=await csvPromise;
  const csvRows=readFileSync((await csv.path())!,'utf8').split('\n');
  expect(csvRows[csvRows.length-1]).toBe('Total,2,2,4');
  await page.evaluate(()=>{window.open=(()=>({closed:true,document:{write:(html:string)=>{document.body.dataset.syntheticPrint=html;},close:()=>{}}})) as unknown as typeof window.open;});
  await page.getByTestId('report-quick-print').click();
  const printed=await page.evaluate(()=>{
    const doc=new DOMParser().parseFromString(document.body.dataset.syntheticPrint||'','text/html');
    return {rows:Array.from(doc.querySelectorAll('tbody tr')).map(row=>Array.from(row.querySelectorAll('td')).map(cell=>cell.textContent)),subtitle:doc.querySelector('.subtitle')?.textContent};
  });
  expect(printed.rows.slice(0,-1)).toEqual(rows);
  expect(printed.rows[printed.rows.length-1]).toEqual(['Total','2','2','4']);
  expect(printed.subtitle).toContain('Current snapshot read');
  expect(reads).toContain('v_current_stock_position');
  expect(writes).toEqual([]);
});
for(const mode of ['quantity','legacy'] as const){
  test(`Inventory Report retains ${mode} access without requesting costs`,async({page})=>{
    await page.setViewportSize({width:1440,height:900});
    const {writes,reads,result}=await setupInventoryReport(page,mode);
    await expect(result).not.toContainText('Current unit cost');
    await expect(result).not.toContainText('Current stock value');
    expect(reads).not.toContain('v_current_stock_position');
    if(mode==='legacy'){
      await expect(page.getByTestId('inventory-current-source')).toContainText('Legacy report visibility');
      await expect(result.getByText('Legacy unit',{exact:true})).toBeVisible();
      expect(reads).toContain('raw_material_batches');
      expect(reads).not.toContain('v_stock_balances_unified');
    }else{
      await expect(result.getByText('Ready boxes',{exact:true})).toBeVisible();
      expect(reads).toContain('v_stock_balances_unified');
    }
    expect(writes).toEqual([]);
  });
}

test('Daily closing row opens only the saved day evidence for the exact authorized branch and date',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await page.addInitScript(({branch,secondReportBranch,foreignReportBranch})=>{
    localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[branch,secondReportBranch,foreignReportBranch]}));
  },{branch,secondReportBranch,foreignReportBranch});
  const {writes}=await fixture(page,'en','light',true,'super_admin',false,undefined,true);
  const day='2026-12-20',openDay='2026-12-21';
  const calls:Array<Record<string,unknown>>=[];
  const liveCalls:string[]=[];
  let defer=false;
  let releaseEvidence:()=>void=()=>undefined;
  const release=new Promise<void>(resolve=>{releaseEvidence=resolve;});
  await page.route('**/rest/v1/rpc/get_day_closing_range_report',async route=>{
    const args=route.request().postDataJSON();
    expect([branch,secondReportBranch]).toContain(args.p_branch_id);
    expect(args.p_from_date).toBe(day); expect(args.p_to_date).toBe(openDay);
    const row={gross_sales:500,discounts:0,taxes:0,returns:0,net_sales:500,cash:500,card:0,transfer:0,credit:0,
      legacy_bank:0,other_payment:0,expenses:0,cash_purchases:0,cash_after_outflows:500,invoice_count:2,shift_count:1};
    await route.fulfill({json:{branch_id:args.p_branch_id,from_date:day,to_date:openDay,rows:[
      {...row,business_date:day,daily_close_status:'closed',...(args.p_branch_id===secondReportBranch?{net_sales:null}:{})},
      {...row,business_date:openDay,daily_close_status:'open'},
    ]}});
  });
  await page.route('**/rest/v1/rpc/get_day_closing_report',async route=>{
    liveCalls.push(route.request().url());
    await route.fulfill({status:400,json:{error:'Live report forbidden in saved-close fixture'}});
  });
  await page.route('**/rest/v1/rpc/get_period_close_recorded_evidence',async route=>{
    const args=route.request().postDataJSON();
    calls.push(args);
    expect([branch,secondReportBranch]).toContain(args.p_branch_id);
    expect(args.p_from_date).toBe(day);
    expect(args.p_to_date).toBe(day);
    if(defer)await release;
    const missing=args.p_branch_id===secondReportBranch;
    await route.fulfill({json:[{business_date:day,closed_at:missing?'2026-12-20T21:00:00Z':'2026-12-20T20:00:00Z',snapshot_available:!missing,net_sales:missing?null:500}]});
  });
  await page.route('**/rest/v1/rpc/get_closed_day_detail',async route=>{
    const args=route.request().postDataJSON();
    calls.push(args);
    expect([branch,secondReportBranch]).toContain(args.p_branch_id);
    expect(args.p_business_date).toBe(day);
    if(args.p_branch_id===secondReportBranch)return route.fulfill({json:{status:'historical_detail_unavailable'}});
    const rows=Array.from({length:args.p_after?1:20},(_,index)=>{
      const ordinal=args.p_after?21:index+1;
      const source_id='line-'+String(ordinal).padStart(2,'0');
      return {source_id,evidence:{invoice_number:'SAVED-'+ordinal,product_name:'Recorded item',product_name_source:'posting',quantity:1,total:25}};
    });
    expect(args.p_kind).toBe('sale_item');
    expect(args.p_after===null||args.p_after==='line-20').toBe(true);
    await route.fulfill({json:{status:'recorded',captured_at:'2026-12-20T20:00:00Z',rows,next_cursor:args.p_after?null:'line-20'}});
  });
  await page.goto(`/#/reports/view?type=daily_closing_range&from=${day}&to=${openDay}`);
  await expect(page.getByTestId('reports-single-type-select')).toHaveValue('daily_closing_range');
  const first=page.getByRole('button',{name:`View saved close ${day} — Synthetic branch`,exact:true});
  const second=page.getByRole('button',{name:`View saved close ${day} — Synthetic branch B`,exact:true});
  await expect(first).toBeVisible(); await expect(second).toBeVisible();
  await expect(page.getByRole('button',{name:new RegExp('View saved close '+openDay)})).toHaveCount(0);
  expect(calls).toEqual([]);
  await first.click();
  const dialog=page.getByRole('dialog',{name:'Saved day details'});
  await expect(dialog.getByTestId('saved-day-summary-status')).toHaveText('Recorded');
  await expect(dialog.getByTestId('saved-day-closed-at')).toContainText('22:00');
  await dialog.getByRole('button',{name:'Load saved details'}).click();
  await expect(dialog.getByText('SAVED-20',{exact:true})).toBeVisible();
  await expect(dialog.getByText('At posting',{exact:true}).first()).toBeVisible();
  await dialog.getByRole('button',{name:'Next page'}).click();
  await expect(dialog.getByText('SAVED-21',{exact:true})).toBeVisible();
  await expect(dialog.getByText('SAVED-20',{exact:true})).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:'Next page'})).toHaveCount(0);
  expect(calls).toEqual([
    {p_branch_id:branch,p_from_date:day,p_to_date:day},
    {p_branch_id:branch,p_business_date:day,p_kind:'sale_item',p_after:null},
    {p_branch_id:branch,p_business_date:day,p_kind:'sale_item',p_after:'line-20'},
  ]);
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  await second.click();
  await expect(dialog.getByTestId('saved-day-summary-status')).toHaveText('Unavailable');
  await expect(dialog.getByTestId('saved-day-closed-at')).toContainText('23:00');
  await expect(dialog.getByText(/will not be recalculated/)).toBeVisible();
  await dialog.getByRole('button',{name:'Load saved details'}).click();
  await expect(dialog.getByText(/Current data will not be used/)).toBeVisible();
  expect(calls[calls.length-2]).toEqual({p_branch_id:secondReportBranch,p_from_date:day,p_to_date:day});
  expect(calls[calls.length-1]).toEqual({p_branch_id:secondReportBranch,p_business_date:day,p_kind:'sale_item',p_after:null});
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  defer=true;
  await second.click();
  await expect(dialog.getByRole('status')).toContainText('Loading saved close evidence');
  await expect.poll(()=>calls.length).toBe(6);
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByTestId('branch-scope-indicator').click();
  await page.getByTestId('branch-scope-option-'+branch).click();
  releaseEvidence();
  await expect(second).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  await expect(first).toBeVisible();
  expect(liveCalls).toEqual([]);
  expect(calls.every(args=>args.p_branch_id!==foreignReportBranch)).toBe(true);
  expect(writes).toEqual([]);
});
test('Daily closing saved detail action requires explicit unlimited-history permission',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  const grants:Permission[]=[...DEFAULT_ROLE_PERMISSIONS.cashier.filter(permission=>permission!=='history.unlimited'),'reports.view','reports.financial'];
  const {writes}=await fixture(page,'en','light',true,'cashier',false,grants);
  const day=reportDatePreset('today').from;
  let evidenceCalls=0;
  await page.route('**/rest/v1/rpc/get_period_close_recorded_evidence',async route=>{evidenceCalls++;await route.fulfill({status:403,json:{error:'forbidden'}});});
  await page.route('**/rest/v1/rpc/get_closed_day_detail',async route=>{evidenceCalls++;await route.fulfill({status:403,json:{error:'forbidden'}});});
  await page.route('**/rest/v1/rpc/get_day_closing_range_report',async route=>{
    const args=route.request().postDataJSON();
    expect(args.p_branch_id).toBe(branch);
    await route.fulfill({json:{branch_id:branch,from_date:day,to_date:day,rows:[{business_date:day,daily_close_status:'closed',
      gross_sales:500,discounts:0,taxes:0,returns:0,net_sales:500,cash:500,card:0,transfer:0,credit:0,legacy_bank:0,
      other_payment:0,expenses:0,cash_purchases:0,cash_after_outflows:500,invoice_count:2,shift_count:1}]}});
  });
  await page.goto(`/#/reports/view?type=daily_closing_range&from=${day}&to=${day}`);
  await expect(page.getByTestId('reports-single-type-select')).toHaveValue('daily_closing_range');
  await expect(page.getByTestId('report-source-summary')).toBeVisible();
  await expect(page.getByRole('button',{name:/View saved close/})).toHaveCount(0);
  expect(evidenceCalls).toBe(0);
  expect(writes).toEqual([]);
});

for (const mode of [{lang:'en', width:320},{lang:'ar',width:390},{lang:'en',width:1440}] as const) {
  test(`Readable report cells and full-column totals ${mode.lang}/${mode.width}`, async ({page})=>{
    await page.setViewportSize({width:mode.width,height:844});
    const {writes}=await fixture(page,mode.lang,'light');
    const longName=mode.lang==='ar'?'اسم عميل تجريبي طويل للغاية لا ينبغي قص أي حرف من هذا الاسم':'Long synthetic customer name that must remain complete without shrinking or ellipsis';
    await page.route('**/rest/v1/sales?**',async route=>{
      const req=route.request();const u=new URL(req.url());
      if(req.method()!=='GET'||!['eq.'+branch,'in.('+branch+')'].includes(u.searchParams.get('branch_id')||''))return route.fallback();
      return route.fulfill({json:rows.slice(0,2).map(r=>({...r,customer:{name:longName,name_en:longName}}))});
    });
    await page.goto('/#/reports/view?type=sales&from=2026-12-19&to=2026-12-21');
    const vp=page.getByTestId('reports-mobile-results');
    const table=vp.getByTestId('report-results-table');
    const cell=table.locator('tbody td').filter({hasText:longName}).first();
    await expect(cell).toHaveText(longName);
    await expect(cell).toHaveCSS('white-space','nowrap');
    await expect.poll(()=>cell.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await expect(table.locator('tfoot')).toContainText('201');
    await expect.poll(()=>vp.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
    await expect.poll(()=>vp.evaluate((el,rtl)=>{el.scrollLeft=rtl?-el.scrollWidth:el.scrollWidth;return Math.abs(el.scrollLeft)>0;},mode.lang==='ar')).toBe(true);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await page.getByTestId('report-table-search').fill('DEMO-121');
    await expect(table.locator('tbody tr')).toHaveCount(1);
    await expect(table.locator('tfoot')).toContainText('100');
    if(mode.width===1440){
      await page.getByTestId('report-export-menu').click();
      const excelEvent=page.waitForEvent('download');
      await page.getByTestId('report-quick-export-excel').click();
      const excel=await excelEvent;
      const workbook=XLSX.read(readFileSync((await excel.path())!),{type:'buffer'});
      const records=XLSX.utils.sheet_to_json<Record<string,unknown>>(workbook.Sheets[workbook.SheetNames[workbook.SheetNames.length-1]]);
      expect(records).toHaveLength(2);
      expect(records[0].Invoice).toBe('DEMO-121');
      expect(records[1].Invoice).toBe('Filtered results total');
      expect(records[1]['Net Collection']).toBe(100);
      expect(records[1]['Subtotal']).toBe(100);
      expect(records[1]['Discount']).toBe(0);
      expect(records[1]['Tax']).toBe(0);
      expect(records[1]['Invoice Total']).toBe(100);
      expect(records[1]['Paid']).toBe(100);
      await page.getByTestId('report-export-menu').click();
      const csvEvent=page.waitForEvent('download');
      await page.getByTestId('report-export-options').getByRole('button',{name:/CSV/i}).click();
      const csv=await csvEvent;
      const contents=readFileSync((await csv.path())!,'utf8');
      expect(contents).toContain('Filtered results total');
      expect(contents).not.toContain('DEMO-120');
      await page.evaluate(()=>{window.open=(()=>({closed:true,document:{write:(html:string)=>{document.body.dataset.syntheticPrint=html;},close:()=>{}}})) as unknown as typeof window.open;});
      await page.getByTestId('report-quick-print').click();
      expect(await page.evaluate(()=>new DOMParser().parseFromString(document.body.dataset.syntheticPrint||'','text/html').querySelector('tfoot')?.textContent)).toContain('100');
    }
    expect(writes).toEqual([]);
  });
}

test('Unified report workspace switches recorded consumption and peak hours without parallel tables or stale rows', async ({page})=>{
  test.setTimeout(60_000);
  await page.setViewportSize({width:390,height:844});
  const {writes}=await fixture(page,'en','light',true);
  const reportReads:Record<string,unknown>[]=[];
  const common={consumed_quantity:7,returned_quantity:2,net_quantity:5,consumption_value:25,zero_cost_movements:0,unit_name:'kg'};
  await page.route('**/rpc/get_recorded_raw_consumption_report',async route=>{
    const args=route.request().postDataJSON(); reportReads.push(args);
    return route.fulfill({json:{branch_id:branch,pricing_basis:'recorded_ledger',history_unlimited:true,from:args.p_from_date,to:args.p_to_date,
      summary:{count:1,total:25,zero_cost_movements:0,fingerprint:'1234567890abcdef1234567890abcdef'},
      rows:[{...common,raw_material_id:'fixture-material',raw_material_name:'Recorded material A',raw_material_code:'RAW-A'}]}});
  });
  await page.route('**/rpc/get_recorded_consumption_breakdown',async route=>{
    const args=route.request().postDataJSON(); reportReads.push(args);
    return route.fulfill({json:{branch_id:branch,pricing_basis:'recorded_ledger',history_unlimited:true,group_by:args.p_group_by,from:args.p_from_date,to:args.p_to_date,
      summary:{count:1,total:25,zero_cost_movements:0,unattributed_count:0,fingerprint:'1234567890abcdef1234567890abcdef'},
      rows:[{...common,item_id:'fixture-item',item_name:args.p_group_by==='unit'?'Recorded manufactured unit':'Recorded material B',item_code:'ITEM-B',product_id:args.p_group_by==='unit'?null:'fixture-product',product_name:args.p_group_by==='unit'?null:'Fixture product'}]}});
  });
  await page.route('**/rpc/get_workspace_order_hours',async route=>{
    const args=route.request().postDataJSON(); reportReads.push(args);
    return route.fulfill({json:[{weekday:1,hour:10,order_type:'quick',channel:'pos',orders:9}]});
  });
  await page.goto('/#/reports?from=2026-12-19&to=2026-12-21');
  const workspace=page.getByTestId('unified-reports-center'),picker=page.getByTestId('reports-single-type-select'),results=workspace.getByTestId('premier-reports-content');
  await expect(page.getByTestId('workspace-primary-target').getByTestId('reports-single-type-select')).toHaveCount(1);
  await expect(picker).toHaveCount(1);
  await expect(picker.locator('option[value="special:recorded_raw_consumption"]')).toHaveCount(1);
  await page.getByTestId('toggle-reports-directory').click();
  const finder=page.getByTestId('premier-reports-directory');
  await expect(finder.getByTestId('open-consumption-workspace')).toBeEnabled();
  await expect(finder.getByTestId('open-month-review')).toBeEnabled();
  await expect(page.getByTestId('open-consumption-workspace')).toHaveCount(1);
  await expect(page.getByTestId('open-month-review')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(finder).toHaveCount(0);
  await workspace.evaluate(el=>el.setAttribute('data-fixture-mounted','same-workspace'));
  await picker.selectOption('special:recorded_raw_consumption');
  await expect(results.getByTestId('recorded-raw-consumption')).toContainText('Recorded material A');
  await expect(results.locator('table')).toHaveCount(1);
  await expect(results.locator('table tfoot')).toContainText('25');
  const recorded=results.getByTestId('recorded-raw-consumption');
  await expect(recorded).toContainText('2026-12-19 — 2026-12-21');
  await recorded.getByLabel('From',{exact:true}).fill('2026-12-20');
  await recorded.getByRole('button',{name:'Run report',exact:true}).click();
  await expect(recorded).toContainText('2026-12-20 — 2026-12-21');
  await expect(recorded.locator('table')).toHaveCount(1);
  await expect(recorded.locator('table tfoot')).toContainText('25');
  // Unapplied edits must not replace the last successfully applied period.
  await recorded.getByLabel('From',{exact:true}).fill('2026-12-21');
  await picker.selectOption('special:recorded_product_consumption');
  await expect(page).toHaveURL(/section=special&view=recorded_product_consumption&from=2026-12-20&to=2026-12-21/);
  await expect(results).toContainText('Recorded material B');
  await expect(results).toContainText('Fixture product');
  await expect(results.getByTestId('recorded-raw-consumption')).toContainText('2026-12-20 — 2026-12-21');
  expect(reportReads.some(args=>args.p_group_by==='product'&&args.p_from_date==='2026-12-20'&&args.p_to_date==='2026-12-21')).toBe(true);
  await expect(results.getByText('Recorded material A',{exact:true})).toHaveCount(0);
  await expect(results.locator('table')).toHaveCount(1);
  await picker.selectOption('special:recorded_unit_consumption');
  await expect(results).toContainText('Recorded manufactured unit');
  await expect(results.getByText('Fixture product',{exact:true})).toHaveCount(0);
  await expect(results.locator('table')).toHaveCount(1);
  await picker.selectOption('sales');
  await expect(page).toHaveURL(/type=sales&from=2026-12-20&to=2026-12-21/);
  await expect(results.getByTestId('report-view-toolbar')).toContainText('2026-12-20');
  await expect(results.getByTestId('report-results-table')).toContainText('DEMO-121');
  await expect(results.locator('table')).toHaveCount(1);
  await expect(results.getByTestId('recorded-raw-consumption')).toHaveCount(0);
  await picker.selectOption('special:peak_hours');
  await expect(results.getByTestId('order-hours-page')).toContainText('Total · 9');
  await expect(results.locator('table')).toHaveCount(1);
  await expect(results.getByTestId('recorded-raw-consumption')).toHaveCount(0);
  await expect(workspace).toHaveAttribute('data-fixture-mounted','same-workspace');
  await expect(page).toHaveURL(/#\/reports\?section=special&view=peak_hours/);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(reportReads.length).toBeGreaterThanOrEqual(4);
  expect(reportReads.every(args=>args.p_branch_id===branch || args.p_branch===branch)).toBe(true);
  expect(writes).toEqual([]);
});

for(const mode of [{lang:'en',width:1280},{lang:'ar',width:390}] as const){
  test(`Peak hours Excel exactly matches filtered on-screen counts (${mode.lang})`,async({page})=>{
    test.setTimeout(60_000);
    const ar=mode.lang==='ar';
    await page.setViewportSize({width:mode.width,height:844});
    const {writes}=await fixture(page,mode.lang,'light',true);
    const reads:Record<string,unknown>[]=[];
    let held:import('@playwright/test').Route|undefined;
    await page.route('**/rpc/get_workspace_order_hours',async route=>{
      const args=route.request().postDataJSON() as Record<string,unknown>;reads.push(args);
      if(args.p_days===30){held=route;return;}
      return route.fulfill({json:[
        {weekday:1,hour:10,order_type:'quick',channel:'pos',orders:2},
        {weekday:1,hour:10,order_type:'quick',channel:'pos',orders:3},
        {weekday:2,hour:14,order_type:'quick',channel:'pos',orders:4},
        {weekday:1,hour:10,order_type:'dine_in',channel:'website',orders:8},
        {weekday:4,hour:20,order_type:'delivery',channel:'pos',orders:7},
      ]});
    });
    await page.goto('/#/reports?section=special&view=peak_hours&from=2026-12-19&to=2026-12-21');
    const root=page.getByTestId('order-hours-page'),table=root.locator('table'),excel=root.getByTestId('peak-hours-export-excel');
    await expect(table).toHaveCount(1);
    const source=root.getByLabel(ar?'المصدر':'Source',{exact:true}),type=root.getByLabel(ar?'نوع الطلب':'Order type',{exact:true});
    await source.selectOption('pos');await type.selectOption('quick');
    await expect(root).toContainText(ar?/الإجمالي · [٩9]/:'Total · 9');
    await expect(excel).toBeEnabled();
    const header=await table.locator('thead th').allTextContents();
    const display=await table.locator('tbody tr').evaluateAll(rows=>rows.map(row=>Array.from(row.querySelectorAll('th,td')).map((cell,i)=>{
      const value=(cell.textContent||'').trim();
      return i===0?value:Number(value.replace(/[٠-٩]/g,digit=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[٬,]/g,''));
    })));
    expect(header).toHaveLength(25);expect(display).toHaveLength(7);
    expect(display.every(row=>row.length===25)).toBe(true);
    expect(display.flatMap(row=>row.slice(1)).reduce<number>((sum,cell)=>sum+Number(cell),0)).toBe(9);
    const before=reads.length;
    const downloadPromise=page.waitForEvent('download');await excel.click();const download=await downloadPromise;
    expect(download.suggestedFilename()).toBe('report_peak_hours_7d.xlsx');
    const path=await download.path();
    const workbook=XLSX.read(readFileSync(path!),{type:'buffer'});
    const data=XLSX.utils.sheet_to_json(workbook.Sheets[ar?'أوقات الذروة':'Peak hours'],{header:1});
    expect(data).toEqual([header,...display]);
    const summary=XLSX.utils.sheet_to_json(workbook.Sheets[ar?'ملخص':'Summary'],{header:1});
    expect(summary).toContainEqual([ar?'الإجمالي':'Total','9']);
    expect(JSON.stringify(summary)).toContain(ar?'آخر 7 أيام':'Last 7 days');
    expect(JSON.stringify(summary)).toContain(ar?'نقطة البيع':'Point of sale');
    expect(JSON.stringify(summary)).toContain(ar?'سريع':'Quick');
    expect(reads).toHaveLength(before);
    await source.selectOption('website');
    await expect(table).toHaveCount(0);await expect(excel).toBeDisabled();
    await source.selectOption('pos');await expect(excel).toBeEnabled();
    await root.getByLabel(ar?'الفترة':'Period',{exact:true}).selectOption('30');
    await expect.poll(()=>!!held).toBe(true);
    await expect(excel).toBeDisabled();await expect(table).toHaveCount(0);
    await held!.fulfill({status:500,json:{message:'Synthetic unavailable report'}});
    await expect(root.getByRole('alert')).toBeVisible();await expect(excel).toBeDisabled();
    expect(reads.every(args=>args.p_branch===branch)).toBe(true);
    expect(reads.map(args=>args.p_days)).toEqual([7,30]);
    expect(writes).toEqual([]);
  });
}

test('Peak hours legacy link remains readable without granting Excel or extended history',async({page})=>{
  const grants:Permission[]=[...DEFAULT_ROLE_PERMISSIONS.cashier,'reports.view'];
  const {writes,openReportPage}=await fixture(page,'en','light',true,'cashier',false,grants);
  page=await openReportPage();
  const reads:Record<string,unknown>[]=[];
  await page.route('**/rpc/get_workspace_order_hours',async route=>{
    reads.push(route.request().postDataJSON());
    return route.fulfill({json:[{weekday:1,hour:10,order_type:'quick',channel:'pos',orders:9}]});
  });
  await page.goto('/#/reports/peak-hours');
  const root=page.getByTestId('order-hours-page');
  await expect(root.locator('table')).toHaveCount(1);await expect(root).toContainText('Total · 9');
  await expect(root.getByTestId('peak-hours-export-excel')).toHaveCount(0);
  await expect(root.getByLabel('Period',{exact:true}).locator('option[value="30"]')).toHaveCount(0);
  expect(reads).toEqual([{p_branch:branch,p_days:7}]);
  expect(writes).toEqual([]);
});
