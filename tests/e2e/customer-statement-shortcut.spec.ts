import { expect, test, type Page, type Route } from '@playwright/test';

const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const uid = '00000000-0000-0000-0000-000000000081';
const branch = '00000000-0000-4000-8000-000000000082';
const customer = '00000000-0000-4000-8000-000000000083';
const otherBranchCustomer = '00000000-0000-0000-0000-000000000084';
const label = 'Statement Fixture Customer';
const invoice = '12345678-0000-4000-8000-000000000085';
const line = 86;
const ledgerDate = '2026-12-01';

async function login(page: Page, financial = true, restaurant = false, withInvoice = false) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const email = 'statement-fixture@example.test';
  const user = { id: uid, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = {
    access_token: [encode({ alg: 'none', typ: 'JWT' }), encode({ ...user, sub: uid, exp }), 'mock-statement-signature'].join('.'),
    refresh_token: 'mock-statement-refresh', expires_in: 3600, expires_at: exp, token_type: 'bearer', user,
  };
  const calls: Record<string, unknown>[] = [];
  const scopedReads: URL[] = [];
  const invoiceReads: URL[] = [];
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
    if (url.pathname.endsWith('/users')) return json([{ id: uid, email, full_name: 'Statement Fixture', role: financial ? 'super_admin' : 'fixture_directory', is_active: true, branch_id: branch, username: 'statement-fixture' }]);
    if (url.pathname.endsWith('/roles')) return json([{ role: 'fixture_directory', name_ar: 'موظف', name_en: 'Directory Clerk', is_active: true, scope: 'global', permissions: ['dashboard.view', 'customers.view', 'reports.view'] }]);
    if (url.pathname.endsWith('/branches')) return json([{ id: branch, name: 'Statement Test Branch', is_active: true, organization_id: restaurant ? branch : undefined }]);
    if (restaurant && url.pathname.endsWith('/rpc/get_branch_business_runtime')) return json({ business_type: 'restaurant', business_profile: null });
    if (url.pathname.endsWith('/customers')) {
      const id = url.searchParams.get('id');
      if (id) scopedReads.push(url);
      return json(!id || id === `eq.${customer}`
        ? [{ id: customer, name: label, phone: '01000000081', branch_id: branch, balance: 12, customer_type: 'customer' }]
        : []);
    }
    if (url.pathname.endsWith('/get_party_statement')) {
      calls.push(route.request().postDataJSON() as Record<string, unknown>);
      return json({ party_id: customer, side: 'ar', opening: 0, rows: [{
        line_id: withInvoice ? line : 'ledger-1', entry_date: ledgerDate, entry_number: 'FIXTURE-INV-1',
        reference_type: 'sale', reference_number: '#101', description: 'Scoped fixture accounting movement',
        debit: 12, credit: 0, balance: 12,
      }] });
    }
    if (withInvoice && url.pathname.endsWith('/journal_entry_lines')) {
      invoiceReads.push(url);
      const expected = {
        id: line, customer_id: customer, 'entry.branch_id': branch,
        'entry.entry_date': ledgerDate, 'entry.reference_type': 'sale',
      };
      return json(Object.entries(expected).every(([name, value]) => url.searchParams.get(name) === 'eq.' + value)
        ? [{ entry: { reference_id: invoice } }] : []);
    }
    if (withInvoice && url.pathname.endsWith('/sales') && url.searchParams.get('id') === 'eq.' + invoice) {
      invoiceReads.push(url);
      if (url.searchParams.get('is_archived') !== 'eq.false' ||
          !['eq.' + branch, 'in.(' + branch + ')'].includes(url.searchParams.get('branch_id') || '')) return json([]);
      return json([{ id: invoice, invoice_number: '#101', branch_id: branch, customer_id: customer,
        subtotal: 12, total: 12, discount_amount: 0, tax_amount: 0, refunded_amount: 0, paid_amount: 12,
        payment_method: 'cash', status: 'completed', created_at: ledgerDate + 'T12:00:00Z', is_archived: false, sale_items: [],
      }]);
    }
    return json([]);
  });
  await page.goto('/#/login');
  await page.locator('#login-username').fill('statement-fixture');
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  await page.getByTestId('app-header').waitFor({ state: 'visible' });
  await page.getByTestId('page-progress-loader').waitFor({ state: 'hidden' }).catch(() => {});
  return { calls, scopedReads, invoiceReads };
}

