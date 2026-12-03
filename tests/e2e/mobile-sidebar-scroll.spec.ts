import { expect, test } from '@playwright/test';

const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const uid = '00000000-0000-0000-0000-000000000041';
const branch = '00000000-0000-0000-0000-000000000042';

for (const lang of ['ar', 'en'] as const) {
  test(`Premier mobile drawer owns scrolling in ${lang}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 460 });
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
      if (url.pathname.endsWith('/branches')) return json([{ id: branch, name: 'Drawer Test Branch', is_active: true }]);
      return json([]);
    });
    await page.goto('/#/login');
    await page.getByRole('button', { name: /^(دخول|Sign in)$/i }).click();
    await page.locator('#login-username').fill('drawer-fixture');
    await page.locator('#login-pin').fill('1234');
    await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
    await expect(page).toHaveURL(/#\/dashboard$/);
    const shell = page.getByTestId('app-shell');
    const html = page.locator('html');
    const drawer = page.getByTestId('app-navigation');
    await expect(shell).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    await expect(html).not.toHaveCSS('overflow-y', 'hidden');
    await expect(page.getByTestId('mobile-bottom-nav')).toBeVisible();
    await page.getByTestId('sidebar-open').click();
    await expect(shell).toHaveAttribute('data-mobile-sidebar-open', 'true');
    await expect(html).toHaveCSS('overflow-y', 'hidden');
    await expect(drawer).toHaveCSS('touch-action', 'pan-y');
    await expect(drawer).toHaveCSS('overscroll-behavior-y', 'contain');
    await expect(page.getByTestId('mobile-sidebar-backdrop')).toHaveCSS('touch-action', 'none');
    await expect(page.getByTestId('mobile-bottom-nav')).toBeHidden();

    await expect.poll(() => drawer.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    const windowScroll = await page.evaluate(() => window.scrollY);
    await drawer.hover();
    await page.mouse.wheel(0, 380);
    await expect.poll(() => drawer.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(windowScroll);

    await page.getByTestId('sidebar-close').click();
    await expect(shell).not.toHaveAttribute('data-mobile-sidebar-open', 'true');
    await expect(html).not.toHaveCSS('overflow-y', 'hidden');
    await expect(page.getByTestId('mobile-bottom-nav')).toBeVisible();

    await page.getByTestId('sidebar-open').click();
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(html).not.toHaveCSS('overflow-y', 'hidden');
    await expect(page.getByTestId('app-sidebar')).toBeVisible();
  });
}
