import { expect, test } from '@playwright/test';

for (const lang of ['ar','en'] as const) {
  test(`public Premier blue homepage and direct sign-in mobile WebKit scroll layout (${lang})`, async ({page})=>{
    test.setTimeout(60000);
    await page.route('**/*',route=>{
      const {hostname}=new URL(route.request().url());
      return hostname==='127.0.0.1'||hostname==='localhost'?route.continue():route.abort();
    });
    await page.addInitScript(language=>{
      localStorage.setItem('pos_lang',language);localStorage.setItem('pos_lang_preference_locked','1');
      localStorage.setItem('pos_theme','light');localStorage.setItem('pos_ui_theme','premier-refresh-copper');localStorage.setItem('vessa_accent','copper');
    },lang);
    await page.setViewportSize({width:1440,height:900});
    await page.goto('/');
    const landing=page.getByTestId('premier-company-landing');
    await expect(landing).toBeVisible();
    await expect(landing).toHaveAttribute('dir',lang==='ar'?'rtl':'ltr');
    await expect(page.locator('html')).toHaveAttribute('data-accent','cobalt');
    await expect(landing.getByTestId('landing-register')).toHaveCSS('background-color','rgb(39, 71, 196)');
    await expect(landing.getByTestId('landing-gallery').locator('figure')).toHaveCount(4);
    await expect(landing.getByTestId('landing-features').locator('article')).toHaveCount(8);
    await expect.poll(()=>landing.getByTestId('landing-gallery').locator('img').first().evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBe(640);
    await expect(landing.getByTestId('landing-partners')).toHaveCount(0);
    await expect(landing.getByTestId('partner-names')).toHaveCount(0);
    expect(await landing.locator('main').evaluate(el=>el.lastElementChild?.id)).toBe('premier-about');
    const scenes=['point-of-sale','restaurant-kitchen','accounting','inventory','reports','branches','digital-orders','integrations'];
    const images=landing.getByTestId('landing-features').locator('img');
    await expect(images).toHaveCount(scenes.length);
    for (let i=0; i<scenes.length; i++) {
      await expect(images.nth(i)).toHaveAttribute('src',new RegExp('/auth/feature-scenes/'+scenes[i]+'[.]webp$'));
      await images.nth(i).scrollIntoViewIfNeeded();
      await expect.poll(()=>images.nth(i).evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBe(640);
    }
    await page.evaluate(()=>window.scrollTo(0,0));
    for (const width of [320,390,768,1024,1440]) {
      await page.setViewportSize({width,height:850});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect(landing.getByTestId('landing-login')).toBeInViewport();
      if (width===390 || width===1440) await test.info().attach(`landing-${lang}-${width}`,{body:await page.screenshot({fullPage:true,animations:'disabled'}),contentType:'image/png'});
    }
    await landing.getByRole('button',{name:lang==='ar'?'استكشف الحلول':'Explore solutions'}).click();
    await expect(landing.getByTestId('landing-features').locator('article').first()).toBeInViewport();
    await landing.getByTestId('landing-login').click();
    await expect(page).toHaveURL(/#\/login$/);
    await expect(page.getByTestId('login-submit')).toBeInViewport();
    await expect(page.getByTestId('login-submit')).toHaveCSS('background-color','rgb(39, 71, 196)');
    await expect(page.getByTestId('login-mode-toggle').getByRole('button')).toHaveCount(2);
    await page.locator('#login-username').fill('fixture');
    await page.getByTestId('login-mode-toggle').getByRole('button').nth(1).click();
    await expect(page.locator('#login-email')).toBeVisible();
    await page.getByTestId('login-register-link').click();
    await expect(page.getByTestId('register-surface')).toBeVisible();
  });
}