test('opening a registered customer statement uses one validated branch-scoped party and date window', async ({ page }) => {
  const { calls, scopedReads } = await login(page);
  await page.goto('/#/customers');
  await page.getByRole('heading', { name: label }).click();
  const shortcut = page.getByTestId('customer-detail-statement');
  await expect(shortcut).toBeVisible();
  expect(calls).toHaveLength(0);
  await shortcut.click();
  await expect(page).toHaveURL(new RegExp(`#\\/reports\\/view\\?section=financial&view=party_statement&customer=${customer}`));
  await expect(page.getByTestId('customer-statement-preset')).toContainText(label);
  await expect(page.getByText('Scoped fixture accounting movement')).toBeVisible();
  expect(scopedReads).toHaveLength(1);
  expect(scopedReads[0].searchParams.get('branch_id')).toBe(`eq.${branch}`);
  expect(scopedReads[0].searchParams.get('id')).toBe(`eq.${customer}`);
  expect(scopedReads[0].searchParams.get('limit')).toBe('1');
  expect(calls).toHaveLength(1);
  const urlParams = new URL(page.url()).hash.split('?')[1];
  const dates = new URLSearchParams(urlParams);
  expect(calls[0]).toMatchObject({ p_branch_id: branch, p_party_id: customer, p_side: 'ar', p_from_date: dates.get('from'), p_to_date: dates.get('to') });
});

test('an unavailable customer preset does not fall back to a broad financial query', async ({ page }) => {
  const { calls, scopedReads } = await login(page);
  await page.goto(`/#/reports/view?section=financial&view=party_statement&customer=${otherBranchCustomer}&from=2026-11-27&to=2026-12-03`);
  await page.getByTestId('financial-reports-page').waitFor({ state: 'visible' });
  await expect(page.getByTestId('customer-statement-preset')).toContainText('Customer unavailable in the selected branch.');
  expect(scopedReads).toHaveLength(1);
  expect(scopedReads[0].searchParams.get('branch_id')).toBe(`eq.${branch}`);
  expect(scopedReads[0].searchParams.get('id')).toBe(`eq.${otherBranchCustomer}`);
  expect(calls).toEqual([]);
});

test('without financial permission the shortcut is hidden and a direct URL stays blocked', async ({ page }) => {
  const { calls, scopedReads } = await login(page, false);
  await page.goto('/#/customers');
  await page.getByRole('heading', { name: label }).click();
  await expect(page.getByTestId('customer-detail-statement')).toHaveCount(0);
  await page.goto(`/#/reports/view?section=financial&view=party_statement&customer=${customer}&from=2026-11-27&to=2026-12-03`);
  await expect(page.getByRole('alert')).toContainText('Report unavailable for your permissions');
  expect(scopedReads).toEqual([]);
  expect(calls).toEqual([]);
});


test('a previous statement response cannot render after the preset changes', async ({ page }) => {
  await login(page);
  let held: Route | undefined;
  await page.route('**/rest/v1/rpc/get_party_statement', route => { held = route; });
  const report = (id: string) => `/reports/view?section=financial&view=party_statement&customer=${id}&from=2026-11-27&to=2026-12-03`;
  await page.goto(`/#${report(customer)}`);
  await expect.poll(() => Boolean(held)).toBeTruthy();
  await page.evaluate((hash) => { location.hash = hash; }, report(otherBranchCustomer));
  await expect(page.getByTestId('customer-statement-preset')).toContainText('Customer unavailable in the selected branch.');
  await held!.fulfill({ json: { opening: 0, rows: [{ line_id: 'stale', entry_date: '2026-12-01', entry_number: 'STALE-FIXTURE', description: 'Stale fixture must not render', debit: 4, credit: 0, balance: 4 }] } });
  await expect(page.getByText('Stale fixture must not render')).toHaveCount(0);
});

