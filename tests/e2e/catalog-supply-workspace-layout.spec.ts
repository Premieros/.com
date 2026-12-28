import { expect, test } from '@playwright/test';

// This test uses the actual application entry, components and CSS, with an
// isolated synthetic session. All external network calls are fulfilled locally.
// No mutation is sent, no document is saved, and no production data is read.
const project = process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const uid = '00000000-0000-0000-0000-000000000061';
const branch = '00000000-0000-0000-0000-000000000062';
const email = 'catalog-supply-fixture@example.test';

const registers = [
  ['/products', 'products-page'],
  ['/categories', 'categories-page'],
  ['/raw-materials', 'raw-materials-page'],
  ['/inventory-ledger', 'inventory-ledger-page'],
  ['/stock-counts', 'stock-counts-page'],
  ['/purchases/requests', 'purchase-requests-page'],
  ['/purchases/receiving', 'receiving-page'],
] as const;

for (const lang of ['ar', 'en'] as const) {
  for (const [width, height] of [[320, 640], [390, 844], [844, 390], [768, 1024], [1440, 900]] as const) {
    test(`mobile WebKit scroll layout: catalog/supply actual entry ${lang} ${width}x${height}`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width, height });
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const user = { id: uid, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const session = {
        access_token: [encode({ alg: 'none', typ: 'JWT' }), encode({ ...user, sub: uid, exp }), 'catalog-fixture-signature'].join('.'),
        refresh_token: 'catalog-fixture-refresh', expires_in: 3600, expires_at: exp, token_type: 'bearer', user,
      };
      await page.addInitScript((locale) => {
        localStorage.setItem('pos_lang', locale);
        localStorage.setItem('pos_lang_preference_locked', '1');
      }, lang);
      await page.routeWebSocket(/\/realtime\/v1\/websocket/, (ws) => { ws.onMessage(() => {}); });
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (['127.0.0.1', 'localhost'].includes(url.hostname)) return route.continue();
        const json = (value: unknown) => route.fulfill({ json: value });
        if (url.origin !== project) return route.fulfill({
          status: 200, contentType: route.request().resourceType() === 'stylesheet' ? 'text/css' : 'application/javascript', body: '',
        });
        if (url.pathname.endsWith('/token')) return json(session);
        if (url.pathname.endsWith('/auth/v1/user')) return json(user);
        if (url.pathname.endsWith('/get_login_email')) return json({ success: true, email });
        if (url.pathname.endsWith('/record_login_success')) return json({ success: true });
        if (url.pathname.endsWith('/users')) return json([{ id: uid, email, full_name: 'Catalog Fixture', role: 'super_admin', is_active: true, created_at: '2026-01-01T00:00:00Z', branch_id: branch, username: 'catalog-supply-fixture' }]);
        if (url.pathname.endsWith('/branches')) return json([{ id: branch, name: 'Synthetic Branch', is_active: true, created_at: '2026-01-01T00:00:00Z', organization_id: branch }]);
        if (url.pathname.endsWith('/rpc/get_branch_business_runtime')) return json({ business_type: 'restaurant', business_profile: null });
        return json([]);
      });
      await page.goto('/#/login');
      await page.locator('#login-username').fill('catalog-supply-fixture');
      await page.locator('#login-pin').fill('1234');
      await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
      await expect(page).toHaveURL(/#\/dashboard$/);
      const shell = page.getByTestId('app-shell');
      await expect(shell).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(shell).not.toHaveAttribute('data-premier-catalog-supply', 'true');
      const header = page.getByTestId('app-header');
      let previousHeader: { width: number; x: number; height: number } | undefined;
      for (const [path, root] of registers) {
        await page.goto('/#' + path);
        await expect(page.getByTestId(root)).toBeVisible();
        await expect(shell).toHaveAttribute('data-premier-catalog-supply', 'true');
        await expect(header).toHaveCSS('height', '56px');
        const rect = await header.boundingBox();
        expect(rect).not.toBeNull();
        if (previousHeader && rect) {
          expect(Math.abs(rect.width - previousHeader.width), path).toBeLessThanOrEqual(1);
          expect(Math.abs(rect.x - previousHeader.x), path).toBeLessThanOrEqual(1);
        }
        if (rect) previousHeader = rect;
        expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(width + 1);
        const tools = page.getByTestId('page-top-controls');
        if (await tools.isVisible()) await expect(tools).toHaveCSS('position', 'sticky');
        const tables = page.getByTestId('data-table-scroll');
        for (const table of await tables.all()) {
          if (!(await table.isVisible())) continue;
          await expect(table).toHaveCSS('overflow-x', 'auto');
          const geometry = await table.evaluate(el => ({ width: el.getBoundingClientRect().width, page: document.documentElement.clientWidth }));
          expect(geometry.width).toBeLessThanOrEqual(geometry.page + 1);
        }
        if (path === '/inventory-ledger') {
          const filters = page.getByTestId('workspace-filters');
          const trigger = filters.locator('summary');
          await expect(trigger).toBeVisible();
          await trigger.click();
          await expect(page.getByTestId('inventory-ledger-search-panel')).toBeVisible();
          const dropdown = filters.locator(':scope > div');
          const filterBox = await dropdown.boundingBox();
          expect(filterBox).not.toBeNull();
          if (filterBox) {
            if (width < 768) {
              const triggerBox = await trigger.boundingBox();
              expect(triggerBox).not.toBeNull();
              if (triggerBox) expect(filterBox.y).toBeGreaterThanOrEqual(triggerBox.y + triggerBox.height - 1);
            }
            expect(filterBox.x).toBeGreaterThanOrEqual(-1);
            expect(filterBox.x + filterBox.width).toBeLessThanOrEqual(width + 1);
            expect(filterBox.y + filterBox.height).toBeLessThanOrEqual(height + 1);
          }
          await trigger.click();
          await expect(dropdown).toBeHidden();
        }
        if (path === '/categories') {
          // The actual shared portal, not a fabricated mock modal. Open/close
          // without entering data or saving. No focus or permission changes.
          await page.getByTestId('categories-add').click();
          const dialog = page.getByTestId('modal-panel');
          await expect(dialog).toBeVisible();
          await expect(page.getByTestId('modal-header')).toHaveCSS('min-height', '56px');
          const modalBox = await dialog.boundingBox();
          expect(modalBox).not.toBeNull();
          if (modalBox) {
            expect(modalBox.width).toBeLessThanOrEqual(width + 1);
            expect(modalBox.height).toBeLessThanOrEqual(height + 1);
          }
          await page.getByTestId('modal-header').getByRole('button').click();
          await expect(dialog).toHaveCount(0);
        }
      }
    });
  }
}
