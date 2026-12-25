import { expect, test } from '@playwright/test';

for (const lang of ['ar', 'en'] as const) {
  test(`direct login is usable in ${lang} on mobile and desktop`, async ({ page }) => {
    await page.route('**/*', route => {
      const { hostname } = new URL(route.request().url());
      return hostname === '127.0.0.1' || hostname === 'localhost' ? route.continue() : route.abort();
    });
    await page.addInitScript(language => {
      localStorage.setItem('pos_lang', language);
      localStorage.setItem('pos_lang_preference_locked', '1');
    }, lang);
    await page.setViewportSize({ width: 390, height: 680 });
    await page.goto('/#/login');
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    await expect(page.locator('#login-username')).toBeVisible();
    await expect(page.locator('#login-pin')).toBeVisible();
    await expect(page.getByTestId('login-submit')).toBeInViewport();

    const options = page.getByTestId('login-mode-toggle').getByRole('button');
    await expect(options).toHaveCount(2);
    await options.nth(1).click();
    await expect(options.nth(1)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#login-email')).toBeVisible();
    await expect(page.locator('#login-password')).toBeVisible();
    await expect(page.getByTestId('login-register-link')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByTestId('login-video-frame')).toBeVisible();
    await expect(page.getByTestId('login-submit')).toBeInViewport();
  });
}

test('login does not download the customer QR page or the showcase video on arrival', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  const requests: string[] = [];
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  await page.route('**/*', route => {
    const { hostname } = new URL(route.request().url());
    return hostname === '127.0.0.1' || hostname === 'localhost' ? route.continue() : route.abort();
  });
  let releaseVideo!: () => void;
  const videoPaused = new Promise<void>(resolve => { releaseVideo = resolve; });
  await page.route('**/auth/premier-login-motion.mp4', async route => {
    await videoPaused;
    await route.abort().catch(() => {});
  });
  await page.goto('/#/login');
  await expect(page.getByTestId('login-form')).toBeVisible();
  const preview = page.getByTestId('login-video-frame');
  await expect(preview).toBeVisible();
  await expect(preview.locator('video')).toHaveCount(0);
  expect(requests.some(path => /GuestEntryGate|premier-login-motion\.mp4/.test(path))).toBe(false);
  const tour = preview.getByRole('button');
  const videoRequest = page.waitForRequest(request => request.url().endsWith('/auth/premier-login-motion.mp4'));
  await tour.click();
  await videoRequest;
  await expect(tour).toHaveAttribute('aria-expanded', 'true');
  await tour.click();
  await expect(preview.locator('video')).toHaveCount(0);
  await expect(tour).toBeFocused();
  releaseVideo();
  await context.close();
});


test('customer QR opens its own entry without loading the staff login', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const token = 'a'.repeat(64);
  const requests: string[] = [];
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  await page.route('**/*', route => {
    const { hostname, pathname } = new URL(route.request().url());
    if (hostname === '127.0.0.1' || hostname === 'localhost') return route.continue();
    if (pathname.endsWith('/qr_guest_entry')) {
      expect(route.request().postDataJSON().p_token).toBe(token);
      return route.fulfill({ json: { enabled: true, closed: true, branch_name: 'Demo restaurant' } });
    }
    return route.abort();
  });
  await page.goto(`/#/qr/${token}`);
  await expect(page.getByText('Demo restaurant')).toBeVisible();
  await expect(page.locator('#login-username')).toHaveCount(0);
  expect(requests.some(path => /GuestEntryGate-/.test(path))).toBe(true);
  expect(requests.some(path => /LoginPage-/.test(path))).toBe(false);
  await context.close();
});

test('legacy browser without AbortSignal timeout can send PIN login once', async ({ page }) => {
  let lookups = 0, authAttempts = 0;
  await page.setViewportSize({width:1024,height:768});
  await page.addInitScript(() => {
    Object.defineProperty(AbortSignal,'timeout',{configurable:true,value:undefined});
    Object.defineProperty(AbortSignal,'any',{configurable:true,value:undefined});
    localStorage.setItem('pos_lang','en');
    localStorage.setItem('pos_lang_preference_locked','1');
  });
  await page.route('**/*', async route => {
    const {hostname,pathname} = new URL(route.request().url());
    if(hostname==='127.0.0.1'||hostname==='localhost') return route.continue();
    if(pathname.endsWith('/get_login_email')) {
      lookups++;
      return route.fulfill({json:{success:true,email:'fixture@example.test'}});
    }
    if(pathname.endsWith('/auth/v1/token')) {
      authAttempts++;
      return route.fulfill({status:400,json:{code:'invalid_credentials',msg:'Invalid login credentials'}});
    }
    if(pathname.endsWith('/record_login_failure')) return route.fulfill({json:{success:true}});
    return route.abort();
  });
  await page.goto('/#/login');
  await page.locator('#login-username').fill('fixture');
  await page.locator('#login-pin').fill('1234');
  await page.getByTestId('login-form').evaluate(form => {
    form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  });
  await expect.poll(() => authAttempts).toBe(1);
  await expect(page.getByTestId('login-submit')).toBeEnabled();
  expect(lookups).toBe(1);
  expect(authAttempts).toBe(1);
  expect(await page.getByTestId('login-surface').evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(767);
});