test('financial filters open without pushing report data down on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await login(page);
  await page.goto(`/#/reports/view?section=financial&view=party_statement&customer=${customer}&from=2026-11-27&to=2026-12-03`);
  const filters = page.getByTestId('workspace-filters');
  const panel = page.getByTestId('financial-reports-filters');
  const row = page.getByText('Scoped fixture accounting movement');
  await expect(row).toBeVisible();
  await expect(panel).toBeHidden();
  const before = await row.boundingBox();
  await filters.locator('summary').click();
  await expect(panel).toBeVisible();
  expect((await row.boundingBox())?.y).toBe(before?.y);
  const date = panel.locator('input[type=date]').first();
  const bounds = await date.boundingBox();
  expect(bounds?.x).toBeGreaterThanOrEqual(0);
  expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(390);
  await date.press('Escape');
  await expect(panel).toBeHidden();
  await expect(filters.locator('summary')).toBeFocused();
});

test('catalog places search, add, filters and import at the top of the page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await login(page);
  await page.goto('/#/products');
  await expect(page.getByTestId('products-table-panel')).toBeVisible();
  const pageTools = page.getByTestId('page-top-controls');
  const actions = pageTools.getByTestId('workspace-actions');
  await expect(actions.locator('summary')).toHaveCount(0);
  await expect(actions.getByTestId('products-search')).toBeVisible();
  await expect(actions.getByTestId('products-add')).toBeVisible();
  const filters = pageTools.getByTestId('workspace-filters');
  const sort = filters.getByRole('combobox', { name: 'Sort products' });
  await expect(sort).toBeHidden();
  await filters.locator('summary').click();
  await sort.selectOption('name');
  await expect(filters.locator('[data-filter-active]')).toHaveCount(1);
  await sort.press('Escape');
  await expect(sort).toBeHidden();
  await actions.getByTestId('products-tools').click();
  await expect(page.getByRole('dialog', { name: 'Catalog tools' }).getByTestId('products-import-button')).toBeVisible();
});

test('kitchen full-screen mode hides the app frame and restores it with Escape', async ({ page }) => {
  await login(page, true, true);
  await page.route(`${project}/rest/v1/rpc/get_kitchen_transfer_notices`, route =>
    route.fulfill({ json: { success: true, rows: [] } }));
  await page.goto('/#/kitchen-display');
  await expect(page.getByTestId('kitchen-display')).toBeVisible();
  const header = page.getByTestId('app-header');
  const sidebar = page.getByTestId('app-sidebar');
  await expect(header).toBeVisible();
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect(header).toBeHidden();
  await expect(sidebar).toBeHidden();
  const exit = page.getByRole('button', { name: 'Exit full screen' });
  await expect(exit).toBeFocused();
  await exit.press('Escape');
  await expect(header).toBeVisible();
  await expect(page.getByRole('button', { name: 'Full screen', exact: true })).toBeFocused();
});


