import { expect, test } from '@playwright/test';

// Real app entry, isolated synthetic profile and rows. Proves frontend
// branch-scoped reads and view-only action visibility, not production RLS.
const project=process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const uid='00000000-0000-4000-8000-000000009941';
const branch='00000000-0000-4000-8000-000000009942';
const other='00000000-0000-4000-8000-000000009943';
const org='00000000-0000-4000-8000-000000009944';
const date='2026-01-01T00:00:00Z';
const email='catalog-readable-fixture@example.test';

for (const mode of [{lang:'ar',width:320,height:640},{lang:'en',width:390,height:844},{lang:'en',width:1024,height:768}] as const) {
  test(`mobile WebKit scroll layout: populated catalog view-only ${mode.lang} ${mode.width}`,async({page})=>{
    // Includes a deliberately held initial read and the existing full filter/view-switch workflow.
    test.setTimeout(60_000);
    await page.setViewportSize({width:mode.width,height:mode.height});
    const longName=mode.lang==='ar'?'اسم صنف تجريبي طويل جدًا يجب أن يظهر كاملاً في الجدول من غير قص':'A very long synthetic product name that must remain readable from start to end without cutting text';
    const products=Array.from({length:20},(_,i)=>({id:`00000000-0000-4000-8000-${String(9950+i).padStart(12,'0')}`,branch_id:branch,name:i===0?longName:`Synthetic product ${i+1}`,name_en:i===0?longName:`Synthetic product ${i+1}`,barcode:`554433221${i}`,sku:`SKU-${i}`,is_active:true,created_at:date,product_type:'ready',category_id:null,cost_price:10+i,sale_price:20+i,wholesale_price:15+i}));
    const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
    const exp=Math.floor(Date.now()/1000)+3600;
    const enc=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
    const session={access_token:[enc({alg:'none',typ:'JWT'}),enc({...user,sub:uid,exp}),'synthetic-signature'].join('.'),refresh_token:'synthetic-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
    const reads:string[]=[];const writes:string[]=[];
    let holdProducts=false;
    let releaseProducts!:()=>void;
    const pendingProducts=new Promise<void>(resolve=>{releaseProducts=resolve;});
    if(mode.width<640) await page.emulateMedia({reducedMotion:mode.width===320?'reduce':'no-preference'});
    await page.addInitScript(lang=>{localStorage.setItem('pos_lang',lang);localStorage.setItem('pos_lang_preference_locked','1');},mode.lang);
    await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url());const method=route.request().method();const json=(v:unknown)=>route.fulfill({json:v});
      if(['127.0.0.1','localhost'].includes(u.hostname))return route.continue();
      if(u.origin!==project)return route.fulfill({status:200,contentType:route.request().resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
      if(u.pathname.endsWith('/token'))return json(session);
      if(u.pathname.endsWith('/auth/v1/user'))return json(user);
      if(u.pathname.endsWith('/get_login_email'))return json({success:true,email});
      if(u.pathname.endsWith('/record_login_success'))return json({success:true});
      if(u.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Catalog reviewer',role:'review_fixture',branch_id:branch,organization_id:org,is_active:true,created_at:date,username:'catalog-readable-fixture'}]);
      if(u.pathname.endsWith('/roles'))return json([{role:'review_fixture',name_ar:'عرض فقط',name_en:'View only',scope:'branch',branch_id:branch,is_active:true,permissions:['dashboard.view','products.view'],updated_at:date}]);
      if(u.pathname.endsWith('/branches'))return json([{id:branch,name:'Authorized Branch A',name_en:'Authorized Branch A',organization_id:org,is_active:true,created_at:date},{id:other,name:'Other Branch B',name_en:'Other Branch B',organization_id:org,is_active:true,created_at:date}]);
      if(u.pathname.endsWith('/products')){
        if(method!=='GET'&&method!=='HEAD'){writes.push(method);return route.fulfill({status:403,json:{message:'No product writes in fixture'}});}
        const scope=u.searchParams.get('branch_id')??'';reads.push(scope);
        if(scope!==`eq.${branch}`)return json([]);
        if(holdProducts) await pendingProducts;
        return route.fulfill({json:products,headers:{'content-range':'0-19/20'}});
      }
      if(u.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({business_type:'restaurant',business_profile:null});
      return json([]);
    });
    await page.goto('/#/login');
    await page.locator('#login-username').fill('catalog-readable-fixture');
    await page.locator('#login-pin').fill('1234');
    await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
    await expect(page).toHaveURL(/#\/dashboard$/);
    holdProducts=mode.width<640;
    await page.goto('/#/products');
    const root=page.getByTestId('products-page');
    try {
      await expect(root).toBeVisible();
      if(holdProducts){
        const loading=root.getByTestId('table-loading');
        const tableSkeleton=loading.getByTestId('data-table-loading-skeleton');
        await expect(loading).toHaveAttribute('aria-busy','true');
        await expect(tableSkeleton).toBeVisible();
        await expect(loading.getByTestId('data-table-mobile-loading')).toBeHidden();
        await expect(tableSkeleton.locator('tbody tr')).toHaveCount(7);
        await expect(tableSkeleton.getByTestId('skeleton-placeholder').first()).toHaveCSS('animation-name',mode.width===320?'none':'pulse');
        await expect(root.getByText(longName,{exact:true})).toHaveCount(0);
        await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
      }
    } finally {
      holdProducts=false; releaseProducts();
    }
    const list=page.getByTitle(mode.lang==='ar'?'عرض الجدول':'List view');
    const grid=page.getByTitle(mode.lang==='ar'?'عرض الشبكة':'Grid view');
    await expect(list).toHaveAttribute('aria-pressed','true');
    const toolRow=page.getByTestId('page-top-controls');
    await expect(toolRow).toHaveCSS('flex-wrap','nowrap');
    const branchTrigger=toolRow.getByTestId('branch-scope-indicator');
    const filterTrigger=toolRow.getByTestId('workspace-filters').locator('summary');
    await expect(branchTrigger).toBeVisible();
    await expect(filterTrigger).toBeVisible();
    const centers=await Promise.all([branchTrigger,toolRow.getByTestId('products-search'),list,grid,filterTrigger].map(async el=>{const b=(await el.boundingBox())!;return b.y+b.height/2;}));
    expect(Math.max(...centers)-Math.min(...centers)).toBeLessThanOrEqual(3);
    if(mode.width<640)await expect.poll(()=>toolRow.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
    for(const [trigger,menu,control] of [
      [branchTrigger, toolRow.getByTestId('branch-scope-menu'), toolRow.getByTestId('all-branches-option')],
      [filterTrigger, toolRow.getByTestId('workspace-filters').locator(':scope > div'), toolRow.getByRole('combobox',{name:mode.lang==='ar'?'ترتيب المنتجات':'Sort products'})],
    ] as const){
      await trigger.scrollIntoViewIfNeeded(); await trigger.click();
      await expect(menu).toBeVisible();
      await control.scrollIntoViewIfNeeded();
      await expect.poll(()=>control.evaluate(el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));})).toBe(true);
      await control.focus(); await page.keyboard.press('Escape');
      await expect(menu).toBeHidden(); await expect(trigger).toBeFocused();
    }
    const metrics=root.locator('section.dashboard-fill-grid');
    const metricCards=metrics.locator(':scope > .premier-stat-card');
    await expect(metricCards).toHaveCount(4);
    await expect(metrics).toHaveCSS('display','flex');
    await expect(metrics).toHaveCSS('flex-wrap','nowrap');
    for(const metric of await metricCards.all()){
      await expect(metric).toHaveCSS('box-shadow','none');
      await expect(metric).toHaveCSS('animation-name','none');
      expect((await metric.boundingBox())!.height).toBeLessThan(70);
    }
    await expect.poll(async()=>{
      const bounds=await Promise.all((await metricCards.all()).map(metric=>metric.boundingBox()));
      if(bounds.some(b=>!b))return Infinity;
      return Math.max(...bounds.map(b=>Math.abs(b!.y-bounds[0]!.y)));
    }).toBeLessThanOrEqual(1);
    const table=root.getByTestId('data-table-scroll');
    await expect(table).toBeVisible();
    await expect(table.locator('tbody tr')).toHaveCount(20);
    const tableTools=root.getByTestId('data-table-tools-row');
    await expect(tableTools).toHaveCSS('flex-wrap','nowrap');
    const columns=tableTools.getByTestId('data-table-columns');
    const columnsButton=columns.locator('summary');
    await columnsButton.scrollIntoViewIfNeeded();await columnsButton.click();
    const chooser=columns.locator(':scope > div');await expect(chooser).toBeVisible();
    const category=chooser.getByRole('checkbox',{name:mode.lang==='ar'?'الفئة':'Category',exact:true});
    await category.scrollIntoViewIfNeeded();
    await expect.poll(()=>category.evaluate(el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));})).toBe(true);
    const beforeHeaders=await table.locator('thead th').count();
    await category.uncheck();await expect(table.locator('thead th')).toHaveCount(beforeHeaders-1);
    await category.check();await expect(table.locator('thead th')).toHaveCount(beforeHeaders);
    await category.focus();await page.keyboard.press('Escape');await expect(chooser).toBeHidden();await expect(columnsButton).toBeFocused();
    if(mode.width<640){
      const columnSelect=tableTools.getByTestId('data-table-mobile-filters').locator('select');
      const toggle=tableTools.getByTestId('data-table-view-toggle');
      const positions=await Promise.all([columnSelect,columnsButton,toggle].map(async el=>{const r=(await el.boundingBox())!;return r.y+r.height/2;}));
      expect(Math.max(...positions)-Math.min(...positions)).toBeLessThanOrEqual(3);
      await expect.poll(()=>tableTools.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
      await columnSelect.scrollIntoViewIfNeeded();await columnSelect.selectOption('name');
      const filter=root.getByTestId('data-table-filter-menu');
      await expect(filter).toBeVisible();const input=filter.getByRole('textbox',{name:mode.lang==='ar'?'بحث نصي داخل العمود':'Text filter in column'});
      await input.fill(longName);await expect(table.locator('tbody tr')).toHaveCount(1);
      await filter.getByRole('button',{name:mode.lang==='ar'?'مسح فلتر العمود':'Clear column filter',exact:true}).click();
      await expect(table.locator('tbody tr')).toHaveCount(20);
      await filter.getByRole('button',{name:mode.lang==='ar'?'إغلاق فلتر العمود':'Close column filter'}).click();
      await expect(filter).toHaveCount(0);
    }
    const firstProduct=table.locator('tbody tr').filter({hasText:longName});
    await expect(firstProduct.getByText('5544332210',{exact:true})).toBeVisible();
    await expect(firstProduct.getByText('SKU: SKU-0',{exact:true})).toBeVisible();
    const name=table.getByRole('link',{name:longName,exact:true});
    await expect(name).toHaveText(longName);
    await expect.poll(()=>name.evaluate(el=>{const cell=el.closest('td')!;return cell.scrollWidth<=cell.clientWidth+1;})).toBe(true);
    await expect.poll(()=>table.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
    await expect.poll(()=>table.evaluate((el,rtl)=>{el.scrollLeft=rtl?-el.scrollWidth:el.scrollWidth;return Math.abs(el.scrollLeft)>0;},mode.lang==='ar')).toBe(true);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await expect(page.getByTestId('products-add')).toHaveCount(0);
    await expect(table.getByRole('button',{name:/^Edit$|^تعديل$|^Delete$|^حذف$/})).toHaveCount(0);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every(scope=>scope===`eq.${branch}`)).toBe(true);
    if(mode.width<640){
      const toggle=root.getByTestId('data-table-view-toggle');
      await expect(toggle).toBeVisible();
      await toggle.getByRole('button').nth(1).click();
      await expect(table).toBeHidden();
      await expect(root.getByTestId('data-table-mobile-rows')).toBeVisible();
      await toggle.getByRole('button').first().click();
      await expect(table).toBeVisible();
      await expect(root.getByTestId('data-table-mobile-rows')).toBeHidden();
    }
    await grid.click();
    await expect(grid).toHaveAttribute('aria-pressed','true');
    await expect(root.getByRole('heading',{name:longName,exact:true})).toBeVisible();
    await expect(table).toHaveCount(0);
    await list.click();
    await expect(table.locator('tbody tr')).toHaveCount(20);
    expect(writes).toEqual([]);
  });
}
