import { expect, test } from '@playwright/test';

const bunker = '3236a6be44494d89ba2b2a4e7c55fb140564f5a6ae5f4db7bcd7ace6eadeaf62';
const supportBranch = '11111111-2222-4333-8444-555555555555';
const fixture = {
  table_name: '', table_id: '', branch_name: 'BUNKER', currency: 'EGP',
  appearance: { brand_name:'BUNKER', subtitle:'Fixture cafe', banner_text:'Fixture announcement' },
  tables: [],
  products: Array.from({length:12}, (_, i) => ({
    id:'fixture-'+i, name:'Fixture item '+(i+1), price:50+i,
    description:'Synthetic menu item for layout verification',
    category_id:i<6?'main':'drinks', category_name:i<6?'Meals':'Drinks'
  })),
};

test('BUNKER mobile WebKit scroll layout: guest checkout and theme stay accessible', async ({ page }) => {
  let liveMutations = 0;
  await page.setViewportSize({ width:320,height:568 });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return route.continue();
    const fn = url.pathname.split('/').pop();
    if (fn === 'qr_guest_entry') return route.fulfill({json:{enabled:true, branch_name:'BUNKER', currency:'EGP', tables:[]}});
    if (fn === 'qr_public_catalog') return route.fulfill({json:fixture});
    if (fn === 'branch_website_theme_public') return route.fulfill({json:'dark'});
    if (fn === 'customer_support_qr_branch') return route.fulfill({json:supportBranch});
    if (/\/rpc\/(?:.*place.*|.*submit.*|.*begin.*|.*save.*)/.test(url.pathname)) liveMutations++;
    // No requests can reach an external network or production.
    return route.fulfill({json:null});
  });
  await page.goto('/?bunker_order=1#/qr/'+bunker);
  const menu = page.locator('main.customer-order-menu');
  await expect(menu).toBeVisible();
  await expect(page.getByRole('heading',{name:'Fixture item 1',exact:true})).toBeVisible();
  await expect(menu).toHaveAttribute('data-bunker-theme','dark');
  const support = page.getByRole('link',{name:'Complaints',exact:true});
  await expect(support).toBeVisible();
  await expect(menu.locator('header').getByRole('link',{name:'Complaints',exact:true})).toHaveCount(1);
  await expect(support).toHaveAttribute('href',`/#/customer-support/${supportBranch}?lang=en`);
  expect(await support.evaluate(el=>getComputedStyle(el).position)).toBe('static');
  for (const width of [390, 1024]) {
    await page.setViewportSize({width,height:844});
    await test.info().attach('synthetic-bunker-dark-'+width, {body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
  }
  await page.getByRole('button',{name:'Switch to light mode'}).click();
  await expect(menu).toHaveAttribute('data-bunker-theme','light');
  for (const width of [320,390,768,1024]) {
    await page.setViewportSize({width,height:720});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth+1)).toBe(true);
    await expect(page.getByRole('navigation',{name:'Menu navigation'})).toBeVisible();
    if (width === 390 || width === 1024) await test.info().attach('synthetic-bunker-light-'+width,{body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
  }
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'Drinks',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Fixture item 7',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Add Fixture item 7',exact:true}).click();
  await expect(menu.locator('header').getByRole('link',{name:'Complaints',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Increase quantity'}).click();
  await page.getByLabel('Notes for our team').fill('Fixture note');
  await page.getByRole('button',{name:/Add to cart/}).click();
  await page.getByRole('button',{name:/View cart/}).click();
  await expect(page.getByRole('spinbutton',{name:'Quantity of Fixture item 7'})).toHaveValue('2');
  await page.getByRole('button',{name:'Choose how to receive your order'}).click();
  await expect(page.getByRole('heading',{name:'How would you like your order?'})).toBeVisible();
  await expect(page.locator('main.customer-entry')).toHaveAttribute('data-bunker-theme','light');
  await page.getByRole('button',{name:/Delivery/}).click();
  await expect(page.getByLabel('Phone number')).toBeVisible();
  await page.getByRole('button',{name:'Back to menu'}).click();
  await expect(page.getByRole('button',{name:/View cart/})).toBeVisible();
  // Follow the deployed link in the browser instead of only checking text.
  const supportHref=await page.locator('header').getByRole('link',{name:'Complaints',exact:true}).getAttribute('href');
  expect(supportHref).not.toBeNull();
  await page.goto(new URL(supportHref!,page.url()).href);
  await expect(page.getByRole('heading',{name:'Complaints & inquiries'})).toBeVisible();
  await expect(page.getByLabel('Your name')).toBeVisible();
  await expect(page.getByLabel('Phone number')).toBeVisible();
  expect(new URL(page.url()).searchParams.has('bunker_order')).toBe(false);
  expect(liveMutations).toBe(0);
});
