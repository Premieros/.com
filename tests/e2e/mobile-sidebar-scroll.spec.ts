import { expect, test } from '@playwright/test';
import { reportDatePreset } from '../../src/features/reporting/reportDatePresets';

const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
const uid = '00000000-0000-0000-0000-000000000041';
const branch = '00000000-0000-0000-0000-000000000042';

for (const lang of ['ar', 'en'] as const) {
  test(`Premier mobile drawer owns scrolling in ${lang}`, async ({ page }) => {
    // This single regression covers the drawer, reports, and the full floor-plan
    // editing lifecycle. Give the scenario time without relaxing assertions.
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 360, height: 460 });
    const areaId = '00000000-0000-0000-0000-000000000043';
    const tableId = '00000000-0000-0000-0000-000000000044';
    const table = { id: tableId, name: 'Terrace 2', branch_id: branch, area_id: areaId, capacity: 6,
      status: 'vacant', shape: 'round', layout: { x: 30, y: 50, w: 120, h: 80 }, is_active: true };
    const occupiedId = '00000000-0000-0000-0000-000000000045';
    const dineOrderId = '00000000-0000-0000-0000-000000000046';
    const quickOrderId = '00000000-0000-0000-0000-000000000047';
    const orderFixture = { branch_id: branch, status: 'open', created_at: '2026-12-07T10:00:00Z', total: 125, guest_count: 2 };
    let drawing: Array<{ kind: string; x1: number; y1: number; x2: number; y2: number; text?: string }> = [];
    let drawingRevision = 0;
    let background: { revision: string; width: number; height: number } | null = null;
    let imageData = '';
    let areaRemoved = false;
    let savedLayout: { x: number; y: number; w: number; h: number } | undefined;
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
      if (url.pathname.endsWith('/branches')) return json([{ id: branch, name: 'Drawer Test Branch', is_active: true, organization_id: branch }]);
      if (url.pathname.endsWith('/rpc/get_branch_business_runtime')) return json({ business_type: 'restaurant', business_profile: null });
      if (url.pathname.endsWith('/dining_areas')) return json(areaRemoved ? [] : [{ id: areaId, branch_id: branch, name: 'Terrace', sort_order: 1, floor_drawing: drawing, floor_drawing_revision: drawingRevision, floor_background: background }]);
      if (url.pathname.endsWith('/dining_tables')) return json([...(table.is_active ? [table] : []), {
        ...table, id: occupiedId, name: 'Terrace 3', is_active: true, area_id: areaRemoved ? null : areaId,
        status: 'occupied', layout: { x: 215, y: 30, w: 120, h: 80 },
      }]);
      if (url.pathname.endsWith('/dining_area_backgrounds')) return json({ image_data: imageData });
      if (url.pathname.endsWith('/floor_plan_set_background')) {
        const body = route.request().postDataJSON();
        expect(body.p_area_id).toBe(areaId);
        expect(body.p_expected_revision).toBeNull();
        imageData = body.p_image;
        background = { revision: '00000000-0000-0000-0000-000000000048', width: body.p_width, height: body.p_height };
        return json({ success: true, background });
      }
      if (url.pathname.endsWith('/floor_plan_archive_table')) {
        const body = route.request().postDataJSON();
        expect(body.p_table_id).toBe(tableId);
        table.is_active = false;
        return json({ success: true });
      }
      if (url.pathname.endsWith('/floor_plan_remove_custom_area')) {
        const body = route.request().postDataJSON();
        expect(body).toMatchObject({ p_area_id: areaId, p_keep_tables: true });
        areaRemoved = true;
        return json({ success: true, tables: 1 });
      }
      if (url.pathname.endsWith('/authorize_pos_order_access')) {
        expect(route.request().postDataJSON()).toEqual({ p_order_id: quickOrderId });
        return json({ success: true, branch_id: branch });
      }
      if (url.pathname.endsWith('/orders') && url.searchParams.get('id') === `eq.${quickOrderId}`) {
        return json([{
          ...orderFixture, id: quickOrderId, table_id: null, order_type: 'takeaway',
          order_number: 'QUICK-43', items: [], table: null,
        }]);
      }
      if (url.pathname.endsWith('/orders')) return json([
        { ...orderFixture, id: dineOrderId, table_id: occupiedId, order_type: 'dine_in', order_number: 'DINE-42' },
        { ...orderFixture, id: quickOrderId, table_id: null, order_type: 'takeaway', order_number: 'QUICK-43' },
      ]);
      if (url.pathname.endsWith('/order_items')) return json([
        { id: dineOrderId, order_id: dineOrderId, quantity: 1, unit_price: 125, total: 125 },
        { id: quickOrderId, order_id: quickOrderId, quantity: 1, unit_price: 125, total: 125 },
      ]);
      if (url.pathname.endsWith('/get_pos_order_operator_labels')) {
        return json([{ order_id: dineOrderId, cashier_id: uid, operator_name: 'Test Operator' }]);
      }
      if (url.pathname.endsWith('/floor_plan_save_drawing')) {
        const body = route.request().postDataJSON();
        expect(body.p_area_id).toBe(areaId);
        expect(body.p_revision).toBe(drawingRevision);
        drawing = body.p_elements;
        drawingRevision += 1;
        return json({ success: true, revision: drawingRevision });
      }
      if (url.pathname.endsWith('/floor_plan_update_table')) {
        const body = route.request().postDataJSON();
        expect(body.p_table_id).toBe(tableId);
        savedLayout = body.p_layout;
        table.capacity = body.p_capacity;
        table.shape = body.p_shape;
        table.layout = body.p_layout;
        return json({ success: true, table_id: tableId });
      }
      return json([]);
    });
    await page.goto('/#/login');
    await page.locator('#login-username').fill('drawer-fixture');
    await page.locator('#login-pin').fill('1234');
    await page.locator('form').getByRole('button', { name: /دخول|Sign in/i }).click();
    await expect(page).toHaveURL(/#\/dashboard$/);
    const shell = page.getByTestId('app-shell');
    const html = page.locator('html');
    const drawer = page.getByTestId('app-navigation');
    await expect(shell).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    await expect(html).not.toHaveCSS('overflow-y', 'hidden');
    await expect(page.getByTestId('mobile-bottom-nav')).toHaveCount(0);
    const openDrawer = page.getByTestId('sidebar-open');
    const closeDrawer = page.getByTestId('sidebar-close');
    await page.setViewportSize({ width: 768, height: 460 });
    await expect(openDrawer).toHaveCSS('min-height', '44px');
    await page.setViewportSize({ width: 360, height: 460 });
    await expect(openDrawer).toHaveCSS('min-height', '44px');
    await openDrawer.click();
    await expect(closeDrawer).toBeFocused();
    await expect(closeDrawer).toHaveCSS('min-height', '44px');
    await expect(drawer.getByTestId('nav-item-dashboard')).toHaveCSS('min-height', '44px');
    await expect(shell).toHaveAttribute('data-mobile-sidebar-open', 'true');
    await expect(html).toHaveCSS('overflow-y', 'hidden');
    const mobileAccount = drawer.getByTestId('mobile-sidebar-controls');
    await expect(mobileAccount.getByTestId('mobile-theme-toggle')).toBeHidden();
    await mobileAccount.locator(':scope > summary').click();
    await expect(mobileAccount.getByTestId('mobile-theme-toggle')).toBeVisible();
    await mobileAccount.locator(':scope > summary').click();
    await expect(drawer).toHaveCSS('touch-action', 'pan-y');
    await expect(drawer).toHaveCSS('overscroll-behavior-y', 'contain');
    await expect(page.getByTestId('mobile-sidebar-backdrop')).toHaveCSS('touch-action', 'none');
    await expect(page.getByTestId('app-bottom-footer')).toHaveCount(0);

    await expect.poll(() => drawer.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    const windowScroll = await page.evaluate(() => window.scrollY);
    await drawer.hover();
    await page.mouse.wheel(0, 380);
    await expect.poll(() => drawer.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(windowScroll);

    await page.keyboard.press('Escape');
    await expect(openDrawer).toBeFocused();
    await expect(shell).not.toHaveAttribute('data-mobile-sidebar-open', 'true');
    await openDrawer.click();
    await closeDrawer.click();
    await expect(openDrawer).toBeFocused();
    await expect(shell).not.toHaveAttribute('data-mobile-sidebar-open', 'true');
    await expect(html).not.toHaveCSS('overflow-y', 'hidden');
    await expect(page.getByTestId('mobile-bottom-nav')).toHaveCount(0);

    await openDrawer.click();
    await drawer.getByTestId('nav-group-toggle-reports').click();
    const reportsLink = drawer.getByTestId('nav-item-reports');
    if (process.env.CLIVO_SCREENSHOT_DIR) {
      await page.setViewportSize({ width: 400, height: 820 });
      await reportsLink.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.CLIVO_SCREENSHOT_DIR}/Premier-Navigation-${lang}.png` });
      await page.setViewportSize({ width: 360, height: 460 });
    }
    await expect(reportsLink).toHaveCSS('min-height', '44px');
    await reportsLink.click();
    await expect(page).toHaveURL(/#\/reports$/);
    await expect(shell).not.toHaveAttribute('data-mobile-sidebar-open', 'true');
    const header = page.getByTestId('app-header');
    const main = page.getByTestId('app-main');
    await expect(main).toBeFocused();
    const pageTools = main.getByTestId('page-top-controls');
    const actions = pageTools.getByTestId('workspace-actions');
    await expect(header.getByTestId('page-title')).toHaveText(lang === 'ar' ? 'التقارير' : 'Reports');
    await expect(header.getByRole('heading', { level: 1 })).toHaveCount(1);
    const headerSurface = await header.evaluate(element => ({
      surface: getComputedStyle(element).backgroundColor,
      page: getComputedStyle(element.parentElement!).backgroundColor,
      border: getComputedStyle(element).borderTopColor,
    }));
    expect(headerSurface.surface).not.toBe(headerSurface.page);
    expect(headerSurface.border).not.toBe('rgba(0, 0, 0, 0)');
    await expect(header.getByTestId('reports-header-actions')).toHaveCount(0);
    await expect(pageTools.getByTestId('workspace-mobile-pages')).toHaveCount(0);
    await expect(pageTools.getByTestId('page-branch-wrapper')).toBeVisible();
    await expect(actions.locator('summary')).toHaveCount(0);
    const filters = pageTools.getByTestId('toggle-reports-filters');
    await filters.click();
    const filterDialog = page.getByRole('dialog', { name: lang === 'ar' ? 'فترة مخصّصة' : 'Custom dates' });
    await expect(filterDialog).toBeVisible();
    await expect(filterDialog.getByTestId('apply-summary-filters')).toBeVisible();
    await expect(filterDialog.getByTestId('report-calendar-grid')).toBeVisible();
    await filterDialog.getByTestId('report-center-manual-date-toggle').click();
    await expect(filterDialog.getByLabel(lang === 'ar' ? 'من تاريخ' : 'From', { exact: true })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(filterDialog).toHaveCount(0);
    await expect(filters).toBeFocused();

    const directory = pageTools.getByTestId('toggle-reports-directory');
    for (const width of [360, 768, 1280]) {
      await page.setViewportSize({ width, height: 720 });
      const [directoryBox, filtersBox, contentBox] = await Promise.all([
        directory.boundingBox(), filters.boundingBox(), main.getByTestId('premier-reports-content').boundingBox(),
      ]);
      expect(directoryBox).not.toBeNull();
      expect(filtersBox).not.toBeNull();
      expect(contentBox).not.toBeNull();
      expect(contentBox!.y).toBeGreaterThanOrEqual(filtersBox!.y + filtersBox!.height);
      expect(Math.max(directoryBox!.width, filtersBox!.width)).toBeLessThan(width);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    await page.setViewportSize({ width: 360, height: 460 });

    await filters.click();
    await expect(filterDialog).toBeVisible();
    const today = filterDialog.getByRole('button', { name: lang === 'ar' ? 'اليوم' : 'Today', exact: true });
    const todayRange = reportDatePreset('today');
    await today.click();
    await filterDialog.getByTestId('report-center-manual-date-toggle').click();
    await expect(filterDialog.getByLabel(lang === 'ar' ? 'من تاريخ' : 'From', { exact: true })).toHaveValue(todayRange.from);
    await expect(filterDialog.getByLabel(lang === 'ar' ? 'إلى تاريخ' : 'To', { exact: true })).toHaveValue(todayRange.to);
    await filterDialog.getByTestId('apply-summary-filters').click();
    await expect(filterDialog).toHaveCount(0);
    await expect(filters).toHaveAttribute('aria-expanded', 'false');
    await expect(filters.getByTestId('reports-applied-range')).toHaveText(`${todayRange.from} — ${todayRange.to}`);
    if (process.env.CLIVO_SCREENSHOT_DIR) {
      await page.screenshot({ path: `${process.env.CLIVO_SCREENSHOT_DIR}/Premier-Reports-${lang}.png` });
    }

    await expect(page).toHaveURL(new RegExp(`#/reports\\?from=${todayRange.from}&to=${todayRange.to}$`));
    const overviewUrl = page.url();
    const sameWorkspace = page.getByTestId('unified-reports-center');
    await sameWorkspace.evaluate(el => el.setAttribute('data-fixture-mounted', 'same-report-workspace'));
    await directory.click();
    const reportList = page.getByTestId('premier-reports-directory');
    await reportList.getByRole('button', { name: lang === 'ar' ? /^المبيعات حسب طريقة الدفع/ : /^Sales by Payment/ }).click();
    await expect(page).toHaveURL(new RegExp(`#/reports\\?type=sales_by_payment&from=${todayRange.from}&to=${todayRange.to}$`));
    const reportPicker = pageTools.getByTestId('reports-single-type-select');
    await expect(reportPicker).toHaveAccessibleName(lang === 'ar' ? 'اختر التقرير' : 'Select report');
    await expect(page.getByTestId('reports-single-type-select')).toHaveCount(1);
    await expect(header.getByTestId('page-title')).toHaveText(lang === 'ar' ? 'التقارير' : 'Reports');
    await expect(sameWorkspace).toHaveAttribute('data-fixture-mounted', 'same-report-workspace');
    await expect(reportPicker).toHaveValue('sales_by_payment');
    await expect(reportPicker.locator('option:checked')).toHaveText(lang === 'ar' ? 'المبيعات حسب طريقة الدفع' : 'Sales by Payment');
    const back = page.getByRole('button', { name: lang === 'ar' ? 'العودة إلى التقارير' : 'Back to reports' });
    await expect(back).toBeVisible();
    await back.click();
    await expect(page).toHaveURL(overviewUrl);
    await expect(sameWorkspace).toHaveAttribute('data-fixture-mounted', 'same-report-workspace');
    await expect(reportPicker).toHaveValue('overview');

    await page.goto('/#/floor-plan');
    const mapTable = page.getByTestId(`dining-map-table-${tableId}`);
    await expect(mapTable).toBeVisible();
    await expect(mapTable).toHaveCSS('left', '40px');
    await expect(mapTable).toHaveClass(/dining-map-round/);
    await mapTable.click();
    await page.getByRole('dialog').getByRole('button', { name: lang === 'ar' ? 'تعديل' : 'Edit', exact: true }).click();
    await expect(page.getByTestId('floor-table-name')).toHaveValue('Terrace 2');
    await expect(page.getByTestId('floor-table-capacity')).toHaveValue('6');
    await page.getByTestId('floor-table-capacity').fill('8');
    await page.getByTestId('floor-table-shape').selectOption('square');
    const draftTable = page.getByTestId('dining-map-draft');
    await draftTable.press('ArrowRight');
    await expect(draftTable).toHaveCSS('left', '50px');
    const draftBox = (await draftTable.boundingBox())!;
    await page.mouse.move(draftBox.x + draftBox.width / 2, draftBox.y + draftBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(draftBox.x + draftBox.width / 2 + 20, draftBox.y + draftBox.height / 2 + 10);
    await page.mouse.up();
    await expect(draftTable).toHaveCSS('left', '70px');
    await page.getByTestId('floor-table-save').click();
    await expect.poll(() => savedLayout).toEqual({ x: 60, y: 60, w: 120, h: 80 });
    await expect(mapTable).toHaveCSS('left', '70px');
    await expect(mapTable).toHaveClass(/dining-map-square/);
    await expect(mapTable).toContainText('8');
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);

    await page.getByTestId(`design-dining-area-${areaId}`).click();
    const roomPhoto = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 800; canvas.height = 1000;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#eadfcd';
      context.fillRect(0, 0, 320, 200);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    await page.getByTestId('floor-photo-upload').setInputFiles({
      name: 'room.png', mimeType: 'image/png', buffer: Buffer.from(roomPhoto, 'base64'),
    });
    await expect(page.getByRole('dialog').getByTestId('dining-map-background')).toHaveAttribute('width', '800');
    expect(imageData).toMatch(/^data:image\/jpeg;base64,\/9j\//);
    await page.getByTestId('drawing-tool-wall').click();
    const drawingSurface = page.getByTestId('floor-drawing-surface');
    await drawingSurface.click({ position: { x: 40, y: 30 } });
    await drawingSurface.click({ position: { x: 190, y: 30 } });
    await page.getByTestId('drawing-tool-label').click();
    await page.getByRole('textbox', { name: lang === 'ar' ? 'النص على الخريطة' : 'Map label' }).fill('Entrance');
    await drawingSurface.click({ position: { x: 110, y: 120 } });
    await page.getByTestId('floor-drawing-save').click();
    await expect.poll(() => drawing.map(element => element.kind)).toEqual(['wall', 'label']);
    await expect(page.getByTestId('floor-drawing-layer')).toContainText('Entrance');

    await page.goto('/#/pos');
    const posTables = page.getByTestId('pos-tables-workspace');
    const posHeader = page.getByTestId('pos-top-bar');
    await expect(posHeader.getByRole('button', { name: lang === 'ar' ? 'طلب جديد' : 'New order', exact: true })).toBeVisible();
    await expect.poll(() => posHeader.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
    const mapToggle = posTables.getByTestId('pos-dining-map-toggle');
    await expect(mapToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(posTables.getByTestId('floor-drawing-layer')).toContainText('Entrance');
    await expect(posTables.getByTestId('dining-map-background')).toBeVisible();
    await mapToggle.click();
    await expect(posTables.getByTestId('floor-drawing-layer')).toHaveCount(0);
    await mapToggle.click();
    await expect(posTables.getByTestId(`dining-map-table-${tableId}`)).toBeVisible();

    for (const width of [360, 1440]) {
      await page.setViewportSize({ width, height: 720 });
      await expect(page.getByTestId('pos-mobile-order-sheet')).toHaveCount(0);
      await expect(page.getByTestId('pos-catalog-shell')).toHaveCount(0);
      await expect(page.getByTestId('pos-mobile-command-dock')).toHaveCount(0);
      const [workspaceBox, mapBox] = await Promise.all([
        page.getByTestId('pos-main-workspace').boundingBox(), posTables.boundingBox(),
      ]);
      expect(workspaceBox).not.toBeNull();
      expect(mapBox).not.toBeNull();
      expect(mapBox!.width).toBe(workspaceBox!.width);
      const viewport = posTables.getByTestId('dining-map-scroll');
      await expect.poll(() => viewport.evaluate(node => ({
        horizontal: node.scrollWidth - node.clientWidth,
        vertical: node.scrollHeight - node.clientHeight,
      }))).toEqual({ horizontal: 0, vertical: 0 });
      const fitted = await posTables.getByTestId('dining-map-background').boundingBox();
      const fittedTable = await posTables.getByTestId(`dining-map-table-${tableId}`).boundingBox();
      expect(fitted).not.toBeNull();
      expect(fittedTable).not.toBeNull();
      expect(fitted!.height).toBeLessThan(1000);
      expect((fittedTable!.x - fitted!.x) / (fitted!.width / 800)).toBeCloseTo(70, 1);

    }
    const sizeToggle = posTables.getByTestId('dining-map-size-toggle');
    await sizeToggle.click();
    await expect(sizeToggle).toHaveAttribute('aria-pressed', 'true');
    expect((await posTables.getByTestId('dining-map-background').boundingBox())!.height).toBe(1000);
    await sizeToggle.click();
    await expect(sizeToggle).toHaveAttribute('aria-pressed', 'false');

    await expect(posTables.getByTestId(`dining-map-total-${occupiedId}`)).toContainText('125.00');
    await expect(posTables.getByTestId(`dining-map-operator-${occupiedId}`)).toHaveText('Test Operator');
    await posTables.getByTestId('pos-browse-takeaway').click();
    const ordersDrawer = page.getByTestId('pos-active-orders-drawer');
    const ordersDialog = page.getByRole('dialog');
    for (const width of [360, 1440]) {
      await page.setViewportSize({ width, height: 720 });
      await expect(ordersDialog).toBeVisible();
      await expect.poll(async () => {
        const box = await ordersDialog.boundingBox();
        if (!box) return false;
        return Math.abs(box.x + box.width / 2 - width / 2) < 2 && Math.abs(box.y + box.height / 2 - 360) < 2;
      }).toBe(true);
      const filterOffset = await ordersDrawer.evaluate(node => {
        const first = node.querySelector('[data-testid="pos-order-category-all"]')!;
        const next = node.querySelector('[data-testid="pos-order-category-tables"]')!;
        return Math.abs(first.getBoundingClientRect().y - next.getBoundingClientRect().y);
      });
      expect(filterOffset).toBeLessThan(2);
      await ordersDrawer.getByTestId('pos-order-category-all').click();
      const dineCard = ordersDrawer.getByTestId(`pos-open-order-${dineOrderId}`);
      const quickCard = ordersDrawer.getByTestId(`pos-open-order-${quickOrderId}`);
      await expect(dineCard).toContainText('125.00');
      await expect(dineCard).toContainText('Terrace 3');
      await expect(dineCard).toContainText('Test Operator');
      await expect(quickCard).toContainText('QUICK-43');
      const [dineBox, quickBox] = await Promise.all([dineCard.boundingBox(), quickCard.boundingBox()]);
      expect(dineBox!.y).toBe(quickBox!.y);
      expect(dineBox!.x).not.toBe(quickBox!.x);
      const results = ordersDrawer.getByTestId('pos-active-orders-results');
      expect(await results.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await ordersDrawer.getByTestId('pos-order-category-quick').click();
    }
    await expect(ordersDrawer.getByTestId('pos-order-category-quick')).toHaveAttribute('aria-pressed', 'true');
    await expect(ordersDrawer.getByText('QUICK-43', { exact: true })).toBeVisible();
    await expect(ordersDrawer.getByTestId(`pos-open-order-${dineOrderId}`)).toHaveCount(0);
    const search = ordersDrawer.getByRole('textbox');
    await search.fill('not-an-order');
    await expect(ordersDrawer.getByTestId(`pos-open-order-${quickOrderId}`)).toHaveCount(0);
    await search.fill('QUICK-43');
    await expect(page.getByTestId('pos-mobile-order-sheet')).toHaveCount(0);
    await ordersDialog.getByRole('button', { name: lang === 'ar' ? 'إغلاق الطلبات النشطة' : 'Close active orders' }).click();
    await posTables.getByTestId('pos-browse-takeaway').click();
    await ordersDrawer.getByTestId(`pos-open-order-${quickOrderId}`).press('Enter');
    await expect(page).toHaveURL(new RegExp(`/pos/${quickOrderId}$`));
    await expect(ordersDialog).toHaveCount(0);
    const actionBar = page.getByTestId('pos-top-action-bar');
    await expect(actionBar.getByText('#QUICK-43', { exact: true })).toBeVisible();
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 620 });
      const dock = page.getByTestId('pos-mobile-command-dock');
      const workspace = page.getByTestId('pos-main-workspace');
      await expect(dock).toBeVisible();
      const [workspaceBox, dockBox] = await Promise.all([workspace.boundingBox(), dock.boundingBox()]);
      expect(workspaceBox!.y + workspaceBox!.height).toBeLessThanOrEqual(dockBox!.y + 1);
      expect(await actionBar.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    }
    await page.setViewportSize({ width: 1440, height: 720 });
    await page.goto('/#/pos');
    await posTables.getByTestId(`dining-map-table-${tableId}`).click();
    await expect(posTables).toHaveCount(0);
    await expect(page.getByTestId('pos-mobile-order-sheet')).toBeVisible();
    await page.setViewportSize({ width: 360, height: 460 });
    await page.getByTestId('pos-mobile-nav-order').click();
    await expect(page.getByTestId('pos-mobile-order-sheet-panel')).toBeVisible();

    await page.goto('/#/floor-plan');
    await mapTable.click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByTestId('floor-archive-table').click();
    await expect(mapTable).toHaveCount(0);
    await expect(page.getByTestId(`dining-map-table-${occupiedId}`)).toBeVisible();

    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: lang === 'ar' ? 'حذف منطقة Terrace' : 'Delete area Terrace' }).click();
    await expect(page.getByTestId(`dining-area-${areaId}`)).toHaveCount(0);
    await expect(page.getByTestId(`dining-map-table-${occupiedId}`)).toBeVisible();

    await page.goto('/#/kitchen-display');
    await expect(header.getByTestId('page-title')).toHaveText(lang === 'ar' ? 'شاشة المطبخ' : 'Kitchen Display');
    await pageTools.getByRole('button', { name: lang === 'ar' ? 'ملء الشاشة' : 'Full screen', exact: true }).click();
    await expect(header).toBeHidden();
    await expect(page.getByTestId('kitchen-display')).toHaveClass(/kds-expanded/);
    await expect(page.getByTestId('app-content-shell')).toHaveCSS('padding-top', '0px');
    await page.getByRole('button', { name: lang === 'ar' ? 'إنهاء ملء الشاشة' : 'Exit full screen' }).click();
    await expect(header).toBeVisible();

    await page.getByTestId('sidebar-open').click();
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(html).not.toHaveCSS('overflow-y', 'hidden');
    await expect(page.getByTestId('app-sidebar')).toBeVisible();
    await expect(page.getByTestId('app-bottom-footer')).toHaveCount(0);
    const title = header.getByTestId('page-title');
    for (const width of [1024, 1280, 1536]) {
      await page.setViewportSize({ width, height: 720 });
      await expect(title).toBeVisible();
      await expect.poll(async () => (await title.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(96);
    }
  });
}
