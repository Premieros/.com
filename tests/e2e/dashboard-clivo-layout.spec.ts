import { expect, test } from '@playwright/test';

const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const uid = '00000000-0000-0000-0000-000000000041';
const branch = '00000000-0000-0000-0000-000000000042';

for (const lang of ['ar', 'en'] as const) {
  test(`Clivo-inspired dashboard keeps Premier controls in ${lang}`, async ({ page }) => {
    await page.setViewportSize({ width: lang === 'ar' ? 1440 : 360, height: 1020 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const email = 'drawer-fixture@example.test';
    const user = { id: uid, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const session = {
      access_token: [encode({ alg: 'none', typ: 'JWT' }), encode({ ...user, sub: uid, exp }), 'mock-drawer-signature'].join('.'),
      refresh_token: 'mock-drawer-refresh', expires_in: 3600, expires_at: exp, token_type: 'bearer', user,
    };
    await page.addInitScript((locale) => {
      localStorage.setItem('pos_lang', locale);
      localStorage.setItem('pos_lang_preference_locked', '1');
    }, lang);
    await page.routeWebSocket(/\/realtime\/v1\/websocket/, (ws) => { ws.onMessage(() => {}); });
    let incompleteSnapshot = false;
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
      if (url.pathname.endsWith('/users')) return json([{ id: uid, email, full_name: 'Drawer Fixture', role: 'super_admin', is_active: true, branch_id: branch, username: 'drawer-fixture' }]);
      if (url.pathname.endsWith('/branches')) return json([{ id: branch, name: 'Drawer Test Branch', is_active: true, organization_id: branch }]);
      if (url.pathname.endsWith('/rpc/get_branch_business_runtime')) return json({ business_type: 'restaurant', business_profile: null });
      if (url.pathname.endsWith('/get_dashboard_sales_snapshot')) {
        const { p_current_from: from, p_granularity: granularity } = route.request().postDataJSON();
        const base = new Date(from);
        if (granularity === 'hour') {
          const empty = { sales: 0, orders: 0, payments: 0, returns: 0, discounts: 0 };
          return json({ current: empty, previous: empty, order_types: [], branches: [], recent_sales: [],
            top_products: [], current_series: [], previous_series: [], payment_methods: [], previous_payment_methods: [] });
        }
        const recentSales = [480, 325, 240, 560, 195].map((total, index) => ({
          id: `fixture-${index}`, invoice_number: `DEMO-${105 - index}`, branch_id: branch,
          created_at: base.toISOString(), order_type: 'takeaway', total, refunded_amount: 0,
        }));
        return json({
          current: { sales: incompleteSnapshot ? null : 15480, orders: 64, payments: 13920, returns: 240, discounts: 360 },
          previous: { sales: 12780, orders: 52, payments: 11050, returns: 0, discounts: 0 },
          order_types: [{ key: 'takeaway', count: 64 }],
          payment_methods: [{ branch_id: branch, method: 'cash', total: 13920, count: 64 }],
          previous_payment_methods: [{ branch_id: branch, method: 'cash', total: 11050, count: 52 }],
          previous_series: [{ bucket: from.slice(0, 10), sales: 12780 }],
          branches: [{ branch_id: branch, sales: 15480, orders: 64 }],
          recent_sales: recentSales,
          top_products: [{ name: lang === 'ar' ? 'وجبة دجاج' : 'Chicken meal', quantity: 24 }],
          current_series: [1200, 1820, 1510, 2410, 1990, 2725, 3825].map((sales, index) => ({
            bucket: granularity === 'hour' ? String(index + 9).padStart(2, '0') + ':00'
              : new Date(base.getTime() + index * 864e5).toISOString().slice(0, 10),
            sales,
          })),
        });
      }
      return json([]);
    });
    await page.goto('/#/login');
    await page.locator('#login-username').fill('drawer-fixture');
    await page.locator('#login-pin').fill('1234');
    await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
    await expect(page).toHaveURL(/#\/dashboard$/);

    const main = page.getByTestId('app-main');
    const grid = main.getByTestId('dashboard-permission-kpis');
    await expect(grid).toBeVisible();
    const cardIds = await grid.locator(':scope > *').evaluateAll(cards => cards.map(card => card.getAttribute('data-testid')));
    expect(cardIds).toEqual(['kpi-net-sales', 'kpi-orders', 'kpi-net-payments', 'kpi-open-order-value']);
    await expect(main.getByTestId('dashboard-operational-overview').getByRole('heading', { name: lang === 'ar' ? 'أحدث الطلبات' : 'Recent orders' })).toBeVisible();
    await expect(main.getByTestId('dashboard-operational-overview').getByText('DEMO-105')).toBeVisible();
    await expect(main.getByTestId('dashboard-collection-meter')).toBeVisible();
    await expect(main.getByTestId('dashboard-sales-highlights')).toBeVisible();
    const viewportWidth = lang === 'ar' ? 1440 : 360;
    await page.setViewportSize({ width: 768, height: 900 });
    const idle = page.getByTestId('dashboard-standby-bar').locator('.dashboard-standby-viewport');
    expect((await idle.boundingBox())?.height ?? 1000).toBeLessThan(196);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await page.setViewportSize({ width: viewportWidth, height: 1020 });

    await expect(main.getByTestId('dashboard-detail-metrics').getByTestId('kpi-average-order')).toBeVisible();
    const detailGrid = main.getByTestId('dashboard-balanced-metrics');
    for (const metric of ['kpi-accounting-net-profit', 'kpi-accounting-expenses', 'kpi-low-stock-count']) {
      await expect(detailGrid.getByTestId(metric)).toHaveCount(1);
    }
    const uncovered = await detailGrid.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const rows = new Map<number, DOMRect[]>();
      for (const card of element.children) {
        const rect = card.getBoundingClientRect();
        const row = Math.round(rect.top);
        rows.set(row, [...(rows.get(row) ?? []), rect]);
      }
      return Math.max(...[...rows.values()].map(row => Math.max(
        Math.min(...row.map(card => card.left)) - bounds.left,
        bounds.right - Math.max(...row.map(card => card.right)),
      )));
    });
    expect(uncovered).toBeLessThan(2);
    await expect(page.getByTestId('app-header')).toHaveCount(1);
    const header = page.getByTestId('app-header');
    await expect(header.getByTestId('premier-header-logo')).toBeVisible();
    await expect(header.getByTestId('workspace-actions')).toHaveCount(0);
    await expect(main.getByTestId('dashboard-permission-shortcuts')).toHaveCount(0);
    await expect(main.getByTestId('page-top-shortcuts')).toHaveCount(0);
    await expect(main.getByTestId('workspace-primary-target').getByRole('link', { name: lang === 'ar' ? 'نقطة البيع' : 'Open POS' })).toHaveCount(1);
    if (process.env.CLIVO_SCREENSHOT_DIR) {
      await page.screenshot({ path: `${process.env.CLIVO_SCREENSHOT_DIR}/Premier-Clivo-${lang}.png` });
    }
    const headerTools = main.getByTestId('page-top-controls').getByTestId('workspace-actions');
    await expect(headerTools.locator('summary')).toHaveCount(0);
    await expect(headerTools.getByTestId('dashboard-period-tools')).toBeVisible();
    if (lang === 'ar') {
      const actionMidY = await main.getByTestId('workspace-primary-target').evaluate(e => {
        const box = e.getBoundingClientRect();
        return box.top + box.height / 2;
      });
      const periodsMidY = await headerTools.getByTestId('dashboard-period-tools').evaluate(e => {
        const box = e.getBoundingClientRect();
        return box.top + box.height / 2;
      });
      expect(Math.abs(actionMidY - periodsMidY)).toBeLessThan(2);
    }
    await headerTools.getByRole('button', { name: lang === 'ar' ? 'اليوم' : 'Today', exact: true }).click();
    await expect(page).toHaveURL(/range=today/);
    await expect(main.getByTestId('dashboard-sales-highlights')).toHaveCount(0);
    await expect(main.getByTestId('dashboard-collection-meter')).toBeVisible();
    await expect(grid).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);

    if (lang === 'ar') {
      const sidebar = page.getByTestId('app-sidebar');
      const toggle = sidebar.getByTestId('desktop-sidebar-toggle');
      await expect(sidebar).toHaveAttribute('data-desktop-collapsed', 'false');
      const navigation = sidebar.getByTestId('app-navigation');
      await expect(navigation).toHaveCount(1);
      const sectionIcons = await navigation.locator('[data-testid^="nav-group-"] > :is(a, button) svg:not(.lucide-chevron-down)').evaluateAll(
        icons => icons.map(icon => Array.from(icon.classList).find(name => name.startsWith('lucide-'))),
      );
      expect(sectionIcons.length).toBeGreaterThan(5);
      expect(new Set(sectionIcons).size).toBe(sectionIcons.length);
      await expect(navigation.getByTestId('nav-group-toggle-orders')).toHaveAccessibleName('المبيعات والطلبات');
      await expect(page.getByTestId('app-sidebar-rail')).toHaveCount(0);
      await expect(header.getByTestId('workspace-main-tabs')).toHaveCount(0);
      await expect(navigation.getByTestId('nav-item-dashboard')).toHaveAttribute('aria-current', 'page');
      const bounds = await grid.locator(':scope > *').evaluateAll(cards => cards.map(card => card.getBoundingClientRect().x));
      expect(bounds).toEqual([...bounds].sort((a,b) => b-a));
      await sidebar.evaluate(node => node.setAttribute('data-test-same-node', 'yes'));
      await toggle.click();
      await expect(sidebar).toHaveAttribute('data-desktop-collapsed', 'true');
      await toggle.click();
      await expect(sidebar).toHaveAttribute('data-desktop-collapsed', 'false');
      await expect(sidebar).toHaveAttribute('data-test-same-node', 'yes');
      await page.reload();
      await expect(sidebar).toHaveAttribute('data-desktop-collapsed', 'false');
      await toggle.click();
      await expect(sidebar).toHaveAttribute('data-desktop-collapsed', 'true');
      const ordersGroup = sidebar.getByTestId('nav-group-toggle-orders');
      await expect(ordersGroup).toHaveAttribute('aria-expanded', 'false');
      await ordersGroup.click();
      await expect(sidebar).toHaveAttribute('data-desktop-collapsed', 'false');
      await expect(ordersGroup).toHaveAttribute('aria-expanded', 'true');
      await expect(sidebar.getByTestId('nav-item-pos')).toBeVisible();
    } else {
      await expect(page.getByTestId('sidebar-open')).toBeVisible();
    }

    incompleteSnapshot = true;
    await page.goto('/#/dashboard?range=week');
    await expect(main.getByRole('alert')).toContainText(lang === 'ar' ? 'لم تكتمل بيانات المبيعات' : 'Sales completeness could not be confirmed');
    await expect(grid.getByTestId('kpi-net-sales')).toContainText(lang === 'ar' ? 'غير متاح' : 'Unavailable');
    await expect(main.getByText('DEMO-105', { exact: true })).toBeVisible();
    await expect(main.getByTestId('dashboard-collection-meter')).toBeVisible();
  });
}
