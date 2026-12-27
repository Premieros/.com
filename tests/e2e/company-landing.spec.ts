import { expect, test, type Page } from '@playwright/test';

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


test('homepage editor previews local changes and explicitly publishes one revision to the public page', async ({page,browser}) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const project = process.env.VITE_SUPABASE_URL || 'https://hvqlkapynjfjikqithvd.supabase.co';
  const uid='00000000-0000-4000-8000-000000000961';
  const branch='00000000-0000-4000-8000-000000000962';
  const user={id:uid,email:'landing-fixture@example.test',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
  const exp=Math.floor(Date.now()/1000)+3600;
  const encode=(value:object)=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const session={access_token:[encode({alg:'none',typ:'JWT'}),encode({...user,sub:uid,exp}),'mock-landing-signature'].join('.'),refresh_token:'mock-landing-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
  const writes: {p_content:Record<string,string>;p_revision:number}[]=[];
  let published:{revision:number;content:Record<string,string>}={revision:0,content:{}};
  async function installMock(target:Page,admin=false){
    await target.addInitScript(()=>{localStorage.setItem('pos_lang','en');localStorage.setItem('pos_lang_preference_locked','1');});
    await target.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
    await target.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(['127.0.0.1','localhost'].includes(url.hostname))return route.continue();
      if(url.origin!==project)return route.abort();
      const json=(value:unknown)=>route.fulfill({json:value});
      if(url.pathname.endsWith('/get_company_landing_content'))return json(published);
      if(url.pathname.endsWith('/publish_company_landing_content')){
        expect(admin).toBe(true);
        const body=request.postDataJSON() as typeof writes[number];writes.push(body);
        expect(body.p_revision).toBe(published.revision);
        published={revision:body.p_revision+1,content:body.p_content};return json(published.revision);
      }
      if(!admin)return route.abort();
      if(url.pathname.endsWith('/token'))return json(session);
      if(url.pathname.endsWith('/auth/v1/user'))return json(user);
      if(url.pathname.endsWith('/get_login_email'))return json({success:true,email:user.email});
      if(url.pathname.endsWith('/record_login_success'))return json({success:true});
      if(url.pathname.endsWith('/users'))return json([{id:uid,email:user.email,full_name:'Marketing Fixture',role:'super_admin',is_active:true,branch_id:branch,username:'landing-fixture'}]);
      if(url.pathname.endsWith('/branches'))return json([{id:branch,name:'Private fixture branch',is_active:true}]);
      return json([]);
    });
  }
  await installMock(page,true);
  const publicContext=await browser.newContext({serviceWorkers:'block',baseURL:'http://127.0.0.1:4173'});
  try {
    const publicPage=await publicContext.newPage();publicPage.setDefaultTimeout(15_000);await installMock(publicPage);
    await publicPage.goto('/');
    const publicLanding=publicPage.getByTestId('premier-company-landing');
    await expect(publicLanding.getByRole('heading',{level:1})).toContainText('Your business deserves');
    await page.goto('/#/login');
    await page.locator('#login-username').fill('landing-fixture');
    await page.locator('#login-pin').fill('1234');
    const signIn=page.locator('form').getByRole('button',{name:'Sign In',exact:true});
    await expect(signIn).toBeVisible();
    await signIn.click();
    await expect(page).toHaveURL(/#\/dashboard$/);
    await page.goto('/#/super-admin');
    await page.getByRole('button',{name:'Homepage content',exact:true}).click();
    const editor=page.getByTestId('company-landing-editor');
    await expect(editor.getByText('Published revision: 0')).toBeVisible();
    await editor.getByLabel('Headline line one').fill('Fresh fixture headline');
    await editor.getByLabel('Section').selectOption('gallery');
    const firstImage=editor.locator('input[type=file]').first();
    await firstImage.setInputFiles({name:'rejected.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg/>')});
    await expect(editor.getByRole('status')).toContainText('Unable to prepare image');
    // A generated PNG fixture is rasterized to bounded JPEG in the actual browser.
    const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=8;c.height=8;const x=c.getContext('2d')!;x.fillStyle='#346ab2';x.fillRect(0,0,8,8);return c.toDataURL('image/png').split(',')[1];});
    await firstImage.setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
    const previewImage=editor.locator('img').first();
    await expect(previewImage).toHaveAttribute('src',/^data:image\/jpeg;base64,/);
    await expect.poll(()=>previewImage.evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBe(640);
    const imageSrc=(await previewImage.getAttribute('src'))!;
    expect(imageSrc.length).toBeLessThanOrEqual(90000);
    await editor.getByRole('button',{name:'Preview draft',exact:true}).click();
    const preview=editor.getByTestId('landing-draft-preview');
    await expect(preview.getByRole('heading',{level:1})).toContainText('Fresh fixture headline');
    await expect(preview.getByTestId('landing-gallery').locator('img').first()).toHaveAttribute('src',imageSrc);
    await expect(preview).not.toContainText('Private fixture branch');
    await publicPage.reload();
    await expect(publicLanding.getByRole('heading',{level:1})).toContainText('Your business deserves');
    expect(writes).toHaveLength(0);
    await editor.getByRole('button',{name:'Publish changes',exact:true}).click();
    expect(writes).toHaveLength(0);
    await editor.getByRole('button',{name:'Confirm publish',exact:true}).click();
    await expect(editor.getByText('Published revision: 1')).toBeVisible();
    await expect(editor.getByRole('status')).toContainText('Content published');
    expect(writes).toEqual([{p_revision:0,p_content:{'en.hero.line1':'Fresh fixture headline','image.gallery.retail':imageSrc}}]);
    await expect(editor.getByRole('button',{name:'Publish changes',exact:true})).toBeDisabled();
    await publicPage.reload();
    await expect(publicLanding.getByRole('heading',{level:1})).toContainText('Fresh fixture headline');
    await expect(publicLanding.getByTestId('landing-gallery').locator('img').first()).toHaveAttribute('src',imageSrc);
    await expect(publicLanding).not.toContainText('Private fixture branch');
    await publicLanding.getByRole('button',{name:'التبديل إلى العربية'}).click();
    await expect(publicLanding.getByRole('heading',{level:1})).toContainText('أعمالك تستحق نظامًا');
  } finally { await publicContext.close().catch(()=>{/* preserve the original test failure if browser already closed */}); }
});
