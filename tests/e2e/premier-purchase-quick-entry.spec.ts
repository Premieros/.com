import { expect, test, type Page } from '@playwright/test';

const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const branch = '00000000-0000-0000-0000-000000000002';
const trader = '00000000-0000-0000-0000-000000000003';
const stock = '00000000-0000-0000-0000-000000000004';
const uid = '00000000-0000-0000-0000-000000000001';

async function verifyPurchaseLayout(page: Page, language: 'ar' | 'en', recoverPurchase = false, scanInvoice = false) {
  await page.addInitScript(lang => {
    localStorage.setItem('pos_lang', lang);
    localStorage.setItem('pos_lang_preference_locked', '1');
  }, language);
  const priceReads: URL[] = [];
  const outboundWrites: string[] = [];
  const productCreations: unknown[] = [];
  const codedId='00000000-0000-4000-8000-000000000005';
  let coded=false;
  let releaseCoding!:()=>void;
  const codingGate=new Promise<void>(resolve=>{releaseCoding=resolve;});

  const codedProduct={id:codedId,branch_id:branch,name:'Synthetic Box',sku:'12345',barcode:null,is_active:true};
  const knownProduct={id:'00000000-0000-4000-8000-000000000006',branch_id:branch,name:'Synthetic known product',sku:'67890',barcode:null,is_active:true};

  const purchaseRequests: Array<{ p_action: string; p_operation_id: string; p_input?: unknown }> = [];
  let releaseSubmit!: () => void;
  const submitGate = new Promise<void>(resolve => { releaseSubmit = resolve; });
  const receipt = { status: 'posted', invoice_number: 'PUR-RECOVERY', purchase_id: 'purchase-fixture' };
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const profile = { id: uid, email: 'premier-purchase@example.test', full_name: 'Purchase Fixture', role: 'super_admin', is_active: true, branch_id: branch, username: 'purchase-fixture', created_at: new Date().toISOString() };
  const user = { id: uid, email: profile.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = {
    access_token: [encode({ alg: 'none', typ: 'JWT' }), encode({ ...user, sub: uid, exp }), 'mock-signature'].join('.'),
    refresh_token: 'mock-refresh', expires_in: 3600, expires_at: exp, token_type: 'bearer', user,
  };
  const catalogs: Record<string, unknown[]> = {
    users: [profile],
    branches: [{ id: branch, name: 'Test Branch', is_active: true }],
    suppliers: [{ id: trader, name: 'Test Supplier', branch_id: branch, is_active: true }],
    warehouses: [{ id: stock, name: 'Test Warehouse', branch_id: branch, is_active: true }],
    products: [],
    purchases: [{ id: 'purchase-layout', invoice_number: 'PUR-LAYOUT-01', branch_id: branch, status: 'completed', created_at: new Date().toISOString(), supplier: { name: 'Test Supplier' }, total: 250, paid_amount: 50, returned_amount: 0, is_superseded_purchase_revision: false }],
    raw_materials: [
      { id: 'rice-a', code: 'RICE-01', name: 'Rice', unit_id: 'kg-unit', unit: { symbol: 'kg' }, default_cost: 99, branch_id: branch, is_active: true },
      { id: 'salt-a', code: 'SALT-02', name: 'Salt', unit_id: 'g-unit', unit: { symbol: 'g' }, default_cost: 99, branch_id: branch, is_active: true },
      ...(scanInvoice ? [{ id: 'sugar-a', code: 'SUGAR-03', name: 'سكر', unit_id: 'kg-unit', unit: { symbol: 'kg' }, default_cost: 99, branch_id: branch, is_active: true }] : []),
    ],
  };
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, (ws) => { ws.onMessage(() => {}); });
  // Intercept HTTP(S) only: a same-origin blob: URL is an in-memory local
  // image, not an outgoing network request; WebKit needs to load it normally.
  // All external HTTP(S) requests remain trapped in this isolated fixture.
  await page.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1') return route.continue();
    const json = (value: unknown) => route.fulfill({ json: value });
    if (url.origin !== project) {
      return route.fulfill({ status: 200, contentType: route.request().resourceType() === 'stylesheet' ? 'text/css' : 'application/javascript', body: '' });
    }
    if (url.pathname.endsWith('/token')) return json(session);
    if (url.pathname.endsWith('/auth/v1/user')) return json(user);
    if (/get_login_email$/.test(url.pathname)) return json({ success: true, email: profile.email });
    if (/record_login_success$/.test(url.pathname)) return json({ success: true });
    if(scanInvoice&&url.pathname.endsWith('/create_product_operational')){
      productCreations.push(route.request().postDataJSON());
      const args=route.request().postDataJSON();
      if(args.p_product?.p_branch_id!==branch||args.p_product?.p_sku!=='12345'||coded)return route.fulfill({status:403,json:{message:'Unexpected or duplicate fixture creation'}});
      coded=true;await codingGate;return json({success:true,product_id:codedId,branch_id:branch});
    }
    if(scanInvoice&&url.pathname.endsWith('/products')){
      const inBranch=url.searchParams.get('branch_id')==='eq.'+branch;
      if(!inBranch)return json([]);
      if(url.searchParams.get('id'))return json(coded&&url.searchParams.get('id')==='eq.'+codedId?codedProduct:null);
      if(url.searchParams.get('sku')||url.searchParams.get('barcode'))return json([]);
      return json(coded?[knownProduct,codedProduct]:[knownProduct]);
    }
    if (/(process_purchase|guard_purchase_save|update_purchase_invoice)$/.test(url.pathname)) outboundWrites.push(url.pathname);
    if (recoverPurchase && url.pathname.endsWith('/next_purchase_document_number')) return json({ success: true, number: receipt.invoice_number });
    if (recoverPurchase && url.pathname.endsWith('/guard_purchase_save')) {
      const request = route.request().postDataJSON();
      purchaseRequests.push(request);
      if (request.p_action === 'submit') {
        await submitGate;
        return route.fulfill({ status: 504, json: { message: 'Simulated lost response' } });
      }
      return json(receipt);
    }
    if (url.pathname.endsWith('/raw_material_price_events')) {
      priceReads.push(url);
      const raw = url.searchParams.get('raw_material_id');
      const data = [{ unit_cost: raw === 'eq.rice-a' ? '12.5' : '0' }];
      return json(data);
    }
    return json(catalogs[url.pathname.split('/').pop() || ''] ?? []);
  });
  await page.goto('/#/login');
  await page.locator('#login-username').fill(profile.username);
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  await page.goto('/#/purchases');
  await expect(page.getByTestId('purchases-page')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr');
  const listPanel = page.getByTestId('purchases-table-panel');
  await expect(listPanel.getByTestId('design-pagination')).toBeAttached();
  await expect(listPanel.locator('[aria-busy=false]')).not.toHaveCount(0);
  const searchPanel = page.getByTestId('purchases-search-panel');
  const listSearch = searchPanel.getByRole('searchbox');
  const audit = searchPanel.getByRole('checkbox');
  await expect(listSearch).toBeVisible();
  await expect(audit).toBeVisible();
  const table = page.getByTestId('data-table-scroll');
  await expect(table.getByTestId('premier-ant-table')).toBeVisible();
  await expect(table.getByRole('row').filter({ hasText: 'PUR-LAYOUT-01' })).toBeVisible();
  await expect(page.getByTestId('app-shell')).toHaveAttribute('data-premier-fluid-workspace','true');
  await expect(listSearch).toHaveCSS('border-top-left-radius','10px');
  const tableArea = await table.boundingBox();
  expect(tableArea!.height).toBeLessThan(300);
  const actionCell = table.getByRole('row').filter({hasText:'PUR-LAYOUT-01'}).locator('.premier-ant-actions');
  await expect(actionCell).toBeVisible();
  const actionBox=await actionCell.boundingBox();
  expect(actionBox!.x).toBeGreaterThanOrEqual(tableArea!.x-1);
  expect(actionBox!.x+actionBox!.width).toBeLessThanOrEqual(tableArea!.x+tableArea!.width+1);

  await page.setViewportSize({ width: 390, height: 844 });
  // The explicit list is now the default on reviewed mobile registers.
  await expect(table).toBeVisible();
  const mobileRow = table.getByRole('row').filter({hasText:'PUR-LAYOUT-01'});
  await expect(mobileRow).toContainText('Test Supplier');
  await expect(mobileRow).toContainText(/250/);
  await expect.poll(()=>table.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
  const displayMode = listPanel.getByTestId('data-table-view-toggle');
  await expect(displayMode).toBeVisible();
  await displayMode.getByRole('button').nth(1).click();
  await expect(table).toBeHidden();
  const mobileRecord = listPanel.getByTestId('data-table-mobile-rows').locator('dl').filter({ hasText: 'PUR-LAYOUT-01' });
  await expect(mobileRecord).toBeVisible();
  await expect(mobileRecord).toContainText('Test Supplier');
  await expect(mobileRecord).toContainText(/250/);
  await displayMode.getByRole('button').first().click();
  await expect(table).toBeVisible();
  await expect(mobileRecord).toBeHidden();
  const top = page.getByTestId('page-top-controls');
  await expect(top).toHaveCSS('flex-wrap','nowrap');
  await expect.poll(()=>top.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
  expect(await top.evaluate(el=>el.getBoundingClientRect().width<=document.documentElement.clientWidth+1)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  for(const control of [listSearch,audit]){
    await control.scrollIntoViewIfNeeded();
    expect(await control.evaluate(el=>{const r=el.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return hit===el||el.contains(hit);})).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  const addPurchase = page.getByTestId('page-top-controls').getByTestId('workspace-primary-target')
    .getByRole('button', { name: /^(إضافة|Add)$/ });
  await expect(addPurchase).toBeVisible();
  await addPurchase.click();
  const dialog = page.getByRole('dialog').first();
  if (scanInvoice) {
    await page.setViewportSize({width:390,height:844});
    await dialog.getByTestId('purchase-invoice-image-draft').getByRole('button',{name:'قراءة فاتورة من صورة'}).click();
    const scanPanel=page.getByTestId('purchase-invoice-ocr-popup');
    const localOcrRequests:string[]=[];
    page.context().on('request', request => {if(request.url().includes('/ocr/v7/'))localOcrRequests.push(request.url());});
    await scanPanel.getByLabel('صورة الفاتورة').setInputFiles('tests/fixtures/purchase-ocr-synthetic.png');
    await scanPanel.getByRole('button',{name:'اقرأ الصورة'}).click();
    await expect(scanPanel.getByTestId('ocr-review-grid')).toBeVisible({timeout:90_000});
    await scanPanel.getByText('النص المستخرج (للمراجعة عند الحاجة)',{exact:true}).click();
    const text=scanPanel.getByLabel('النص المستخرج (قابل للتصحيح)');
    await expect(text).toHaveValue(/PURCHASE INVOICE|SKU/);
    await expect(text).toHaveValue(/سكر/);
    const sugar=scanPanel.locator('[data-testid^=ocr-review-row-]').filter({hasText:'سكر'});
    const sku=scanPanel.locator('[data-testid^=ocr-review-row-]').filter({hasText:'12345'});
    await expect(sugar.getByLabel('الكمية')).toHaveValue('2');
    await expect(sugar.getByLabel('سعر الوحدة')).toHaveValue('25.00');
    await expect(sku.getByLabel('الكمية')).toHaveValue('2');
    await expect(sku.getByLabel('سعر الوحدة')).toHaveValue('19.50');
    const approve=scanPanel.getByRole('button',{name:'اعتماد المحدد وإضافته للمسودة فقط'});
    await expect(approve).toBeDisabled();
    await sugar.getByRole('combobox',{name:/الوحدة/}).selectOption('kg');
    const known=scanPanel.locator('[data-testid^=ocr-review-row-]').filter({hasText:'67890'});
    await expect(known.getByLabel('الكمية')).toHaveValue('3');
    await expect(known.getByLabel('سعر الوحدة')).toHaveValue('10.00');
    await expect(known.getByLabel('اختر الصنف المطابق')).toHaveValue('product:'+knownProduct.id);
    await known.getByLabel('الوحدة',{exact:true}).fill('piece');
    // Unmatched SKU is not created automatically. Code it explicitly inside
    // the popup; the actual native request is intercepted by the synthetic fixture.
    await expect(sku.getByLabel('اختر الصنف المطابق')).toHaveValue('');
    expect(productCreations).toHaveLength(0);
    const skuRowId=await sku.getAttribute('data-testid');
    await sku.getByRole('button',{name:'تكويد صنف جديد'}).click();
    const create=scanPanel.getByTestId('ocr-create-item');
    await expect(create.getByLabel('الكود الجديد')).toHaveValue('12345');
    await create.getByLabel('الاسم الجديد').fill('Synthetic Box');
    await create.getByLabel('وحدة المنتج').fill('piece');
    await create.getByLabel('سعر البيع (وليس الشراء)').fill('30');
    await create.getByRole('button',{name:'إنشاء الصنف وربطه'}).click();
    try {
      await expect.poll(()=>productCreations.length).toBe(1);
      await expect(dialog.getByRole('button',{name:'Close'})).toBeDisabled();
      await expect(page.getByRole('dialog',{name:'مراجعة بنود الصورة'}).getByRole('button',{name:'Close'})).toBeDisabled();
      await expect(create.getByRole('button',{name:'إنشاء الصنف وربطه'})).toBeDisabled();
    } finally {releaseCoding();}
    await expect(scanPanel.getByTestId(skuRowId!).getByLabel('اختر الصنف المطابق')).toHaveValue('product:'+codedId);
    expect(productCreations).toHaveLength(1);
    expect(productCreations[0]).toMatchObject({p_product:{p_branch_id:branch,p_sku:'12345',p_sale_price:30},p_items:[]});
    await expect(approve).toBeEnabled();
    await approve.click();
    await expect(approve).toBeDisabled();
    await page.getByRole('dialog',{name:'مراجعة بنود الصورة'}).getByRole('button',{name:'Close'}).click();
    await expect.poll(()=>dialog.locator('select').evaluateAll(els=>els.map(el=>(el as HTMLSelectElement).value))).toEqual(expect.arrayContaining([codedId,knownProduct.id,'sugar-a']));
    await expect(dialog.locator('[data-purchase-raw-quantity]')).toHaveValue('2');
    expect(outboundWrites).toHaveLength(0);
    expect(priceReads).toHaveLength(0);
    expect(localOcrRequests.length).toBeGreaterThan(0);
    expect(localOcrRequests.every(url=>url.startsWith('http://127.0.0.1:4173/ocr/v7/'))).toBeTruthy();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    return;
  }
  const search = dialog.getByRole('searchbox');
  await search.fill('RICE-01');
  await expect(dialog.getByRole('button', { name: /RICE-01/ })).toBeVisible();
  expect(priceReads).toHaveLength(0);
  await search.press('Enter');
  await expect(search).toBeFocused();
  await search.fill('SALT-02');
  await search.press('Enter');
  const quantities = dialog.locator('input[data-purchase-raw-quantity]');
  await expect(quantities).toHaveCount(2);
  await dialog.getByRole('button', { name: /إدخال الكميات|Enter quantities/ }).click();
  await expect(quantities.first()).toBeFocused();
  await quantities.first().press('ArrowDown');
  await expect(quantities.last()).toBeFocused();
  await quantities.last().press('ArrowDown');
  await expect(quantities.last()).toHaveValue('');
  const prices = dialog.locator('input[type="number"]:not([data-purchase-raw-quantity])');
  await expect(prices.first()).toHaveValue('12.5');
  await expect(prices.last()).toHaveValue('0');
  await prices.first().fill('18');
  await expect(prices.first()).toHaveValue('18');
  expect(priceReads.map((url) => url.searchParams.get('branch_id'))).toEqual([`eq.${branch}`, `eq.${branch}`]);
  expect(priceReads.map((url) => url.searchParams.get('limit'))).toEqual(['1', '1']);
  expect(outboundWrites).toEqual([]);

  if (recoverPurchase) {
    await quantities.first().fill('2');
    const save = dialog.getByRole('button', { name: /^(حفظ|Save)$/ });
    const before = (await save.boundingBox())!;
    try {
      await save.click();
      await expect.poll(() => purchaseRequests.filter(request => request.p_action === 'submit').length).toBe(1);
      await expect(save).toHaveAttribute('aria-busy','true');
      await expect(save).toBeDisabled();
      await expect(save.getByText('جارٍ الحفظ…')).toBeVisible();
      const pending = (await save.boundingBox())!;
      expect(pending.width).toBeCloseTo(before.width,0);
      expect(pending.height).toBeCloseTo(before.height,0);
      // Tap the physical location again while the real request is pending.
      await page.mouse.click(pending.x+pending.width/2,pending.y+pending.height/2);
      expect(purchaseRequests.filter(request => request.p_action === 'submit')).toHaveLength(1);
    } finally { releaseSubmit(); }
    await expect(dialog.getByRole('alert')).toContainText(receipt.invoice_number);
    await expect(dialog.getByRole('button', { name: /^(حفظ|Save)$/ })).toBeDisabled();
    await page.reload();
    const resolve = page.getByRole('button', { name: 'تحقّق وأغلق المحاولة لو الفاتورة ما اتسجلتش' });
    await expect(resolve).toBeVisible();
    await resolve.click();
    await expect(page.getByText('الفاتورة مسجلة: ' + receipt.invoice_number)).toBeVisible();
    expect(purchaseRequests.map((request) => request.p_action)).toEqual(['submit', 'resolve']);
    expect(purchaseRequests[1].p_operation_id).toBe(purchaseRequests[0].p_operation_id);
    expect(purchaseRequests[1]).not.toHaveProperty('p_input');
  }
}

for (const language of ['ar', 'en'] as const) {
  test(`Premier purchase layout and quick entry (${language}): no purchase write`, ({ page }) => verifyPurchaseLayout(page, language));
}

test('Premier recovers a saved purchase after a lost response and browser reload', ({ page }) => verifyPurchaseLayout(page, 'ar', true));

test('mobile WebKit scroll layout: actual local Arabic invoice OCR adds only an explicitly reviewed draft line',async({page})=>{
  test.setTimeout(150_000);
  await page.setViewportSize({width:1440,height:900});
  await verifyPurchaseLayout(page,'ar',false,true);
});
