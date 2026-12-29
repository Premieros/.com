import { expect, test, type Page } from '@playwright/test';

const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const uid = '00000000-0000-4000-8000-000000000801';
const branch = '00000000-0000-4000-8000-000000000802';
const productId = '00000000-0000-4000-8000-000000000803';
const category = '00000000-0000-4000-8000-000000000804';
const otherProduct = '00000000-0000-4000-8000-000000000805';
const barcode = '0012345678901';
const unitBarcode = '00000012345078901';
const warehouse = '00000000-0000-4000-8000-000000000810';
const product = { id: productId, branch_id: branch, category_id: category, name: 'علبة شحن', name_en: 'Shipping box',
  barcode, sku: 'BOX-01', description: '', sale_price: 45, wholesale_price: 35, cost_price: 25,
  product_type: 'ready', is_active: true, created_at: '2026-12-01T09:00:00Z' };
const units = [
  { id: '00000000-0000-4000-8000-000000000806', product_id: productId, unit_name: 'الوحدة الأساسية', unit_name_en: 'Primary unit', conversion_factor: 1, sale_price: 45, barcode: unitBarcode, is_base: true, is_active: true },
  { id: '00000000-0000-4000-8000-000000000807', product_id: productId, unit_name: 'حزمة', unit_name_en: 'Bundle', conversion_factor: 12, sale_price: 500, barcode: null, is_base: false, is_active: true },
];

async function fixture(page: Page, locale: 'ar' | 'en', theme: 'light' | 'dark', manufacturing = false, longList = false) {
  const email = 'product-fixture@example.test';
  const organization = '00000000-0000-4000-8000-000000000809';
  const user = { id: uid, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
  const base64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = {
    access_token: [base64({ alg: 'none', typ: 'JWT' }), base64({ ...user, sub: uid, exp }), 'mock-product-signature'].join('.'),
    refresh_token: 'mock-product-refresh', expires_in: 3600, expires_at: exp, token_type: 'bearer', user,
  };
  const reads: URL[] = [];
  await page.addInitScript(({ locale, theme }) => {
    localStorage.setItem('pos_lang', locale);
    localStorage.setItem('pos_lang_preference_locked', '1');
    localStorage.setItem('pos_theme', theme);
    localStorage.setItem('pos_theme_preference_locked', '1');
  }, { locale, theme });
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, ws => ws.onMessage(() => {}));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (['127.0.0.1', 'localhost'].includes(url.hostname)) return route.continue();
    if (url.origin !== project) return route.fulfill({ status: 200, contentType: route.request().resourceType() === 'stylesheet' ? 'text/css' : 'application/javascript', body: '' });
    if (url.pathname.endsWith('/token')) return route.fulfill({ json: session });
    if (url.pathname.endsWith('/auth/v1/user')) return route.fulfill({ json: user });
    if (url.pathname.endsWith('/get_login_email')) return route.fulfill({ json: { success: true, email } });
    if (url.pathname.endsWith('/record_login_success')) return route.fulfill({ json: { success: true } });
    if (url.pathname.endsWith('/users')) return route.fulfill({ json: [{ id: uid, email, full_name: 'Catalog Fixture', role: 'super_admin', is_active: true, branch_id: branch }] });
    if (url.pathname.endsWith('/branches')) return route.fulfill({ json: [{ id: branch, name: 'Catalog Fixture', is_active: true, ...(manufacturing ? { organization_id: organization } : {}) }] });
    if (manufacturing && url.pathname.endsWith('/rpc/get_branch_business_runtime')) return route.fulfill({ json: {
      name: 'Manufacturing Fixture', business_type: 'food_manufacturing',
      business_profile: { capabilities: ['inventory', 'raw_materials', 'stock_counts', 'low_stock'] },
    } });
    if (url.pathname.endsWith('/warehouses')) return route.fulfill({json:[{id:warehouse,branch_id:branch,name:'Synthetic warehouse',address:'',is_active:true}],headers:{'content-range':'0-0/1'}});
    if (url.pathname.endsWith('/v_current_stock_position')) {
      const fixtureBalances=[
        {item_type:'product',item_id:productId,item_name:'Fixture balance A',branch_id:branch,warehouse_id:warehouse,quantity:7,unit_cost:5,sale_price:12,cost_source:'recorded'},
        {item_type:'raw',item_id:otherProduct,item_name:'Fixture balance B',branch_id:branch,warehouse_id:warehouse,quantity:-2,unit_cost:0,sale_price:0,cost_source:'unknown'},
      ];
      const id=url.searchParams.get('item_id');
      return route.fulfill({json:id?fixtureBalances.filter(row=>id==='eq.'+row.item_id):fixtureBalances});
    }
    if (url.pathname.endsWith('/get_workspace_stock_health')) return route.fulfill({json:[{item_type:'product',item_id:productId,item_name:'Fixture balance A',quantity:7,usage_quantity:3,cover_days:70,batch_id:null}]});
    if (url.pathname.endsWith('/categories')) return route.fulfill({ json: [{ id: category, branch_id: branch, name: 'تغليف', is_active: true }] });
    if (url.pathname.endsWith('/products')) {
      reads.push(url);
      const id = url.searchParams.get('id');
      if (id) return route.fulfill(url.searchParams.has('offset') ? { json: id === `eq.${productId}` ? [product] : [], headers: { 'content-range': '0-0/1' } } : { json: id === `eq.${productId}` ? product : null });
      const products = [product, { ...product, id: otherProduct, category_id: null, name: 'ورق حماية', name_en: 'Packing paper', barcode: '0045678901234', sku: 'PAPER-02' }];
      const rows = url.searchParams.get('or')?.includes(barcode) ? products.slice(0, 1) : longList
        ? Array.from({length:20},(_,i)=>({...product,id:`00000000-0000-4000-8000-${String(900+i).padStart(12,'0')}`,sku:`SCROLL-${i}`,name:`Scroll Item ${i}`}))
        : products;
      return route.fulfill({ json: rows, headers: { 'content-range': '0-' + (rows.length - 1) + '/' + rows.length } });
    }
    if (url.pathname.endsWith('/product_units')) return route.fulfill({ json: units });
    return route.fulfill({ json: [] });
  });
  await page.goto('/#/login');
  await page.locator('#login-username').fill('catalog-fixture');
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  await page.getByTestId('app-header').waitFor({ state: 'visible' });
  return reads;
}