test('mobile WebKit scroll layout: kitchen bell activates on a gesture and rings once for a recorded new send', async ({ page }) => {
  // This is a fully synthetic queue. Instrument only audio scheduling and
  // model a blocked autoplay / deliberate click to exercise browser events.
  await page.addInitScript(() => {
    let deliberate = false;
    const starts: number[] = [];
    (window as unknown as Window & { __kdsBellStarts: number[] }).__kdsBellStarts = starts;
    window.addEventListener('click', () => {
      deliberate = true;
      setTimeout(() => { deliberate = false; }, 0);
    }, true);
    class GestureAudio {
      state = 'suspended'; currentTime = 0; destination = {};
      onstatechange: (() => void) | null = null;
      async resume() { if (deliberate) { this.state = 'running'; this.onstatechange?.(); } }
      async close() { this.state = 'closed'; }
      createOscillator() { return { type: 'sine', frequency: { value: 0 }, connect() {}, disconnect() {}, start(at: number) { starts.push(at); }, stop() {}, onended: null }; }
      createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() {} }; }
    }
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: GestureAudio });
  });
  await login(page, true, true);
  const first = new Date(Date.now() - 180000).toISOString();
  let parts = [{ sent_at: first, quantity: 1 }];
  const lineId = 'synthetic-kds-line', orderId = 'synthetic-kds-order';
  await page.route(`${project}/rest/v1/rpc/get_kitchen_display_queue`, route => route.fulfill({json:[{
    order_id: orderId, order_number: 'KDS-BELL-FIXTURE', station: 'kit', kitchen_status: 'sent',
    items: [{ order_item_id: lineId, sent_at: first, product_name: 'Fixture meal', quantity: parts.reduce((sum, part) => sum + part.quantity, 0), send_parts: parts, notes:null, modifiers:null }],
    created_at: first, elapsed_seconds: 180, notes:null, guest_count:1,
    display_context:{order_type:'delivery',table_name:null,operator_name:'Synthetic operator'},
  }]}));
  await page.route(`${project}/rest/v1/rpc/get_kitchen_transfer_notices`, route => route.fulfill({json:{success:true,rows:[]}}));
  await page.goto('/#/kitchen-display');
  await expect(page.getByText('Fixture meal')).toBeVisible();
  const count = () => page.evaluate(() => (window as unknown as Window & { __kdsBellStarts: number[] }).__kdsBellStarts.length);
  expect(await count()).toBe(0);
  await page.getByRole('button',{name:'Enable kitchen bell'}).click();
  await expect(page.getByRole('button',{name:'Mute'})).toBeVisible();
  await expect.poll(count).toBe(3);
  parts = [...parts, {sent_at:new Date(Date.now()+1000).toISOString(),quantity:1}];
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(page.getByText('Fixture meal')).toHaveCount(2);
  await expect.poll(count).toBe(6);
  const starts=await page.evaluate(() => (window as unknown as Window & { __kdsBellStarts: number[] }).__kdsBellStarts);
  expect(starts[4]-starts[3]).toBeCloseTo(0.48);expect(starts[5]-starts[4]).toBeCloseTo(0.48);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText('Fixture meal')).toHaveCount(2);
  expect(await count()).toBe(6);
  await page.getByRole('button',{name:'Mute'}).click();
  parts = [...parts, {sent_at:new Date(Date.now()+2000).toISOString(),quantity:1}];
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(page.getByText('Fixture meal')).toHaveCount(3);
  expect(await count()).toBe(6);
  await page.getByRole('button',{name:'Unmute'}).click();
  await expect(page.getByRole('button',{name:'Mute'})).toBeVisible();
  expect(await count()).toBe(6);
});

test('customer statement A4 and day totals use posted rows and the invoice drill-down stays scoped', async ({ page }) => {
  const { invoiceReads } = await login(page, true, false, true);
  await page.goto(`/#/reports/view?section=financial&view=party_statement&customer=${customer}&from=2026-11-27&to=2026-12-03`);
  const root=page.getByTestId('financial-reports-page');
  const tableView=root.getByTestId('party-statement-table-view');
  await expect(tableView).toHaveValue('transactions');
  await expect(root.locator('table')).toHaveCount(1);
  await expect(root.getByText('FIXTURE-INV-1',{exact:true})).toBeVisible();
  await tableView.selectOption('days');
  await expect(page.getByRole('table', { name: 'Accounting day totals' })).toBeVisible();
  await expect(root.locator('table')).toHaveCount(1);
  await expect(root.getByText('FIXTURE-INV-1',{exact:true})).toHaveCount(0);
  await page.evaluate(() => {
    window.open = (() => ({
      document: {
        write: (html: string) => { document.body.dataset.statementPrint = html; },
        close: () => {},
      },
    })) as unknown as typeof window.open;
  });
  await page.getByRole('button', { name: 'Print A4' }).click();
  const printHtml = await page.locator('body').getAttribute('data-statement-print');
  expect(printHtml).toContain('@page { size: A4;');
  expect(printHtml).toContain('Accounting day total');
  expect(printHtml).toContain(label);

  await tableView.selectOption('transactions');
  await expect(root.locator('table')).toHaveCount(1);
  await expect(root.getByText('FIXTURE-INV-1',{exact:true})).toBeVisible();
  await page.getByRole('button', { name: 'Open invoice #101' }).click();
  await expect(page).toHaveURL(new RegExp(`#/sales\\?saleId=${invoice}`));
  await expect(page.getByTestId('source-sale-lookup')).toContainText('Original sale loaded');
  expect(invoiceReads[1].searchParams.get('customer_id')).toBe('eq.' + customer);
  expect(invoiceReads[1].searchParams.get('branch_id')).toBe('eq.' + branch);
});
