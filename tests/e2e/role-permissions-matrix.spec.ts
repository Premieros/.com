import { expect, test } from '@playwright/test';

test('permission matrix and detailed view preserve one real draft on desktop and phone', async ({ page }) => {
  const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
  const uid = '00000000-0000-4000-8000-000000000091';
  const branch = '00000000-0000-4000-8000-000000000092';
  const email = 'permissions-fixture@example.test';
  const user = { id: uid, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const session = { access_token: [encode({ alg: 'none', typ: 'JWT' }), encode({ ...user, sub: uid, exp }), 'mock-permissions-signature'].join('.'), refresh_token: 'mock-permissions-refresh', expires_in: 3600, expires_at: exp, token_type: 'bearer', user };
  let mutations = 0;
  let persistedPermissions = ['products.view'];
  const updateBodies: Array<Record<string, unknown>> = [];
  const roleRow = () => ({role: 'fixture_role', name_ar: 'دور تجريبي', name_en: 'Fixture role', scope: 'branch', branch_id: branch, permissions: persistedPermissions, is_active: true});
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
    if (url.pathname.endsWith('/roles')) {
      if (request.method() === 'GET') return json([roleRow()]);
      mutations++;
      if (request.method() !== 'PATCH') return route.abort();
      expect(url.searchParams.get('role')).toBe('eq.fixture_role');
      const body = request.postDataJSON() as Record<string, unknown>;
      updateBodies.push(body);
      expect(Object.keys(body).sort()).toEqual(['permissions', 'updated_at']);
      expect(body.permissions).toEqual(expect.arrayContaining(['products.view', 'products.edit']));
      // PostgREST may successfully respond with zero affected rows after RLS
      // denies a now-stale grant. The second explicit user attempt is allowed.
      if (mutations === 1) return json([]);
      if (mutations === 2) {
        persistedPermissions = body.permissions as string[];
        return json([{role: 'fixture_role', permissions: persistedPermissions}]);
      }
      return route.abort();
    }
    if (url.pathname.endsWith('/branches')) return json([{ id: branch, name: 'فرع تجريبي', is_active: true, organization_id: branch }]);
    if (url.pathname.endsWith('/organizations')) return json([{ id: branch, business_type: 'restaurant', business_profile: null }]);
    return json([]);
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/login');
  await page.locator('#login-username').fill('permissions-fixture');
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  await page.goto('/#/permissions');
  const panel = page.getByTestId('permissions-contract-workspace');
  await expect(panel).toBeVisible();
  await expect(panel.locator('#permissions-role-picker')).toHaveValue('fixture_role');
  const matrix = panel.getByTestId('role-permission-matrix');
  await expect(matrix).toBeVisible();
  const edit = matrix.locator('[data-permission="products.edit"] input');
  const view = matrix.locator('[data-permission="products.view"] input');
  await expect(view).toBeChecked();
  await expect(edit).not.toBeChecked();
  await edit.check();
  await expect(edit).toBeChecked();
  await expect(panel.getByText('تعديلات غير محفوظة')).toBeVisible();
  await panel.getByRole('button', {name: 'عرض التفاصيل', exact: true}).click();
  await expect(panel.locator('[data-permission="products.edit"] input')).toBeChecked();
  await panel.getByRole('button', {name: 'مصفوفة الصلاحيات', exact: true}).click();
  await expect(edit).toBeChecked();
  await panel.getByRole('button', {name: 'المفعلة', exact: true}).click();
  await expect(matrix.locator('[data-permission="products.delete"]')).toHaveCount(0);
  await panel.getByRole('button', {name: 'الكل', exact: true}).click();
  await expect(matrix.locator('[data-permission="products.delete"]')).toBeVisible();
  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(edit).toBeChecked();
  }
  expect(mutations).toBe(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  const save = panel.getByRole('button', { name: 'حفظ', exact: true });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText('لم يتم تأكيد حفظ الصلاحيات.', { exact: false })).toBeVisible();
  await expect(edit).toBeChecked();
  await expect(panel.getByText('تعديلات غير محفوظة')).toBeVisible();
  expect(mutations).toBe(1);
  expect(persistedPermissions).toEqual(['products.view']);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(panel.getByText('تعديلات غير محفوظة')).toHaveCount(0);
  await expect(edit).toBeChecked();
  await expect(save).toBeDisabled();
  expect(mutations).toBe(2);
  expect(updateBodies).toHaveLength(2);
  expect(persistedPermissions).toContain('products.edit');
});