for (const mode of [
  { locale: 'en', theme: 'light', width: 1440 },
  { locale: 'ar', theme: 'dark', width: 360 },
] as const) {
  test(`product table preserves identifiers and filters (${mode.locale}/${mode.theme}/${mode.width})`, async ({ page }, info) => {
    await page.setViewportSize({ width: mode.width, height: 1000 });
    const reads = await fixture(page, mode.locale, mode.theme);
    await page.goto('/#/products');
    const panel = page.getByTestId('products-table-panel');
    await expect(panel).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('dir', mode.locale === 'ar' ? 'rtl' : 'ltr');
    const search = page.getByTestId('products-search');
    const tableButton = page.getByTitle(mode.locale === 'ar' ? 'عرض الجدول' : 'List view');
    await tableButton.click();
    await expect(tableButton).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-premier-fluid-workspace','true');
    await expect(search).toHaveCSS('border-top-left-radius','10px');
    const kpis = page.getByTestId('products-page').locator('section.dashboard-fill-grid > div');
    await expect(kpis).toHaveCount(4);
    await expect(kpis.nth(2).locator('div').last()).toContainText('0');
    if(mode.width < 640) {
      const first=await kpis.nth(0).boundingBox(), second=await kpis.nth(1).boundingBox();
      expect(Math.abs(first!.y-second!.y)).toBeLessThan(3);
      expect(first!.height).toBeLessThan(105);
    }
    if (mode.width >= 1024) {
      const sidebar = page.getByTestId('app-sidebar');
      await expect(sidebar).toHaveAttribute('data-desktop-collapsed', 'false');
      await expect(sidebar.getByTestId('nav-item-products')).toBeVisible();
      await page.getByTestId('desktop-sidebar-toggle').click();
      await expect(sidebar).toHaveAttribute('data-desktop-collapsed', 'true');
      await expect.poll(async () => (await page.getByTestId('design-content-surface').boundingBox())!.width / mode.width).toBeGreaterThan(0.90);
      await expect.poll(async () => (await panel.boundingBox())!.y).toBeLessThan(285);
      await page.getByTestId('desktop-sidebar-toggle').click();
      await expect(sidebar).toHaveAttribute('data-desktop-collapsed', 'false');
      await expect(sidebar.getByTestId('nav-item-products')).toBeVisible();
      await page.getByTestId('desktop-sidebar-toggle').click();
      await expect(sidebar).toHaveAttribute('data-desktop-collapsed', 'true');
    }
    if (mode.width >= 640) await expect(panel.getByTestId('premier-ant-table')).toBeVisible();
    else {
      await expect(panel.getByTestId('data-table-scroll')).toBeVisible();
      await expect(panel.getByTestId('data-table-mobile-rows')).toBeHidden();
    }
    await search.fill(barcode);
    await expect.poll(() => reads.some(url => url.searchParams.get('or')?.includes(barcode))).toBe(true);
    await expect(panel.getByText('علبة شحن', { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await page.getByRole('button', { name: mode.locale === 'ar' ? 'مسح الفلاتر' : 'Clear filters' }).click();
    await expect(search).toHaveValue('');
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const box = await tableButton.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
    await info.attach('product-list', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
    await page.goto('/#/products/' + productId);
    const detail = page.getByTestId('product-detail-page');
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-premier-fluid-workspace','true');
    await expect(detail.getByText(barcode, { exact: true })).toBeVisible();
    await expect(detail.getByText(unitBarcode, { exact: true })).toBeVisible();
    const unitTable = detail.getByRole('table', { name: mode.locale === 'ar' ? 'وحدات البيع' : 'Sales units' });
    await expect(unitTable.getByRole('row')).toHaveCount(3);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(reads.some(url => url.searchParams.get('id') === 'eq.' + productId && url.searchParams.get('branch_id') === 'eq.' + branch)).toBe(true);
    await info.attach('product-detail', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
  });
}

test('products submit barcode search immediately and load label tools only when opened', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    const labelResponses: Promise<number>[] = [];
    page.on('response', response => {
      if (/\/assets\/barcode-[\w-]+\.js$/.test(new URL(response.url()).pathname))
        labelResponses.push(response.body().then(body => body.byteLength).catch(() => 0));
    });
    const reads = await fixture(page, 'en', 'light');
    await page.evaluate(() => { window.location.hash = '#/products'; });
    const panel = page.getByTestId('products-table-panel');
    await expect(panel.getByText('ورق حماية', { exact: true }).filter({ visible: true }).first()).toBeVisible();
    const search = page.getByTestId('products-search');
    await page.clock.install({ time: new Date('2026-12-15T12:00:00Z') });
    await page.clock.pauseAt(new Date('2026-12-15T12:00:01Z'));
    await search.fill(barcode);
    await search.press('Enter');
    await expect.poll(() => reads.filter(url => url.searchParams.get('or')?.includes(barcode)).length).toBe(1);
    await expect(panel.getByText('ورق حماية', { exact: true }).filter({ visible: true })).toHaveCount(0);
    await page.clock.runFor(300);
    expect(reads.filter(url => url.searchParams.get('or')?.includes(barcode))).toHaveLength(1);
    await page.clock.resume();
    // Ignore the small Lucide icon module sharing the barcode chunk prefix.
    const labelScripts = async () => (await Promise.all(labelResponses)).filter(bytes => bytes > 5000).length;
    expect(await labelScripts()).toBe(0);
    await panel.getByTitle('Barcode', { exact: true }).filter({ visible: true }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('canvas')).toBeVisible();
    await expect.poll(labelScripts).toBeGreaterThan(0);
    await expect.poll(() => dialog.locator('canvas').evaluate(el => (el as HTMLCanvasElement).height)).toBeGreaterThan(60);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await panel.getByTitle('Generate QR', { exact: true }).filter({ visible: true }).first().click();
    await expect(dialog.getByRole('img', { name: 'QR Code' })).toHaveAttribute('src', /^data:image\/png;base64,/);
  } finally {
    await context.close();
  }
});

for (const [route, table, searchId, column, relations] of [
  ['customers', 'customers', 'customers-search', 'phone', []],
  ['suppliers', 'suppliers', 'suppliers-search', 'phone', []],
  ['warehouses', 'warehouses', 'warehouses-search', 'address', ['search_branch.or']],
  ['purchases', 'purchases', 'purchases-search', 'invoice_number', ['search_supplier.or']],
  ['raw-materials', 'raw_materials', 'raw-materials-search', 'code', []],
  ['stock-counts', 'stock_counts', 'stock-counts-search', 'count_number', ['search_branch.or', 'search_warehouse.or']],
  ['expenses', 'expenses', 'expenses-search', 'description', []],
  ['purchases/requests', 'purchase_requests', 'purchase-requests-search', 'request_number', ['search_supplier.or']],
  ['purchases/rfqs', 'rfqs', 'rfqs-search', 'rfq_number', []],
] as const) {
  test(`shared search on ${route} keeps its original fields and filters`, async ({ page }) => {
    await fixture(page, 'en', 'light', route === 'raw-materials' || route === 'stock-counts');
    const baseRequest = page.waitForRequest(request => {
      const url = new URL(request.url());
      return url.origin === project && url.pathname.endsWith('/rest/v1/' + table) && url.searchParams.has('offset');
    });
    await page.evaluate(name => { window.location.hash = '#/' + name; }, route);
    const baseUrl = new URL((await baseRequest).url());
    if (route === 'stock-counts') await expect(page.getByTestId('page-top-controls').getByTestId(searchId)).toBeVisible();
    const search = page.getByTestId(searchId);
    await expect(search).toBeVisible();
    await page.clock.install({ time: new Date('2026-12-15T12:00:00Z') });
    await page.clock.pauseAt(new Date('2026-12-15T12:00:01Z'));
    try {
      const term = 'central-00123';
      const matchedRequest = page.waitForRequest(request => {
        const url = new URL(request.url());
        return url.origin === project && url.pathname.endsWith('/rest/v1/' + table) &&
          Boolean(url.searchParams.getAll('or').some(expr => expr.includes(`${column}.ilike.*${term}*`)));
      });
      await search.fill(term);
      await search.press('Enter');
      const request = await matchedRequest;
      const query = new URL(request.url()).searchParams;
      expect(request.method()).toBe('GET');
      expect(query.getAll('branch_id')).toEqual(baseUrl.searchParams.getAll('branch_id'));
      expect(query.getAll('or').filter(expr => !expr.includes(term))).toEqual(baseUrl.searchParams.getAll('or'));
      for (const relation of relations) expect(query.get(relation)).toContain(`name.ilike.*${term}*`);
      if (route === 'purchases') expect(query.get('is_superseded_purchase_revision')).toBe('eq.false');
    } finally {
      await page.clock.resume();
    }
  });
}

test('Catalog, inventory and procurement desktop registers use the shared presentation without removing routes', async ({page}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({width:1440,height:900});
  await fixture(page,'en','light',true);
  await page.goto('/#/recipes');
  await expect(page).toHaveURL(/#\/products$/); // Existing legacy alias, not a second recipe screen.
  const routes=[
    ['categories','categories-page'],['inventory-units','inventory-units-page'],
    ['raw-materials','raw-materials-page'],
    ['inventory-batches','inventory-batches-page'],['inventory-ledger','inventory-ledger-page'],
    ['low-stock-alerts','low-stock-alerts-page'],['stock-counts','stock-counts-page'],['stock-health','stock-health-page'],
    ['transfers','transfers-page'],['warehouses','warehouses-page'],
    ['waste-center','waste-center'],['purchases','purchases-page'],
    ['purchases/requests','purchase-requests-page'],['purchases/rfqs','rfqs-page'],
    ['purchases/receiving','receiving-page'],
  ] as const;
  for (const [route,id] of routes) {
    await page.goto('/#/'+route);
    const panel=page.getByTestId(id);
    await expect(panel,route).toBeVisible();
    if (route === 'warehouses') await page.getByRole('button',{name:'Table view',exact:true}).click();
    await expect(panel.getByTestId('premier-ant-table').first(),route).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    if (route === 'raw-materials') {
      await panel.getByRole('button',{name:'Branch Stock',exact:true}).click();
      await expect(panel.getByTestId('premier-ant-table')).toBeVisible();
      await panel.getByRole('button',{name:'Batches',exact:true}).click();
      await expect(panel.getByTestId('premier-ant-table')).toBeVisible();
    }
    if (route === 'purchases/receiving') {
      const receivingTools=page.getByTestId('page-top-controls').getByTestId('receiving-register-tools');
      await receivingTools.getByRole('button',{name:'Receipts',exact:true}).click();
      await expect(panel.getByTestId('receipts-panel').getByTestId('premier-ant-table')).toBeVisible();
      await receivingTools.getByRole('button',{name:'Supplier Evaluation',exact:true}).click();
      await expect(panel.getByTestId('evaluation-panel').getByTestId('premier-ant-table')).toBeVisible();
    }
  }
  for (const [route,id] of [['stock-balances','stock-balances-page'],['pricing','pricing-page'],['production','production-orders-page']] as const) {
    await page.goto('/#/'+route);
    await expect(page.getByTestId(id),route).toBeVisible();
    await expect(page.getByTestId(id)).toHaveClass(/premier-native-register/);
  }
});

test('Stock balances preserve recorded negative quantities and unknown costs with native register styling', async ({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await fixture(page,'en','light',true);
  await page.goto('/#/stock-balances');
  const panel=page.getByTestId('stock-balances-page');
  await expect(panel.locator('tr').filter({hasText:'Fixture balance A'})).toContainText('35');
  const negative=panel.locator('tr').filter({hasText:'Fixture balance B'});
  await expect(negative).toContainText('-2');
  await expect(negative).toContainText('—');
  await page.getByTestId('workspace-filters').locator('summary').click();
  await page.getByLabel('Balance status',{exact:true}).selectOption('negative');
  await expect(panel.locator('tr').filter({hasText:'Fixture balance A'})).toHaveCount(0);
  await expect(negative).toBeVisible();
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.goto('/#/stock-health');
  await expect(page.getByTestId('stock-health-page').getByRole('link',{name:'Fixture balance A',exact:true})).toHaveAttribute('href', '#/stock-balances?record='+productId);
});


for (const mode of [{locale:'en',width:1280,height:520},{locale:'ar',width:1280,height:520}] as const) {
  test(`table row scrolling hands off to the page at its boundary (${mode.locale})`,async({page})=>{
    await page.setViewportSize({width:mode.width,height:mode.height});
    await fixture(page,mode.locale,'light',false,true);
    await page.goto('/#/products');
    const panel=page.getByTestId('products-table-panel');
    await page.getByTitle(mode.locale==='ar'?'عرض الجدول':'List view').click();
    const viewport=panel.locator('[data-table-viewport]:visible');
    await expect(viewport).toBeVisible();
    await expect.poll(()=>viewport.evaluate(el=>el.scrollHeight-el.clientHeight)).toBeGreaterThan(150);
    if(mode.width>=640) await expect(panel.getByTestId('premier-ant-table')).toBeVisible();
    // Move the real page to the lowest visible portion of the table.
    // A second wheel direction must move rows, then hand off once the rows hit their boundary.
    await viewport.scrollIntoViewIfNeeded();
    await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
    const box=(await viewport.boundingBox())!;
    const y=Math.min(mode.height-75,Math.max(95,box.y+Math.min(box.height/2,100)));
    await page.mouse.move(box.x+box.width/2,y);
    await viewport.evaluate(el=>{el.scrollTop=0;});
    const before=await page.evaluate(()=>window.scrollY);
    expect(before).toBeGreaterThan(0);
    await page.mouse.wheel(0,200);
    await expect.poll(()=>viewport.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
    await viewport.evaluate(el=>{el.scrollTop=0;});
    await page.mouse.wheel(0,-450);
    await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeLessThan(before);
    // The reverse boundary must also hand off: finish the rows and keep
    // wheeling down without moving outside the scrollable table.
    await page.waitForTimeout(400);
    await viewport.evaluate(el=>{
      const maxPage=document.documentElement.scrollHeight-innerHeight;
      window.scrollTo(0,Math.max(0,Math.min(maxPage-32,window.scrollY+el.getBoundingClientRect().top-100)));
    });
    // Let the measured table viewport settle before placing it at its exact bottom.
    await viewport.evaluate(async el=>{
      await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
      el.scrollTop=el.scrollHeight;
    });
    await expect.poll(()=>viewport.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop)).toBeLessThanOrEqual(1);
    const bottomBox=(await viewport.boundingBox())!;
    await page.mouse.move(bottomBox.x+bottomBox.width/2,Math.min(mode.height-75,Math.max(95,bottomBox.y+Math.min(bottomBox.height/2,100))));
    const beforeBottom=await page.evaluate(()=>window.scrollY);
    expect(beforeBottom).toBeLessThan(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight));
    await page.mouse.wheel(0,400);
    // Fractional row geometry can consume a pixel on the first wheel pulse.
    // Continuing the same gesture from the same pointer location must scroll the page.
    await page.waitForTimeout(300);
    await page.mouse.wheel(0,400);
    await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeGreaterThan(beforeBottom);
  });
}

for (const lang of ['en','ar'] as const) {
  test(`column filter opens beside its own header with usable viewport placement (${lang})`,async({page})=>{
    await page.setViewportSize({width:1280,height:720});
    await fixture(page,lang,'light');
    await page.goto('/#/products');
    await page.getByTitle(lang==='ar'?'عرض الجدول':'List view').click();
    const table=page.getByTestId('products-table-panel').getByTestId('premier-ant-table');
    await expect(table).toBeVisible();
    const triggers=table.locator('thead button[data-column-filter]');
    // Exercise two different columns including a trailing one; the menu must
    // follow the active header rather than the table's outer corner.
    for(const button of [triggers.nth(1),triggers.last()]){
      await button.click();
      const menu=page.getByTestId('data-table-filter-menu');
      await expect(menu).toBeVisible();
      const anchor=(await button.locator('xpath=ancestor::th[1]').boundingBox())!;
      const popup=(await menu.boundingBox())!;
      expect(popup.x).toBeGreaterThanOrEqual(7);
      expect(popup.x+popup.width).toBeLessThanOrEqual(1273);
      expect(popup.y).toBeGreaterThanOrEqual(7);
      expect(popup.y+popup.height).toBeLessThanOrEqual(713);
      expect(popup.x).toBeLessThan(anchor.x+anchor.width);
      expect(popup.x+popup.width).toBeGreaterThan(anchor.x);
      const edgeGap=Math.min(Math.abs(popup.y-(anchor.y+anchor.height)),Math.abs(popup.y+popup.height-anchor.y));
      expect(edgeGap).toBeLessThan(12);
      await expect(menu.getByRole('checkbox').first()).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(button).toBeFocused();
    }
    await triggers.nth(1).click();
    await expect(page.getByTestId('data-table-filter-menu')).toBeVisible();
    await page.getByTestId('products-search').click();
    await expect(page.getByTestId('data-table-filter-menu')).toHaveCount(0);
  });
}

for (const locale of ['ar','en'] as const) {
  test(`phone cards scroll with the document using touch in both directions (${locale})`, async ({browser}) => {
    const context=await browser.newContext({baseURL:'http://127.0.0.1:4173',viewport:{width:390,height:700},hasTouch:true,isMobile:true,serviceWorkers:'block'});
    try {
      const page=await context.newPage();
      await fixture(page,locale,'light',false,true);
      await page.goto('/#/products');
      const panel=page.getByTestId('products-table-panel');
      await page.getByTitle(locale==='ar'?'عرض الجدول':'List view').click();
      // Reviewed list mode now defaults to a full table; explicitly select
      // cards to retain the original page-scroll and modal-lock regression.
      await panel.getByTestId('data-table-view-toggle').getByRole('button').nth(1).click();
      const rows=panel.getByTestId('data-table-mobile-rows');
      await expect(rows).toBeVisible();
      await expect(rows.locator(':scope > div')).toHaveCount(20);
      await expect(rows).toHaveCSS('max-height','none');
      await expect(rows).toHaveCSS('overflow-y','visible');
      await expect.poll(()=>rows.evaluate(el=>el.scrollHeight-el.clientHeight)).toBeLessThanOrEqual(1);
      await expect(panel.locator('[data-table-viewport]:visible')).toHaveCount(0);
      // Put the middle of a real row at the center of the viewport.
      const first=rows.locator(':scope > div').first();
      await first.evaluate(el=>window.scrollTo(0,window.scrollY+el.getBoundingClientRect().top-200));
      const before=await page.evaluate(()=>window.scrollY);
      const cdp=await context.newCDPSession(page);
      const swipe=async(startY:number,endY:number)=>{
        const x=190;
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y:startY}]});
        for(let i=1;i<=12;i++){
          await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:startY+(endY-startY)*i/12}]});
          await page.waitForTimeout(20);
        }
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      };
      await swipe(530,240);
      await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeGreaterThan(before+50);
      await page.waitForTimeout(500);
      const down=await page.evaluate(()=>window.scrollY);
      await swipe(240,530);
      await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeLessThan(down-50);
      await expect(rows).toHaveJSProperty('scrollTop',0);
      await rows.locator(':scope > div').last().scrollIntoViewIfNeeded();
      await expect(rows.locator(':scope > div').last()).toBeInViewport();
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

      // Opening and closing a real product dialog must not leave the document locked.
      if (locale === 'en') {
      await panel.getByTitle('Barcode',{exact:true}).filter({visible:true}).last().click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.locator('html')).toHaveCSS('overflow-y','hidden');
      await page.getByRole('dialog').getByRole('button',{name:'Close'}).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.locator('html')).not.toHaveCSS('overflow-y','hidden');
      await expect.poll(()=>page.evaluate(()=>document.body.style.overflowY)).toBe('');
      }
    } finally { await context.close(); }
  });
}

