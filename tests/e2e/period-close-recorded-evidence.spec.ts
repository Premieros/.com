import { expect, test, type Page } from '@playwright/test';

const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const uid = '00000000-0000-0000-0000-000000000081';
const branch = '00000000-0000-0000-0000-000000000082';
const savedCloses = [
  { business_date: '2026-11-01', closed_at: '2026-11-01T20:00:00Z', snapshot_available: true, net_sales: 128.25 },
  { business_date: '2026-11-02', closed_at: '2026-11-02T20:00:00Z', snapshot_available: false, net_sales: null },
];

async function login(page: Page, financial = true, evidence: () => unknown = () => savedCloses) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const email = 'period-close-fixture@example.test';
  const user = { id: uid, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = {
    access_token: [encode({ alg: 'none', typ: 'JWT' }), encode({ ...user, sub: uid, exp }), 'mock-statement-signature'].join('.'),
    refresh_token: 'mock-statement-refresh', expires_in: 3600, expires_at: exp, token_type: 'bearer', user,
  };
  const calls: Record<string, unknown>[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('pos_lang', 'en');
    localStorage.setItem('pos_lang_preference_locked', '1');
  });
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
    if (url.pathname.endsWith('/users')) return json([{ id: uid, email, full_name: 'Period Close Fixture', role: financial ? 'super_admin' : 'fixture_directory', is_active: true, branch_id: branch, username: 'period-close-fixture' }]);
    if (url.pathname.endsWith('/roles')) return json([{ role: 'fixture_directory', name_ar: 'موظف', name_en: 'Directory Clerk', is_active: true, scope: 'global', permissions: ['dashboard.view', 'customers.view', 'reports.view'] }]);
    if (url.pathname.endsWith('/branches')) return json([{ id: branch, name: 'Period Close Test Branch', is_active: true, organization_id: '00000000-0000-0000-0000-000000000083' }]);
    if (url.pathname.endsWith('/rpc/get_branch_business_runtime')) return json({ business_type: 'restaurant', business_profile: null });
    if (url.pathname.endsWith('/get_closed_day_detail')) {
      const request = route.request().postDataJSON();
      calls.push(request);
      return json(request.p_business_date === '2026-11-02'
        ? { status: 'historical_detail_unavailable' }
        : { status: 'recorded', captured_at: '2026-11-03T11:30:00Z', rows: [{source_id:'first', evidence:{invoice_number:'CLOSED-1',product_name:'Old product',product_name_source:'posting',warehouse_name:'Old warehouse',warehouse_name_source:'capture',quantity:2,total:20}}], next_cursor: null });
    }
    if (url.pathname.endsWith('/get_period_close_recorded_evidence')) {
      calls.push(route.request().postDataJSON() as Record<string, unknown>);
      return json(evidence());
    }
    return json([]);
  });
  await page.goto('/#/login');
  await page.locator('#login-username').fill('period-close-fixture');
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  return calls;
}

test('monthly evidence loads only the selected branch and distinguishes missing snapshots', async ({ page }) => {
  const calls = await login(page);
  await page.goto('/#/reports/period-documents?month=2026-11&type=recorded_closes');
  await expect(page.getByRole('heading', { name: 'Period close evidence' })).toBeVisible();
  const evidence = page.getByTestId('period-close-documents');
  await expect(evidence.getByText('Period Close Test Branch', { exact: true })).toBeVisible();
  await expect(evidence.getByText('EGP', { exact: true })).toBeVisible();
  expect(calls).toEqual([]);
  await page.getByRole('button', { name: 'Load close evidence' }).click();
  await expect(page.getByRole('row', { name: /2026-11-01/ })).toContainText('128.25 EGP');
  await expect(page.getByRole('row', { name: /2026-11-02/ })).toContainText('Unavailable');
  expect(calls).toEqual([{ p_branch_id: branch, p_from_date: '2026-11-01', p_to_date: '2026-11-30' }]);
  const header = page.getByTestId('app-header');
  await expect(header.getByTestId('page-title')).toHaveText('Period close evidence');
  const tools = page.getByTestId('page-top-controls');
  await expect(tools.getByTestId('workspace-actions').locator('summary')).toHaveCount(0);
  await expect(tools.getByRole('combobox', { name: 'Review document type' })).toHaveValue('recorded_closes');
  await tools.getByRole('button', { name: 'Back to month review' }).click();
  await expect(page.getByTestId('month-review-picker')).toHaveValue('2026-11');
});

test('a limited-history user cannot load a full-month evidence report from a direct URL', async ({ page }) => {
  const calls = await login(page, false);
  await page.goto('/#/reports/period-documents?month=2026-11&type=recorded_closes');
  await expect(page.getByRole('alert')).toContainText('outside permitted history');
  await expect(page.getByRole('button', { name: 'Load close evidence' })).toHaveCount(0);
  expect(calls).toEqual([]);
});

test('invalid financial evidence stays hidden and can be retried', async ({ page }) => {
  let response: unknown = [
    { ...savedCloses[0], net_sales: '128.25' },
    savedCloses[1],
  ];
  await login(page, true, () => response);
  await page.goto('/#/reports/period-documents?month=2026-11&type=recorded_closes');
  const load = page.getByRole('button', { name: 'Load close evidence' });
  await load.click();
  await expect(page.getByRole('alert')).toContainText('Could not load close evidence');
  await expect(page.getByRole('row', { name: /2026-11-01/ })).toHaveCount(0);

  response = [{ ...savedCloses[0], closed_at: 'invalid' }];
  await load.click();
  await expect(page.getByRole('alert')).toContainText('Could not load close evidence');
  await expect(page.getByRole('row', { name: /2026-11-01/ })).toHaveCount(0);

  response = [savedCloses[0], savedCloses[0]];
  await load.click();
  await expect(page.getByRole('alert')).toContainText('Could not load close evidence');
  await expect(page.getByRole('row', { name: /2026-11-01/ })).toHaveCount(0);

  response = savedCloses;
  await load.click();
  await expect(page.getByRole('row', { name: /2026-11-01/ })).toContainText('128.25');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('saved detail stays separate from missing historical detail', async ({ page }) => {
  const calls = await login(page);
  await page.goto('/#/reports/period-documents?month=2026-11&type=recorded_closes');
  await page.getByRole('button', { name: 'Load close evidence' }).click();
  await page.getByLabel('Detail day').selectOption('2026-11-01');
  await page.getByRole('button', { name: 'Load saved details' }).click();
  await expect(page.getByRole('row', { name: /CLOSED-1/ })).toContainText('Old warehouse');
  await expect(page.getByText('At posting', { exact: true })).toBeVisible();
  await expect(page.getByText('At capture', { exact: true })).toBeVisible();
  await expect(page.getByText(/Details captured:/)).toBeVisible();
  expect(calls[1]).toEqual({ p_branch_id: branch, p_business_date: '2026-11-01', p_kind: 'sale_item', p_after: null });
  await page.getByLabel('Detail day').selectOption('2026-11-02');
  await expect(page.getByText('Old warehouse')).toHaveCount(0);
  await page.getByRole('button', { name: 'Load saved details' }).click();
  await expect(page.getByRole('status')).toContainText('Current data will not be used');
});
