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