test('mobile WebKit scroll layout: natural rows and drawer lock release', async ({browser,browserName})=>{
  test.skip(browserName!=='webkit','Focused WebKit mobile regression');
  const context=await browser.newContext({baseURL:'http://127.0.0.1:4173',viewport:{width:390,height:844},hasTouch:true,isMobile:true,serviceWorkers:'block'});
  try {
    const page=await context.newPage();
    await fixture(page,'ar','light',false,true);
    await page.goto('/#/products');
    await page.getByTitle('عرض الجدول').click();
    await page.getByTestId('data-table-view-toggle').getByRole('button').nth(1).click();
    const rows=page.getByTestId('data-table-mobile-rows');
    await expect(rows).toBeVisible();
    await expect(rows.locator(':scope > div')).toHaveCount(20);
    await expect(rows).toHaveCSS('overflow-y','visible');
    await expect(rows).toHaveCSS('max-height','none');
    await expect.poll(()=>rows.evaluate(el=>el.scrollHeight-el.clientHeight)).toBeLessThanOrEqual(1);
    await rows.locator(':scope > div').last().scrollIntoViewIfNeeded();
    await expect(rows.locator(':scope > div').last()).toBeInViewport();
    expect(await page.evaluate(()=>window.scrollY)).toBeGreaterThan(500);
    await page.getByTestId('sidebar-open').click();
    await expect(page.locator('html')).toHaveCSS('overflow-y','hidden');
    await page.getByTestId('sidebar-close').click();
    await expect(page.locator('html')).not.toHaveCSS('overflow-y','hidden');
    await page.evaluate(()=>window.scrollTo(0,0));
    await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeLessThan(2);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  } finally { await context.close(); }
});

