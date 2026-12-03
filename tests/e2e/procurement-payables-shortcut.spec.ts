import { expect, test, type Page } from '@playwright/test';

const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const uid = '00000000-0000-0000-0000-000000000081';
const branch = '00000000-0000-0000-0000-000000000082';
const otherBranch = '00000000-0000-0000-0000-000000000084';

async function login(page: Page, accounting = true) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const email = 'payables-fixture@example.test';
  const user = { id: uid, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = {
    access_token: [encode({ alg: 'none', typ: 'JWT' }), encode({ ...user, sub: uid, exp }), 'mock-payables-signature'].join('.'),
    refresh_token: 'mock-payables-refresh', expires_in: 3600, expires_at: exp, token_type: 'bearer', user,
  };
  const calls: Record<string, unknown>[] = [];
  const histories: URL[] = [];
  await page.addInitScript((foreignBranch) => {
    localStorage.setItem('pos_lang', 'en');
    localStorage.setItem('pos_lang_preference_locked', '1');
    localStorage.setItem('premier_branch_scope_v1', JSON.stringify({ mode: 'selected', selectedIds: [foreignBranch] }));
  }, otherBranch);
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, (ws) => { ws.onMessage(() => {}); });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (['127.0.0.1', 'localhost'].includes(url.hostname)) return route.continue();
    const json = (value: unknown) => route.fulfill({ json: value });
    if (url.origin !== project) {
      return route.fulfill({ status: 200, contentType: route.request().resourceType() === 'stylesheet' ? 'text/css' : 'application/javascript', body: '' });
    }
    if (url.pathname.endsWith('/token')) return json(session);
    if (url.pathname.endsWith('/auth/v1/user')) return json(user);
    if (url.pathname.endsWith('/get_login_email')) return json({ success: true, email });
    if (url.pathname.endsWith('/record_login_success')) return json({ success: true });
    if (url.pathname.endsWith('/users')) return json([{ id: uid, email, full_name: 'Payables Fixture', role: accounting ? 'super_admin' : 'fixture_directory', is_active: true, branch_id: branch, username: 'payables-fixture' }]);
    if (url.pathname.endsWith('/roles')) return json([{ role: 'fixture_directory', name_ar: 'موظف', name_en: 'Directory Clerk', is_active: true, scope: 'global', permissions: ['dashboard.view', 'purchases.view'] }]);
    if (url.pathname.endsWith('/branches')) return json([{ id: branch, name: 'Payables Test Branch', is_active: true }]);
    if (url.pathname.endsWith('/get_ar_aging') || url.pathname.endsWith('/get_ap_aging')) {
      calls.push({ ...route.request().postDataJSON(), rpc: url.pathname.slice(url.pathname.lastIndexOf('/') + 1) });
      return json([]);
    }
    if (url.pathname.endsWith('/supplier_payments')) histories.push(url);
    return json([]);
  });
  await page.goto('/#/login');
  await page.getByRole('button', { name: /^(دخول|Sign in)$/i }).click();
  await page.locator('#login-username').fill('payables-fixture');
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  return { calls, histories };
}

test('procurement payables opens supplier view and its native tabs stay shareable', async ({ page }) => {
  const { calls, histories } = await login(page);
  await page.goto('/#/procurement-center');
  await page.getByTestId('procurement-center-payables').click();
  await expect(page.getByTestId('payments-ap-table-panel')).toBeVisible();
  await expect(page.getByTestId('payments-ar-table-panel')).toHaveCount(0);
  await expect.poll(() => calls.length).toBeGreaterThan(0);
  await expect.poll(() => histories.length).toBeGreaterThan(0);
  expect(calls.every((call) => call.rpc === 'get_ap_aging' && call.p_branch_id === branch)).toBe(true);
  expect(histories.every((url) => url.searchParams.get('branch_id')?.includes(branch) && !url.searchParams.get('branch_id')?.includes(otherBranch))).toBe(true);
  const direct = '/#/payments?view=ap&branch_id=' + otherBranch;
  await page.goto(direct);
  await expect(page.getByTestId('payments-ap-table-panel')).toBeVisible();
  await expect.poll(() => calls.length).toBeGreaterThan(1);
  expect(calls.every((call) => call.p_branch_id === branch)).toBe(true);
  await page.getByRole('button', { name: 'Customer Payments', exact: true }).click();
  await expect(page.getByTestId('payments-ar-table-panel')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('payments-ap-table-panel')).toBeVisible();
});

test('without accounting permission payables is hidden and direct URL does not read balances', async ({ page }) => {
  const { calls, histories } = await login(page, false);
  await page.goto('/#/procurement-center');
  await expect(page.getByTestId('procurement-center-navigation')).toBeVisible();
  await expect(page.getByTestId('procurement-center-payables')).toHaveCount(0);
  await page.goto('/#/procurement-center?page=%2Fpayments&view=ap');
  await expect(page.getByTestId('procurement-center-navigation')).toBeVisible();
  await expect(page.getByTestId('payments-ap-table-panel')).toHaveCount(0);
  await page.goto('/#/payments?view=ap&branch_id=' + otherBranch);
  await expect(page).toHaveURL(/#\/dashboard$/);
  await expect(page.getByTestId('payments-ap-table-panel')).toHaveCount(0);
  expect(calls).toEqual([]);
  expect(histories).toEqual([]);
});

test('finance opens each payment ledger in its own view and administration links directly to system health', async ({ page }) => {
  const { calls } = await login(page);
  await page.goto('/#/finance');
  await page.getByTestId('finance-center-supplier-payments').click();
  await expect(page.getByTestId('payments-ap-table-panel')).toBeVisible();
  await expect.poll(() => calls.length).toBeGreaterThan(0);
  expect(calls.every(call => call.rpc === 'get_ap_aging' && call.p_branch_id === branch)).toBe(true);

  await page.goto('/#/finance');
  await page.getByTestId('finance-center-collections').click();
  await expect(page.getByTestId('payments-ar-table-panel')).toBeVisible();

  await page.goto('/#/administration');
  await page.getByTestId('admin-center-system-health').click();
  await expect(page.getByRole('heading', { name: 'Operational System Health' })).toBeVisible();
});
