import { expect, test } from '@playwright/test';

const bunker = '3236a6be44494d89ba2b2a4e7c55fb140564f5a6ae5f4db7bcd7ace6eadeaf62';
const generic = 'b'.repeat(64);
const supportBranch = '11111111-2222-4333-8444-555555555555';

for (const english of [false, true]) {
  const language = english ? 'English' : 'Arabic';
  test(`Shared customer storefront ${language} mobile WebKit scroll layout: actual guest entry, cart, confirmed/retry order`, async ({ page }) => {
    const token = english ? bunker : generic;
    const label = (ar: string, en: string) => english ? en : ar;
    const brand = label('فرع تجريبي', 'BUNKER');
    const productNames = Array.from({ length: 14 }, (_, i) => label(`صنف تجريبي ${i + 1}`, `Fixture item ${i + 1}`));
    const categories = Array.from({ length: 14 }, (_, i) => label(`تصنيف تجريبي ${i + 1}`, `Fixture category ${i + 1}`));
    const announcement = label('إعلان الفرع التجريبي', 'Fixture branch announcement');
    const products = productNames.map((name, i) => ({
      id: `fixture-product-${i}`, name, price: 25 + i, description: label('وصف الصنف التجريبي', 'Synthetic item description'),
      category_id: `fixture-category-${i}`, category_name: categories[i],
      image_url: `https://premieros.github.io/.com/catalog-product-sprite.svg#${['coffee-hot-p3','burgers-sandwiches-p1','desserts-p2'][i%3]}`,
    }));
    const menu = {
      table_name: '', table_id: '', branch_name: brand, currency: english ? 'EGP' : 'ج.م',
      appearance: { brand_name: brand, subtitle: label('قائمة الطلبات', 'Fixture branch menu'), banner_text: announcement },
      tables: [], products,
    };
    const identity = { id: 'synthetic-visit', order_type: 'pickup', table_id: null, table_name: '', has_request: false, status: 'open', pin_set: false };
    const writes: Array<{ fn: string; payload: Record<string, unknown> }> = [];
    const place: Array<Record<string, unknown>> = [];
    let placed = false;
    let guestSession = '';
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return route.continue();
      // Browser tests do not reach any external network or live branch.
      const fn = url.pathname.split('/').pop() || '';
      const payload = route.request().method() === 'POST' && url.pathname.includes('/rpc/') ? route.request().postDataJSON() : null;
      if (fn === 'qr_guest_entry') return route.fulfill({ json: { enabled: true, branch_name: brand, currency: menu.currency, tables: [] } });
      if (fn === 'qr_public_catalog' || fn === 'qr_guest_menu') return route.fulfill({ json: menu });
      if (fn === 'branch_website_theme_public') return route.fulfill({ json: 'dark' });
      if (fn === 'customer_support_qr_branch') return route.fulfill({ json: supportBranch });
      if (fn === 'qr_guest_lookup') return route.fulfill({ json: { registered: true } });
      if (fn === 'qr_guest_track') return route.fulfill({ json: {
        visit: { ...identity, has_request: placed },
        requests: placed ? [{ id: 'synthetic-pending-request', status: 'pending', items: place[0]?.p_items || [], created_at: '2027-01-01T08:00:00Z', requested_table: '' }] : [],
        bills: [], calls: [],
      } });
      if (fn === 'qr_guest_begin') {
        writes.push({ fn, payload });
        guestSession = payload.p_session;
        return route.fulfill({ json: identity });
      }
      if (fn === 'qr_guest_place') {
        writes.push({ fn, payload });
        place.push(payload);
        if (place.length === 1) return route.fulfill({ status: 500, json: { message: 'Synthetic transient response' } });
        placed = true;
        return route.fulfill({ json: { id: 'synthetic-pending-request', status: 'pending' } });
      }
      if (url.pathname.includes('/rpc/') && /place|submit|begin|save|change_fulfillment/.test(fn)) writes.push({ fn, payload });
      return route.fulfill({ json: null });
    });
    await page.goto(english ? '/?bunker_order=1#/qr/' + token : '/#/qr/' + token);
    const root = page.locator('main.customer-storefront.customer-order-menu');
    await expect(root).toHaveAttribute('lang', english ? 'en' : 'ar');
    await expect(root).toHaveAttribute('dir', english ? 'ltr' : 'rtl');
    await expect(page.getByRole('heading', { name: brand, exact: true })).toBeVisible();
    await expect(page.getByText(announcement, { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: productNames[0], exact: true })).toBeVisible();
    const nav = page.getByRole('navigation', { name: label('تصفح المنيو', 'Menu navigation') });
    const support = root.locator('header').getByRole('link', { name: label('الشكاوى والاستفسارات', 'Complaints'), exact: true });
    await expect(support).toHaveAttribute('href', '/#/customer-support/' + supportBranch + (english ? '?lang=en' : ''));
    const categoryList = page.getByRole('group', { name: label('أقسام المنيو', 'Menu categories') });
    const assertHeaderContrast = async () => {
      // Verify the actual composited heading/subtitle against the rendered
      // brand band, not merely the declared tokens or CSS selector.
      const ratios = await root.locator('.storefront-head').evaluate(header => {
        const rgb = (value: string) => (value.match(/[0-9.]+/g) || []).slice(0,3).map(Number);
        const luminance = (channels: number[]) => channels.map(value => {
          const c = value / 255;
          return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
        }).reduce((total, c, i) => total + c * [ .2126, .7152, .0722 ][i], 0);
        const background = rgb(getComputedStyle(header).backgroundColor);
        const backgroundLuminance = luminance(background);
        return [...header.querySelectorAll('h1, .storefront-brand-copy p')].map(node => {
          const style = getComputedStyle(node);
          const opacity = Number(style.opacity);
          const foreground = rgb(style.color).map((value, i) => value * opacity + background[i] * (1 - opacity));
          const foregroundLuminance = luminance(foreground);
          return (Math.max(backgroundLuminance, foregroundLuminance) + .05) / (Math.min(backgroundLuminance, foregroundLuminance) + .05);
        });
      });
      expect(ratios).toHaveLength(2);
      for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
    };
    await assertHeaderContrast();
    for (const width of [320,390,768,1024]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      await expect(nav).toBeVisible();
      const navBox = await nav.boundingBox();
      expect(navBox!.y + navBox!.height).toBeLessThanOrEqual(845);
      const columns = await root.locator('.cafe-food-grid').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
      expect(columns).toBe(width < 760 ? 2 : width < 1000 ? 3 : 4);
      expect(await categoryList.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
      const band = await root.locator('.storefront-head').boundingBox();
      const searchBox = await root.locator('.customer-search').boundingBox();
      const categoriesBox = await categoryList.boundingBox();
      const bannerBox = await root.locator('.storefront-banner').boundingBox();
      const firstCard = await root.locator('.cafe-food-card').first().boundingBox();
      expect(band!.y + band!.height).toBeLessThanOrEqual(searchBox!.y + 1);
      expect(searchBox!.y + searchBox!.height).toBeLessThanOrEqual(categoriesBox!.y + 1);
      expect(categoriesBox!.y + categoriesBox!.height).toBeLessThanOrEqual(bannerBox!.y + 1);
      expect(bannerBox!.y + bannerBox!.height).toBeLessThanOrEqual(firstCard!.y + 1);
      if (width === 390) expect(firstCard!.y).toBeLessThan(navBox!.y);
      if (width === 1024) {
        const firstAdd = page.getByRole('button', { name: label('إضافة ', 'Add ') + productNames[0], exact: true });
        for (let index = 0; index < 4; index++) {
          const addBox = await root.locator('.cafe-food-card').nth(index).locator('.customer-add').boundingBox();
          expect(addBox!.y + addBox!.height).toBeLessThanOrEqual(navBox!.y + 1);
        }
        // Actionability check without actually adding or placing an order.
        await firstAdd.click({ trial: true });
      }
      if (width === 390 || width === 1024) await test.info().attach(`storefront-${language}-${width}`, {
        body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png',
      });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    if (english) {
      await expect(root).toHaveAttribute('data-bunker-theme', 'dark');
      await page.getByRole('button', { name: 'Switch to light mode' }).click();
      await expect(root).toHaveAttribute('data-bunker-theme', 'light');
      await assertHeaderContrast();
      await test.info().attach('storefront-English-light-390', {
        body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png',
      });
    }
    const search = page.getByRole('textbox', { name: label('ابحث في المنيو', 'Search menu') });
    await search.fill('no matching product');
    await expect(page.getByText(label('لا توجد أصناف مطابقة للفلاتر.', 'No items match these filters.'), { exact: true })).toBeVisible();
    await page.getByRole('button', { name: label('مسح الفلاتر', 'Clear filters') }).click();
    await page.getByRole('button', { name: categories[10], exact: true }).click();
    await expect(page.getByRole('heading', { name: productNames[10], exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: productNames[0], exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: label('إضافة ', 'Add ') + productNames[10], exact: true }).click();
    await expect(root.locator('header').getByRole('link', { name: label('الشكاوى والاستفسارات', 'Complaints') })).toBeVisible();
    await page.getByRole('button', { name: label('زيادة الكمية', 'Increase quantity') }).click();
    await page.getByLabel(label('ملاحظات للموظف', 'Notes for our team')).fill('Synthetic note');
    await test.info().attach(`storefront-detail-${language}`, { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
    await page.getByRole('button', { name: english ? /Add to cart/ : /أضف إلى السلة/ }).click();
    const homeDock = page.getByRole('button', { name: english ? /View cart/ : /عرض السلة/ });
    await expect(homeDock).toBeVisible();
    const dockBox = await homeDock.boundingBox();
    const bottomNavBox = await nav.boundingBox();
    expect(dockBox!.y + dockBox!.height).toBeLessThanOrEqual(bottomNavBox!.y + 1);
    await homeDock.click();
    await expect(page.getByRole('spinbutton', { name: label('كمية ', 'Quantity of ') + productNames[10] })).toHaveValue('2');
    await expect(page.getByLabel(label('ملاحظات', 'Notes'), { exact: true })).toHaveValue('Synthetic note');
    const cartSummary = root.locator('.storefront-cart-summary--dock');
    await expect(cartSummary).toBeVisible();
    await cartSummary.scrollIntoViewIfNeeded();
    const sumBox = await cartSummary.boundingBox();
    const cartNavBox = await nav.boundingBox();
    expect(sumBox!.y + sumBox!.height).toBeLessThanOrEqual(cartNavBox!.y + 1);
    await test.info().attach(`storefront-cart-${language}`, { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
    expect(writes).toHaveLength(0);
    await page.getByRole('button', { name: label('اختيار طريقة استلام الطلب', 'Choose how to receive your order') }).click();
    const entry = page.locator('main.customer-storefront-entry');
    await expect(entry).toBeVisible();
    await expect(entry.getByRole('list', { name: label('مراحل إتمام الطلب', 'Checkout progress') })).toBeVisible();
    await page.getByRole('button', { name: english ? /Pickup/ : /استلام من المطعم/ }).click();
    await page.getByLabel(label('رقم الهاتف', 'Phone number'), { exact: true }).fill('01000000000');
    await page.getByRole('button', { name: label('متابعة', 'Continue'), exact: true }).click();
    await page.getByRole('button', { name: label('دخول المنيو', 'Open menu'), exact: true }).click();
    await expect(root.locator('.customer-cart')).toBeVisible();
    await expect(page.getByRole('spinbutton', { name: label('كمية ', 'Quantity of ') + productNames[10] })).toHaveValue('2');
    expect(writes.map(row => row.fn)).toEqual(['qr_guest_begin']);
    await page.getByRole('button', { name: label('إرسال الطلب للموظف', 'Place order'), exact: true }).click();
    const retry = page.getByRole('button', { name: label('إعادة إرسال نفس الطلب بأمان', 'Retry the same order'), exact: true });
    await expect(retry).toBeVisible();
    await expect(page.getByRole('spinbutton', { name: label('كمية ', 'Quantity of ') + productNames[10] })).toBeDisabled();
    await expect(page.getByText(label('وصل طلبك للموظف', 'Your order has reached our team'), { exact: true })).toHaveCount(0);
    expect(place).toHaveLength(1);
    expect(place[0]).toMatchObject({ p_token: token, p_session: guestSession, p_table: null, p_items: [
      { product_id: products[10].id, name: products[10].name, price: products[10].price, quantity: 2, notes: 'Synthetic note' },
    ] });
    await retry.click();
    await expect(page.getByText(label('وصل طلبك للموظف', 'Your order has reached our team'), { exact: true })).toBeVisible();
    await expect(page.getByText(label('بانتظار اعتماد الموظف', 'Awaiting approval'), { exact: true })).toBeVisible();
    expect(place).toHaveLength(2);
    expect(place[1]).toEqual(place[0]);
    expect(writes.map(row => row.fn)).toEqual(['qr_guest_begin','qr_guest_place','qr_guest_place']);
  });
}

test('Shared customer storefront disabled branch mobile WebKit scroll layout: no invented menu or order actions', async ({ page }) => {
  const writes: string[] = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (['localhost','127.0.0.1'].includes(url.hostname)) return route.continue();
    const fn = url.pathname.split('/').pop() || '';
    if (fn === 'qr_guest_entry') return route.fulfill({ json: { enabled: false } });
    if (fn === 'qr_menu') return route.fulfill({ status: 400, json: { message: 'QR_DISABLED' } });
    if (fn === 'qr_track') return route.fulfill({ json: { requests: [], bills: [], calls: [] } });
    if (url.pathname.includes('/rpc/') && /place|submit|begin|save/.test(fn)) writes.push(fn);
    return route.fulfill({ json: null });
  });
  await page.goto('/#/qr/' + generic);
  await expect(page.getByRole('alert')).toContainText('طلبات العملاء متوقفة مؤقتًا لهذا الفرع');
  await expect(page.locator('.cafe-food-card')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /إضافة/ })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('BUNKER printed link keeps its original brand-site redirect mobile WebKit scroll layout', async ({ page }) => {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (['localhost','127.0.0.1'].includes(url.hostname)) return route.continue();
    if (url.origin === 'https://bunker-egy.com') return route.fulfill({ contentType:'text/html', body:'<!doctype html><title>Mock brand site</title><main>Brand website</main>' });
    return route.fulfill({ json: null });
  });
  await page.goto('/#/qr/' + bunker);
  await expect(page).toHaveURL('https://bunker-egy.com/');
  await expect(page.getByText('Brand website', { exact: true })).toBeVisible();
});