for (const lang of ['ar','en'] as const) {
  test(`touch phone and tablet shell dimensions stay identical across routes (${lang})`, async ({browser}) => {
    test.setTimeout(90_000);
    const context=await browser.newContext({baseURL:'http://127.0.0.1:4173',viewport:{width:390,height:844},hasTouch:true,isMobile:true,serviceWorkers:'block'});
    try {
      const page=await context.newPage();
      await fixture(page,lang,'light',false,true);
      for (const size of [{width:320,height:568},{width:390,height:844},{width:430,height:932},{width:844,height:390},{width:768,height:1024},{width:1024,height:768},{width:1180,height:820}]) {
        await page.setViewportSize(size);
        let previous: {x:number;y:number;width:number;height:number}|null=null;
        for (const [route,id] of [['products','products-page'],['purchases','purchases-page'],['reports','premier-reports-content']] as const) {
          await page.goto('/#/'+route);
          await expect(page.getByTestId(id),route).toBeVisible();
          await page.evaluate(()=>window.scrollTo(0,0));
          const header=page.getByTestId('app-header');
          const main=page.getByTestId('app-main');
          await expect(header).toBeVisible();
          await expect.poll(()=>header.evaluate(el=>Math.round(el.getBoundingClientRect().height))).toBe(56);
          const box=(await header.boundingBox())!;
          const gutter=size.width<360?10:12;
          expect(box.x).toBeCloseTo(gutter,0);
          expect(box.x+box.width).toBeCloseTo(size.width-gutter,0);
          if(previous){
            expect(box.x).toBeCloseTo(previous.x,0);
            expect(box.y).toBeCloseTo(previous.y,0);
            expect(box.width).toBeCloseTo(previous.width,0);
            expect(box.height).toBeCloseTo(previous.height,0);
          }
          previous=box;
          await expect(main).toHaveCSS('padding-left',gutter+'px');
          await expect(main).toHaveCSS('padding-right',gutter+'px');
          expect((await main.boundingBox())!.y).toBeGreaterThanOrEqual(box.y+box.height);
          await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
        }
      }
    } finally { await context.close(); }
  });
}


