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
  await page.route('**/auth/premier-company-tour.mp4', async route => {
    await videoPaused;
    await route.abort().catch(() => {});
  });
  await page.goto('/#/login');
  await expect(page.getByTestId('login-form')).toBeVisible();
  const preview = page.getByTestId('login-video-frame');
  await expect(preview).toBeVisible();
  await expect(preview.locator('video')).toHaveCount(0);
  expect(requests.some(path => /GuestEntryGate|premier-(?:login-motion|company-tour)\.mp4/.test(path))).toBe(false);
  const tour = preview.getByRole('button');
  const videoRequest = page.waitForRequest(request => request.url().endsWith('/auth/premier-company-tour.mp4'));
  await tour.click();
  await videoRequest;
  expect(requests.some(path => path.endsWith('/auth/premier-login-motion.mp4'))).toBe(false);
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


for (const lang of ['ar', 'en'] as const) {
  test(`Premier company login mobile WebKit scroll layout in ${lang}`, async ({ page }) => {
    let mutationRequests = 0;
    await page.route('**/*', route => {
      const { hostname, pathname } = new URL(route.request().url());
      if (hostname === '127.0.0.1' || hostname === 'localhost') return route.continue();
      if (pathname.endsWith('/auth/v1/token') || pathname.endsWith('/register_trial_tenant')) mutationRequests++;
      return route.abort();
    });
    await page.addInitScript(language => {
      localStorage.setItem('pos_lang', language);
      localStorage.setItem('pos_lang_preference_locked', '1');
    }, lang);
    await page.goto('/#/login');
    const showcase = page.getByTestId('login-company-showcase');
    await expect(page.getByTestId('login-form')).toBeVisible();
    await expect(showcase.locator('.premier-login-solutions li')).toHaveCount(4);
    const company = page.locator('.premier-company-login');
    await expect(company).toHaveCSS('background-color','rgb(246, 247, 244)');
    await expect(page.getByTestId('login-submit')).toHaveCSS('background-color','rgb(168, 72, 28)');
    await expect(showcase).not.toContainText(/الذكاء الاصطناعي|حلول.{0,2}ذكية|\bAI\b|intelligent solutions/i);
    await expect(showcase.locator('svg.lucide-bot')).toHaveCount(0);
    await expect(showcase.getByRole('heading',{name:lang==='ar'?'ربط الأنظمة وتطوير العمليات':'Business integrations'})).toBeVisible();

    for (const [width, height] of [[320,568],[390,844],[768,1024],[844,390],[1440,900]]) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByTestId('login-submit').scrollIntoViewIfNeeded();
      await expect(page.getByTestId('login-submit')).toBeInViewport();
      await showcase.scrollIntoViewIfNeeded();
      await expect(showcase.getByRole('heading',{level:2})).toBeVisible();
      if (width === 390 || width === 1440) {
        await page.evaluate(() => scrollTo(0, 0));
        await test.info().attach(`company-login-${lang}-${width}`, {
          body: await page.screenshot({fullPage:true,animations:'disabled'}), contentType:'image/png'
        });
      }
    }
    await page.getByTestId('login-language-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'ltr' : 'rtl');
    await expect(page.getByTestId('login-form')).toBeVisible();
    await page.getByTestId('login-mode-toggle').getByRole('button').nth(1).click();
    await expect(page.locator('#login-email')).toBeVisible();
    await expect(page.locator('#login-password')).toBeVisible();
    await page.getByTestId('login-register-link').click();
    await expect(page.getByTestId('register-surface')).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId('login-form')).toBeVisible();
    // No sign-in or registration was submitted; no external network calls were allowed.
    expect(mutationRequests).toBe(0);
  });
}

test('company login preserves email authentication submission and error handling', async ({ page }) => {
  let attempts = 0;
  await page.addInitScript(() => {
    localStorage.setItem('pos_lang','en');
    localStorage.setItem('pos_lang_preference_locked','1');
  });
  await page.route('**/*', async route => {
    const {hostname,pathname} = new URL(route.request().url());
    if(hostname==='127.0.0.1'||hostname==='localhost') return route.continue();
    if(pathname.endsWith('/auth/v1/token')) {
      attempts++;
      const payload = route.request().postDataJSON();
      expect(payload.email).toBe('fixture@example.test');
      expect(payload.password).toBe('fixture-password');
      return route.fulfill({status:400,json:{code:'invalid_credentials',msg:'Invalid login credentials'}});
    }
    if(pathname.endsWith('/record_login_failure')) return route.fulfill({json:{success:true}});
    return route.abort();
  });
  await page.goto('/#/login');
  await page.getByTestId('login-mode-toggle').getByRole('button').nth(1).click();
  await page.locator('#login-email').fill('fixture@example.test');
  await page.locator('#login-password').fill('fixture-password');
  await page.getByTestId('login-submit').click();
  await expect.poll(()=>attempts).toBe(1);
  await expect(page.getByTestId('login-submit')).toBeEnabled();
  await expect(page.getByTestId('login-form')).toBeVisible();
});
