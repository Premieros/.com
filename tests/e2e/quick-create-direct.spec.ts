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
  let mutations = 0;
  await page.addInitScript(() => {
    localStorage.setItem('pos_lang', 'ar');
    localStorage.setItem('pos_lang_preference_locked', '1');
  });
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
    if (url.pathname.endsWith('/users')) return json([{ id: uid, email, full_name: 'مدير تجريبي', role: 'super_admin', is_active: true, branch_id: branch, username: 'permissions-fixture' }]);
    if (url.pathname.endsWith('/warehouses')) return json([{ id: '00000000-0000-4000-8000-000000000093', name: 'CI warehouse', branch_id: branch, is_active: true }]);
    if (url.pathname.endsWith('/suppliers')) return json([{ id: '00000000-0000-4000-8000-000000000094', name: 'CI supplier', branch_id: branch }]);
    if (url.pathname.endsWith('/products')) return json([{ id: '00000000-0000-4000-8000-000000000095', name: 'CI product', branch_id: branch, is_active: true }]);
    if (url.pathname.endsWith('/raw_materials')) return json([{ id: '00000000-0000-4000-8000-000000000096', name: 'CI material', branch_id: branch, unit_id: '00000000-0000-4000-8000-000000000097', is_active: true }]);
    if (url.pathname.endsWith('/roles')) {
      if (request.method() !== 'GET') { mutations++; return route.abort(); }
      return json([{role: 'fixture_role', name_ar: 'دور تجريبي', name_en: 'Fixture role', scope: 'branch', branch_id: branch, permissions: ['products.view'], is_active: true}]);
    }
    if (url.pathname.endsWith('/branches')) return json([{ id: branch, name: 'فرع تجريبي', is_active: true, organization_id: branch }]);
    if (url.pathname.endsWith('/organizations')) return json([{ id: branch, business_type: 'restaurant', business_profile: null }]);
    if (/\/(?:purchases|warehouse_transfers|stock_counts|rpc\/.*(?:create|process|save))$/.test(url.pathname) && !['GET','HEAD'].includes(request.method())) { mutations++; return route.abort(); }
    return json([]);
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/login');
  await page.locator('#login-username').fill('permissions-fixture');
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  for (const path of ['purchases','transfers','stock-counts']) {
    await page.goto('/#/'+path+'?new=1');
    await expect(page.getByRole('dialog')).toBeVisible({timeout:15000});
    await expect(page).toHaveURL(new RegExp('#/'+path+'$'));
    await page.getByRole('dialog').getByRole('button',{name:/إلغاء|Cancel/}).last().click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp('#/'+path+'$'));
  }
  await page.goto('/#/sales');
  const search = page.getByTestId('sales-search');
  await search.fill('POS-00123');
  await page.getByTestId('sales-global-invoice-search').check();
  await expect(search).toHaveValue('POS-00123');
  await page.getByTestId('sales-global-invoice-search').uncheck();
  await expect(search).toHaveValue('POS-00123');
  expect(mutations).toBe(0);
});
