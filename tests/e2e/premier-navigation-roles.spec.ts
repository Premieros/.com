import { expect, test } from '@playwright/test';
import { DEFAULT_ROLE_PERMISSIONS } from '../../src/lib/permissionDefs';

const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const uid = '00000000-0000-0000-0000-000000000081';
const branch = '00000000-0000-0000-0000-000000000082';

for (const role of ['cashier', 'accountant', 'branch_manager'] as const) {
  test(`Premier departments follow ${role} permissions on desktop and touch`, async ({ page }) => {
    // The manager now exercises each independent department as well as the
    // existing mobile, product, sales and customer-service workflows.
    if (role === 'branch_manager') test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem('pos_lang', 'ar');
      localStorage.setItem('pos_lang_preference_locked', '1');
    });
    const email = 'navigation-fixture@example.test';
    const user = { id: uid, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const session = {
      access_token: [encode({ alg: 'none', typ: 'JWT' }), encode({ ...user, sub: uid, exp }), 'mock-navigation-signature'].join('.'),
      refresh_token: 'mock-navigation-refresh', expires_in: 3600, expires_at: exp, token_type: 'bearer', user,
    };
    await page.routeWebSocket(/\/realtime\/v1\/websocket/, (ws) => { ws.onMessage(() => {}); });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (['127.0.0.1', 'localhost'].includes(url.hostname)) return route.continue();
      const json = (value: unknown) => route.fulfill({ json: value });
      if (url.origin !== project) return route.abort();
      if (url.pathname.endsWith('/token')) return json(session);
      if (url.pathname.endsWith('/auth/v1/user')) return json(user);
      if (url.pathname.endsWith('/get_login_email')) return json({ success: true, email });
      if (url.pathname.endsWith('/record_login_success')) return json({ success: true });
      if (url.pathname.endsWith('/users')) return json([{ id: uid, email, full_name: 'مستخدم تجريبي', role, is_active: true, branch_id: branch, username: 'nav-fixture' }]);
      if (url.pathname.endsWith('/roles')) return json([{ role, name_ar: role, name_en: role, permissions: DEFAULT_ROLE_PERMISSIONS[role], is_active: true, scope: 'global', branch_id: null }]);
      if (url.pathname.endsWith('/branches')) return json([{ id: branch, name: 'فرع تجريبي', is_active: true, organization_id: branch }]);
      if (url.pathname.endsWith('/rpc/get_branch_business_runtime')) return json({ business_type: 'restaurant', business_profile: null });
      if (url.pathname.endsWith("/support_list_my_conversations")) return json({success:true,rows:[]});
      return json([]);
    });
    await page.goto('/#/login');
    await page.locator('#login-username').fill('nav-fixture');
    await page.locator('#login-pin').fill('1234');
    await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
    await expect(page).toHaveURL(/#\/dashboard$/);
    const nav = page.getByTestId('app-navigation');
    const support = nav.getByTestId('sidebar-customer-support');
    await expect(support).toHaveCount(1);
    await expect(page.getByTestId('support-floating-button')).toHaveCount(0);
    await support.click();
    await expect(page.getByTestId('support-chat-panel')).toBeVisible();
    await page.getByTestId('support-message-input').fill('Synthetic draft, never sent');
    await page.getByRole('button',{name:'إغلاق خدمة العملاء'}).click();
    await expect(page.getByTestId('support-chat-panel')).toHaveCount(0);
    await expect(page).toHaveURL(/#\/dashboard$/);

    const mainSection = role === 'cashier' ? 'sales' : role === 'accountant' ? 'finance' : 'main';
    const sections = nav.locator(':scope > section');
    await expect(sections.first()).toHaveAttribute('data-testid', `nav-group-${mainSection}`);
    await expect(page.getByTestId('workspace-main-tabs')).toHaveCount(0);
    await expect(page.getByTestId('workspace-mobile-pages')).toHaveCount(0);
    await expect(page.getByTestId('workspace-section-navigation')).toHaveCount(0);
    const openDepartment = async (key: string) => {
      const button = nav.getByTestId(`nav-group-toggle-${key}`);
      if (await button.getAttribute('aria-expanded') === 'false') await button.click();
    };
    if (role === 'cashier') {
      await openDepartment('sales');
      await expect(nav.getByTestId('nav-item-pos')).toBeVisible();
      await expect(nav.getByTestId('nav-item-treasury')).toHaveCount(0);
    } else if (role === 'accountant') {
      await openDepartment('finance');
      await expect(nav.getByTestId('nav-item-treasury')).toBeVisible();
      await expect(nav.getByTestId('nav-item-pos')).toHaveCount(0);
    } else {
      await openDepartment('inventory');
      await expect(nav.getByTestId('nav-group-panel-inventory').getByTestId('nav-item-purchase-invoices')).toHaveCount(0);
      await expect(nav.getByTestId('nav-group-panel-inventory').getByTestId('nav-item-stock-counts')).toBeVisible();
      await openDepartment('procurement');
      await expect(nav.getByTestId('nav-group-panel-procurement').getByTestId('nav-item-purchase-invoices')).toBeVisible();
      await openDepartment('inventory');
      await expect(nav.getByTestId('nav-item-super-admin')).toHaveCount(0);
      const inventoryToggle = nav.getByTestId('nav-group-toggle-inventory');
      const financeToggle = nav.getByTestId('nav-group-toggle-finance');
      await openDepartment('finance');
      await expect(inventoryToggle).toHaveAttribute('aria-expanded', 'false');
      await expect(nav.getByTestId('nav-group-panel-inventory')).toHaveAttribute('inert', '');
      await expect(financeToggle).toHaveAttribute('aria-expanded', 'true');
      await expect(nav.locator('button[data-testid^="nav-group-toggle-"][aria-expanded="true"]')).toHaveCount(1);
      await expect(nav.locator('[data-testid^="nav-group-more-"]')).toHaveCount(0);
      await expect(nav.getByTestId('nav-item-journal')).toBeVisible();
      await expect(nav.getByTestId('nav-group-panel-finance').getByTestId('nav-item-reports')).toHaveCount(0);
      await expect(financeToggle).toHaveAttribute('aria-expanded', 'true');
      for (const [group, id, name] of [
        ['sales', 'pos', 'المبيعات'], ['orders', 'order-board', 'الطلبات'],
        ['catalog', 'products', 'الأصناف'],
        ['reports', 'reports', 'التقارير'], ['centers', 'users', 'الإدارة'], ['settings', 'settings', 'الإعدادات'],
      ]) {
        await expect(nav.getByTestId('nav-group-toggle-' + group)).toHaveAccessibleName(name);
        await openDepartment(group);
        await expect(nav.getByTestId('nav-group-panel-' + group).getByTestId('nav-item-' + id)).toBeVisible();
      }
      await expect(nav.getByTestId('nav-group-toggle-production')).toHaveCount(0);
      await openDepartment('finance');
      await expect(page).toHaveURL(/#\/dashboard$/);
    }

    await page.setViewportSize({ width: 390, height: 860 });
    await page.getByTestId('sidebar-open').click();
    await support.click();
    await expect(page.getByTestId('support-chat-panel')).toBeVisible();
    await expect(page.getByTestId('support-message-input')).toHaveValue('Synthetic draft, never sent');
    await page.getByRole('button',{name:'إغلاق خدمة العملاء'}).click();
    await page.getByTestId('sidebar-open').click();

    await expect(nav).toBeVisible();
    await expect(sections.first()).toHaveAttribute('data-testid', `nav-group-${mainSection}`);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    const closeDrawer=page.getByTestId('sidebar-close');
    await expect(closeDrawer).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect.poll(()=>page.evaluate(()=>document.querySelector('[data-testid="app-sidebar"]')?.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Tab');
    await expect(closeDrawer).toBeFocused();
    const accountControls=nav.getByTestId('mobile-sidebar-controls');
    await accountControls.locator('summary').first().click();
    await expect(accountControls.getByTestId('mobile-connection-status')).toBeVisible();
    await expect(accountControls.getByTestId('mobile-language-toggle')).toBeVisible();
    await expect(accountControls.getByTestId('mobile-theme-toggle')).toBeVisible();
    if (role === 'branch_manager') {
      await accountControls.getByTestId('mobile-open-account').click();
      const account=page.getByRole('dialog',{name:'الحساب'});
      await expect(account.getByTestId('save-appearance-language')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(account).toHaveCount(0);
      await expect(page.getByTestId('sidebar-open')).toBeFocused();
      await page.getByTestId('sidebar-open').click();
    }
    if (await accountControls.evaluate(el=>el.hasAttribute('open'))) await accountControls.locator('summary').first().click();
    if (role === 'branch_manager') {
      await openDepartment('inventory');
      await expect(nav.getByTestId('nav-group-toggle-finance')).toHaveAttribute('aria-expanded', 'false');
      await openDepartment('procurement');
      await expect(nav.getByTestId('nav-group-panel-procurement').getByTestId('nav-item-purchase-invoices')).toBeVisible();
      await openDepartment('finance');
      await expect(nav.locator('[data-testid^="nav-group-more-"]')).toHaveCount(0);
      await expect(nav.getByTestId('nav-item-journal')).toBeVisible();
      await expect(nav.getByTestId('nav-group-toggle-inventory')).toHaveAttribute('aria-expanded', 'false');
    }
    if (process.env.CLIVO_SCREENSHOT_DIR) {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.screenshot({ path: `${process.env.CLIVO_SCREENSHOT_DIR}/Premier-role-${role}.png` });
    }
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('sidebar-open')).toBeFocused();
    if (role === 'accountant') {
      await page.goto('/#/treasury');
      const section = page.getByTestId('workspace-section-navigation');
      await expect(section.getByTestId('workspace-section-treasury')).toHaveAttribute('aria-current','page');
      await expect(section.getByTestId('workspace-section-payments')).toBeVisible();
      await expect(section.getByTestId('workspace-section-users')).toHaveCount(0);
    }
    if (role === 'branch_manager') {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.evaluate(() => {
        localStorage.setItem('pos_theme', 'dark');
        localStorage.setItem('pos_theme_preference_locked', '1');
      });
      await page.goto('/#/products');
      await expect(page.getByTestId('products-search')).toBeVisible();
      await page.reload();
      await expect(page.locator('html')).toHaveClass(/dark/);
      const section = page.getByTestId('workspace-section-navigation');
      await expect(section).toHaveAccessibleName('الأصناف والإنتاج');
      await expect(section.getByTestId('workspace-section-products')).toHaveAttribute('aria-current','page');
      await expect(section.getByTestId('workspace-section-categories')).toBeVisible();
      await expect(section.getByTestId('workspace-section-treasury')).toHaveCount(0);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect.poll(() => section.getByTestId('workspace-section-products').evaluate(el => getComputedStyle(el, '::after').animationName)).toBe('none');
      await section.getByTestId('workspace-section-categories').click();
      await expect(page).toHaveURL(/#\/categories$/);
      await expect(section.getByTestId('workspace-section-categories')).toHaveAttribute('aria-current','page');
      await expect(section.locator('[aria-current=page]')).toHaveCount(1);
      await page.setViewportSize({ width: 390, height: 860 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      await section.getByTestId('workspace-section-products').click();
      await expect(page).toHaveURL(/#\/products$/);
      await expect(section.getByTestId('workspace-section-products')).toHaveAttribute('aria-current','page');
      await page.setViewportSize({ width: 1280, height: 800 });
      const productTools = page.getByTestId('page-top-controls');
      await expect(productTools.getByTestId('products-search')).toBeVisible();
      await expect(page).toHaveURL(/#\/products$/);
      await expect(productTools.getByTestId('page-branch-wrapper')).toBeVisible();
      await productTools.getByTestId('products-search').fill('test');
      await productTools.getByRole('button', { name: 'مسح الفلاتر', exact: true }).click();
      await expect(productTools.getByTestId('products-search')).toHaveValue('');
      if (process.env.CLIVO_SCREENSHOT_DIR) {
        await page.screenshot({ path: `${process.env.CLIVO_SCREENSHOT_DIR}/Premier-Products-Dark.png` });
      }
      await page.goto('/#/sales');
      await expect(page.getByTestId('page-title')).toHaveText('فواتير المبيعات');
      const date = page.getByTestId('page-top-controls').getByTestId('sales-view-date');
      await expect(date).toBeVisible();
      await date.fill('2026-12-10');
      await expect(page.getByTestId('sales-applied-filters')).toContainText('2026-12-10');
      await page.getByTestId('sales-applied-filters').getByRole('button', { name: 'مسح الفلاتر' }).click();
      await expect(date).toHaveValue('');
      await page.getByTestId('sales-toggle-filters').click();
      await expect(page.getByRole('dialog').getByTestId('sales-view-date')).toHaveCount(0);
      await expect(page.getByRole('dialog').getByRole('combobox')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      if (process.env.CLIVO_SCREENSHOT_DIR) {
        await page.screenshot({ path: `${process.env.CLIVO_SCREENSHOT_DIR}/Premier-Sales-Dark.png` });
      }
    }

    // Customer Service is available to every authenticated role; the server
    // still makes the capability decision for each selected branch.
    await page.setViewportSize({ width: 320, height: 700 });
    await page.getByTestId('header-customer-service').click();
    await expect(page).toHaveURL(/#\/customer-service$/);
    await expect(page.getByTestId('assistant-chat-page')).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.getByTestId('assistant-branch').selectOption(branch);
    const submit=page.getByRole('button',{name:'إرسال الطلب'});
    await expect(submit).toBeDisabled();
    await page.getByLabel('طلبك').fill('استفسار تجريبي');
    await expect(submit).toBeDisabled();
    let requests=0;
    await page.route('**/api/assistant/chat',async route=>{
      requests++;
      expect(route.request().postDataJSON()).toMatchObject({action:'ask',branch_id:branch,external_consent:true,message:'استفسار تجريبي'});
      return route.fulfill({status:503,json:{success:false,error:'ASSISTANT_NOT_CONFIGURED'}});
    });
    await page.getByRole('checkbox').check();
    await submit.click();
    await expect(page.getByTestId('assistant-chat-page').getByRole('status')).toContainText('المساعد لم يُفعّل بعد');
    expect(requests).toBe(1);

  });
}