test('product shortcut waits for category metadata, consumes once and never resets an active draft', async ({page}) => {
  await fixture(page, 'en', 'light');
  let releaseCategories!: () => void;
  const gate = new Promise<void>(resolve => { releaseCategories = resolve; });
  await page.route('**/rest/v1/categories?*', async route => {
    await gate;
    await route.fallback();
  });
  try {
    const requested = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/rest/v1/categories'));
    await page.goto('/#/products?new=1&source=shortcut');
    await requested;
    const editor = page.getByTestId('product-quick-editor');
    await expect(editor).toHaveCount(0);
    await expect(page).toHaveURL(/new=1/);
    releaseCategories();
    await expect(editor).toBeVisible();
    await expect(page).toHaveURL(/#\/products\?source=shortcut$/);
    await expect(editor.getByRole('combobox',{name:'Category'})).toContainText('تغليف');
    await editor.getByTestId('quick-product-name').fill('Unsaved fixture product');
    await page.evaluate(() => { window.location.hash = '#/products?new=1&source=shortcut'; });
    await expect(page).toHaveURL(/#\/products\?source=shortcut$/);
    await expect(editor.getByTestId('quick-product-name')).toHaveValue('Unsaved fixture product');
    await editor.getByRole('button',{name:'Cancel',exact:true}).click();
    await expect(editor).toHaveCount(0);
  } finally {
    releaseCategories();
  }
});

for (const locale of ['ar','en'] as const) {
  test(`product card edit returns to the original record (${locale})`, async ({page})=>{
    await page.setViewportSize({width:locale==='ar'?390:1440,height:900});
    await fixture(page,locale,'light');
    await page.goto('/#/products/'+productId);
    const detail=page.getByTestId('product-detail-page');
    await expect(detail.getByText(barcode,{exact:true})).toBeVisible();
    // PageHeader actions are portaled to the shared workspace toolbar, outside DesignSurface.
    const editLink=page.getByTestId('page-actions').getByRole('link',{name:locale==='ar'?'تعديل المنتج':'Edit product',exact:true});
    await expect(editLink).toBeVisible();
    await expect(editLink).toHaveAttribute('href',`#/products?record=${productId}&editProduct=1&returnToDetail=1`);
    await editLink.click();
    const editor=page.getByTestId('product-quick-editor');
    await expect(editor.getByTestId('quick-product-name')).toHaveValue(product.name);
    await editor.getByRole('button',{name:locale==='ar'?'إلغاء':'Cancel',exact:true}).click();
    await expect(page).toHaveURL(new RegExp('#/products/'+productId+'$'));
    await expect(detail.getByText(barcode,{exact:true})).toBeVisible();
    await expect(detail.getByText(unitBarcode,{exact:true})).toBeVisible();
  });
}
