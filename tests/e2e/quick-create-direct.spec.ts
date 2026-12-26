import { ALL_PERMISSIONS } from '../../src/lib/permissionDefs';
import { expect, test } from '@playwright/test';

test('quick create opens the requested form directly without a write', async ({ page }) => {
  const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
  const uid = '00000000-0000-4000-8000-000000000091';
  const branch = '00000000-0000-4000-8000-000000000092';
  const email = 'permissions-fixture@example.test';
  const user = { id: uid, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const session = { access_token: [encode({ alg: 'none', typ: 'JWT' }), encode({ ...user, sub: uid, exp }), 'mock-permissions-signature'].join('.'), refresh_token: 'mock-permissions-refresh', expires_in: 3600, expires_at: exp, token_type: 'bearer', user };
  test.setTimeout(90000);
  let mutations = 0;
  let hideCustomerAging = false;
  await page.addInitScript((branchId) => {
    localStorage.setItem('pos_lang', 'ar');
    localStorage.setItem('pos_lang_preference_locked', '1');
    localStorage.setItem('premier_active_branch', branchId);
    localStorage.setItem('premier_branch_scope_v1', JSON.stringify({ mode: 'selected', selectedIds: [branchId] }));
  }, branch);
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, ws => { ws.onMessage(() => {}); });
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (['127.0.0.1', 'localhost'].includes(url.hostname)) return route.continue();
    if (url.origin !== project) return route.abort();
    const json = (value: unknown) => route.fulfill({ json: value });
    if (url.pathname.endsWith('/token')) return json(session);
    if (url.pathname.endsWith('/auth/v1/user')) return json(user);
    if (url.pathname.endsWith('/get_login_email')) return json({ success: true, email });
    if (url.pathname.endsWith('/record_login_success')) return json({ success: true });
    if (url.pathname.endsWith('/users')) return json([{ id: uid, email, full_name: 'مدير تجريبي', role: 'owner', is_active: true, branch_id: branch, username: 'permissions-fixture' }]);
    if (/\/(customers|warehouses)$/.test(url.pathname) && !['GET','HEAD'].includes(request.method())) { mutations++; return route.abort(); }
    if (url.pathname.endsWith('/warehouses')) return json([{ id: '00000000-0000-4000-8000-000000000093', name: 'CI warehouse', branch_id: branch, is_active: true }, { id: '00000000-0000-4000-8000-000000000098', name: 'CI destination warehouse', branch_id: branch, is_active: true }]);
    if (url.pathname.endsWith('/customers')) return route.fulfill({ status:200,contentType:'application/json',headers:{'content-range':'0-0/1'},body:JSON.stringify([{id:'00000000-0000-4000-8000-000000000099',name:'CI customer due',branch_id:branch,customer_type:'customer',phone:'012345',balance:75,created_at:'2026-01-01T00:00:00Z'}]) });
    if (url.pathname.endsWith('/suppliers')) return route.fulfill({status:200,contentType:'application/json',headers:{'content-range':'0-0/1'},body:JSON.stringify([{id:'00000000-0000-4000-8000-000000000094',name:'CI supplier',branch_id:branch,balance:125,created_at:'2026-01-01T00:00:00Z'}])});
    if (url.pathname.endsWith('/products')) return json([{ id: '00000000-0000-4000-8000-000000000095', name: 'CI product', branch_id: branch, is_active: true }]);
    if (url.pathname.endsWith('/raw_materials')) return json([{ id: '00000000-0000-4000-8000-000000000096', name: 'CI material', branch_id: branch, unit_id: '00000000-0000-4000-8000-000000000097', is_active: true }]);
    if (url.pathname.endsWith('/roles')) {
      if (request.method() !== 'GET') { mutations++; return route.abort(); }
      return json([{role: 'owner', name_ar: 'مدير تجريبي', name_en: 'Fixture owner', scope: 'global', permissions: ALL_PERMISSIONS, is_active: true}]);
    }
    if (url.pathname.endsWith('/branches')) return json([{ id: branch, name: 'فرع تجريبي', is_active: true, organization_id: branch }]);
    if (url.pathname.endsWith('/organizations') || url.pathname.endsWith('/rpc/get_branch_business_runtime')) return json({ id: branch, name: 'Fixture restaurant', business_type: 'restaurant', business_profile: {} });
    if (url.pathname.endsWith('/subscription_status')) return json({ expired: false });
    if (url.pathname.endsWith('/get_ar_aging')) return json(hideCustomerAging ? [] : [{ customer_id: '00000000-0000-4000-8000-000000000099', name: 'CI customer due', phone: '012345', open_amount: 75, bucket_0_30: 75, bucket_31_60: 0, bucket_61_90: 0, bucket_90_plus: 0 }]);
    if (url.pathname.endsWith('/get_ap_aging')) return json([{ supplier_id: '00000000-0000-4000-8000-000000000094', name: 'CI supplier due', phone: '054321', open_amount: 125, bucket_0_30: 125, bucket_31_60: 0, bucket_61_90: 0, bucket_90_plus: 0 }]);
    if (/\/rpc\/.*(?:guard.*payment|payment.*guard|record.*payment|post.*payment)/.test(url.pathname)) { mutations++; return route.abort(); }
    if (url.pathname.endsWith('/get_current_business_day')) return json({ success: true, business_date: '2026-01-15' });
    if (url.pathname.endsWith('/settings')) return json({ id: 1, currency: 'EGP', tax_enabled: true, tax_rate: 14, language: 'ar', theme: 'light' });
    if (url.pathname.endsWith('/measurement_units')) return json([{ id: '00000000-0000-4000-8000-000000000097', name: 'KG', symbol: 'kg', is_active: true }]);
    if (/\/(?:purchases|warehouse_transfers|stock_counts|rpc\/post_shift_expense|rpc\/.*(?:create|process|save))$/.test(url.pathname) && !['GET','HEAD'].includes(request.method())) { mutations++; return route.abort(); }
    return json([]);
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/login');
  await page.locator('#login-username').fill('permissions-fixture');
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  for (const path of ['purchases','transfers','stock-counts','customers','warehouses','expenses']) {
    await test.step('Open and cancel '+path, async () => {
      if (path === 'expenses') {
        await page.getByTestId('header-quick-new').click();
        await page.getByRole('button', {name:'مصروف جديد'}).click();
      } else {
        await page.goto('/#/'+path+'?new=1');
      }
      const dialog = page.getByRole('dialog');
      await expect(dialog, 'Expected creation form on '+path).toBeVisible({timeout:15000});
      await expect(dialog.getByRole('button',{name:/حفظ|Save/i}).first()).toBeVisible();
      await expect(page).toHaveURL(new RegExp('#/'+path+'$'));
      if (path === 'expenses') {
        await expect(dialog.locator('input[type=date]')).toHaveValue('2026-01-15');
        await expect(dialog.getByText(/فرع التسجيل:/)).toContainText('فرع تجريبي');
        await dialog.locator('input[type=number]').fill('12.5');
        await page.evaluate(() => { window.location.hash = '/expenses?new=1'; });
        await expect(page).toHaveURL(/#\/expenses$/);
        await expect(dialog.locator('input[type=number]')).toHaveValue('12.5');
      }
      await dialog.getByRole('button',{name:/إلغاء|Cancel/}).last().click();
      await expect(dialog).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp('#/'+path+'$'));
    });
  }
  for (const [label, party, amount, action] of [
    ['تحصيل عميل', 'CI customer due', '75', /تحصيل|Collect/i],
    ['سداد مورد', 'CI supplier due', '125', /دفع لمورد|Pay Supplier/i],
  ] as const) {
    await test.step('Open scoped payment chooser: '+label, async () => {
      await page.getByTestId('header-quick-new').click();
      await page.getByRole('button', {name:label, exact:true}).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({timeout:15000});
      await expect(dialog.getByText(/فرع التسجيل:/)).toContainText('فرع تجريبي');
      const next = dialog.getByRole('button',{name:'متابعة',exact:true});
      await expect(next).toBeDisabled();
      await dialog.getByTestId('payment-party-search').fill(party);
      const picker = dialog.getByRole('combobox');
      await expect(picker.locator('option').last()).toContainText(party);
      await picker.selectOption({index:1});
      await expect(next).toBeEnabled();
      await next.click();
      await expect(dialog.getByText(party,{exact:true})).toBeVisible();
      await expect(dialog.locator('input[type=number]')).toHaveValue(amount);
      await expect(dialog.getByRole('button',{name: action})).toBeVisible();
      await dialog.locator('input[type=number]').fill('17.5');
      await page.evaluate((kind) => { window.location.hash = kind === 'ap' ? '/payments?view=ap&new=1' : '/payments?new=1'; }, label === 'سداد مورد' ? 'ap' : 'ar');
      await expect(page).toHaveURL(label === 'سداد مورد' ? /#\/payments\?view=ap$/ : /#\/payments$/);
      await expect(dialog.locator('input[type=number]')).toHaveValue('17.5');
      await expect(dialog.getByRole('button',{name: action})).toBeVisible();
      await dialog.getByRole('button',{name:/إلغاء|Cancel/}).last().click();
      await expect(dialog).toHaveCount(0);
    });
  }
  for (const [pagePath,displayName,testId,partyId,agingName,amount,kind] of [
    ['customers','CI customer due','customer-detail-collect','00000000-0000-4000-8000-000000000099','CI customer due','75','ar'],
    ['suppliers','CI supplier','supplier-detail-pay','00000000-0000-4000-8000-000000000094','CI supplier due','125','ap'],
  ] as const) {
    await test.step('Contextual verified party '+kind,async()=>{
      await page.goto('/#/'+pagePath);
      await page.getByText(displayName,{exact:true}).first().click();
      const drawer=page.getByRole('dialog');
      const link=drawer.getByTestId(testId);
      await expect(link).toBeVisible();
      await link.click();
      const dialog=page.getByRole('dialog');
      await expect(dialog.getByRole('combobox')).toHaveValue(partyId);
      await expect(page).toHaveURL(kind==='ar'?/#\/payments$/:/#\/payments\?view=ap$/);
      await dialog.getByRole('button',{name:'متابعة',exact:true}).click();
      await expect(dialog.getByText(agingName,{exact:true})).toBeVisible();
      await expect(dialog.locator('input[type=number]')).toHaveValue(amount);
      await dialog.getByRole('button',{name:/إلغاء|Cancel/}).last().click();
      await expect(dialog).toHaveCount(0);
      // Direct, untrusted URL identity cannot select an outstanding party, and
      // consumed drawer state cannot bleed into a later generic shortcut.
      await page.evaluate((currentKind)=>{window.location.hash=currentKind==='ar'?'/payments?new=1&party=00000000-0000-4000-8000-000000000099&amount=999':'/payments?view=ap&new=1&party=00000000-0000-4000-8000-000000000094&amount=999';},kind);
      await expect(dialog.getByRole('combobox')).toHaveValue('');
      await expect(dialog.getByRole('button',{name:'متابعة',exact:true})).toBeDisabled();
      await dialog.getByRole('button',{name:/إلغاء|Cancel/}).last().click();
      await expect(dialog).toHaveCount(0);
    });
  }
  await test.step('A newly settled party cannot preselect from stale drawer context',async()=>{
    await page.goto('/#/customers');
    await page.getByText('CI customer due',{exact:true}).first().click();
    const link=page.getByTestId('customer-detail-collect');
    await expect(link).toBeVisible();
    hideCustomerAging=true;
    await link.click();
    const dialog=page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button',{name:'متابعة',exact:true})).toBeDisabled();
    await expect(dialog.getByRole('combobox')).toHaveValue('');
    await dialog.getByRole('button',{name:/إلغاء|Cancel/}).last().click();
    await expect(dialog).toHaveCount(0);
  });
  await page.goto('/#/sales');
  const search = page.getByTestId('sales-search');
  await search.fill('POS-00123');
  await page.getByTestId('sales-global-invoice-search').check();
  await expect(search).toHaveValue('POS-00123');
  await page.getByTestId('sales-global-invoice-search').uncheck();
  await expect(search).toHaveValue('POS-00123');
  expect(mutations).toBe(0);
});
