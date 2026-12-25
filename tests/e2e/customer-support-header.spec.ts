import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const branch='d56aae83-f1b3-4153-9224-87594500368d';
test('BUNKER public website keeps a single visible English Complaints link in the header', async ({page})=>{
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if (['localhost','127.0.0.1'].includes(url.hostname)) return route.continue();
    if(url.pathname==='/branch-contact.js') return route.fulfill({contentType:'application/javascript',body:readFileSync('public/branch-contact.js','utf8')});
    if(url.pathname.endsWith('/branch_contact_links')) return route.fulfill({json:{instagram:'https://example.invalid/instagram',facebook:'https://example.invalid/facebook'}});
    return route.fulfill({json:null});
  });
  await page.goto('/bunker/index.html');
  const header=page.locator('header');
  const complaints=header.getByRole('link',{name:'Complaints',exact:true});
  await expect(complaints).toBeVisible();
  await expect(complaints).toHaveAttribute('href','https://premieros.pages.dev/#/customer-support/'+branch+'?lang=en');
  await expect(header.getByRole('link',{name:'Instagram'})).toBeVisible();
  await expect(page.getByRole('link',{name:'الشكاوى والاستفسارات',exact:true})).toHaveCount(0);
  for(const width of [320,390,768,1024,1440]){
    await page.setViewportSize({width,height:800});
    await expect(complaints).toBeVisible();
    await expect(header.getByRole('link',{name:'Order now',exact:true})).toBeVisible();
    expect(await complaints.evaluate(el=>{const rect=el.getBoundingClientRect();return rect.left>=0&&rect.right<=window.innerWidth+1})).toBe(true);
  }
});

test('English customer complaint collects required name and phone and gets a tracking code after confirmed save', async ({page})=>{
  const captured:Record<string,unknown>[]=[];
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if (['localhost','127.0.0.1'].includes(url.hostname)) return route.continue();
    if(url.pathname.endsWith('/customer_support_start_with_contact')){
      const args=route.request().postDataJSON();
      captured.push(args);
      return route.fulfill({json:args.p_code});
    }
    return route.fulfill({json:null});
  });
  await page.goto('/#/customer-support/'+branch+'?lang=en');
  await expect(page.getByRole('heading',{name:'Complaints & inquiries'})).toBeVisible();
  await page.getByLabel('Your message').fill('Synthetic support request');
  await expect(page.getByRole('button',{name:'Send',exact:true})).toBeDisabled();
  await page.getByLabel('Your name').fill('Test Customer');
  await page.getByLabel('Phone number').fill('12');
  await expect(page.getByRole('button',{name:'Send',exact:true})).toBeDisabled();
  await page.getByLabel('Phone number').fill('+20 100-000-0000');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect(page.getByLabel('Your tracking code')).toHaveValue(/^[0-9a-f]{32}$/);
  expect(captured).toHaveLength(1);
  expect(captured[0]).toMatchObject({p_branch:branch,p_kind:'complaint',p_body:'Synthetic support request',p_name:'Test Customer',p_phone:'+201000000000'});
});
