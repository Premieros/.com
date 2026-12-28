import { expect, test } from '@playwright/test';

// Synthetic view-only branch; exercise actual routes, never write live data.
const project=process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const uid='00000000-0000-4000-8000-000000001041';
const branch='00000000-0000-4000-8000-000000001042';
const other='00000000-0000-4000-8000-000000001043';
const org='00000000-0000-4000-8000-000000001044';
const date='2026-12-28T08:00:00Z',email='catalog-warehouse-fixture@example.test';
for(const mode of [{lang:'ar',theme:'light',width:320,height:640},{lang:'en',theme:'light',width:390,height:844},{lang:'en',theme:'light',width:1024,height:768},{lang:'ar',theme:'dark',width:390,height:844}] as const){
  test(`mobile WebKit scroll layout: category and warehouse tools ${mode.lang} ${mode.theme} ${mode.width}`,async({page})=>{
    await page.setViewportSize({width:mode.width,height:mode.height});
    const long='Synthetic extended location description that remains readable without compressing table columns';
    const site={id:branch,name:'Authorized Branch A',name_en:'Authorized Branch A',organization_id:org,is_active:true,created_at:date};
    const warehouses=Array.from({length:4},(_,i)=>({id:`00000000-0000-4000-8000-00000000105${i}`,branch_id:branch,branch:site,name:`Warehouse ${i+1}`,address:i===0?long:`Address ${i+1}`,is_active:i!==3,created_at:date}));
    const categories=Array.from({length:4},(_,i)=>({id:`00000000-0000-4000-8000-00000000106${i}`,branch_id:branch,name:`Category ${i+1}`,name_en:`Category ${i+1}`,description:i===0?long:`Description ${i+1}`,created_at:date}));
    const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
    const exp=Math.floor(Date.now()/1000)+3600,enc=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
    const session={access_token:[enc({alg:'none',typ:'JWT'}),enc({...user,sub:uid,exp}),'synthetic-signature'].join('.'),refresh_token:'synthetic-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
    const reads:string[]=[],writes:string[]=[];
    await page.addInitScript(({lang,theme})=>{localStorage.setItem('pos_lang',lang);localStorage.setItem('pos_lang_preference_locked','1');localStorage.setItem('pos_theme',theme);localStorage.setItem('pos_theme_preference_locked','1');},{lang:mode.lang,theme:mode.theme});
    await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url()),method=route.request().method(),json=(v:unknown)=>route.fulfill({json:v});
      if(['127.0.0.1','localhost'].includes(u.hostname))return route.continue();
      if(u.origin!==project)return route.fulfill({status:200,contentType:route.request().resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
      if(u.pathname.endsWith('/token'))return json(session);
      if(u.pathname.endsWith('/auth/v1/user'))return json(user);
      if(u.pathname.endsWith('/get_login_email'))return json({success:true,email});
      if(u.pathname.endsWith('/record_login_success'))return json({success:true});
      if(u.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Catalog reviewer',role:'review_catalog',branch_id:branch,organization_id:org,is_active:true,created_at:date,username:'catalog-warehouse-fixture'}]);
      if(u.pathname.endsWith('/roles'))return json([{role:'review_catalog',name_ar:'عرض فقط',name_en:'View only',scope:'branch',branch_id:branch,is_active:true,permissions:['dashboard.view','categories.view','warehouses.view'],updated_at:date}]);
      if(u.pathname.endsWith('/branches'))return json([site,{...site,id:other,name:'Other Branch B'}]);
      if(u.pathname.endsWith('/warehouses')||u.pathname.endsWith('/categories')){
        if(method!=='GET'&&method!=='HEAD'){writes.push(method);return route.fulfill({status:403,json:{message:'No writes in fixture'}});}
        const scope=u.searchParams.get('branch_id')??'';reads.push(scope);
        if(scope!==`in.(${branch})`)return json([]);
        return route.fulfill({json:u.pathname.endsWith('/warehouses')?warehouses:categories,headers:{'content-range':'0-3/4'}});
      }
      if(u.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({business_type:'restaurant',business_profile:null});
      return json([]);
    });
    await page.goto('/#/login');await page.locator('#login-username').fill('catalog-warehouse-fixture');await page.locator('#login-pin').fill('1234');await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();await expect(page).toHaveURL(/#\/dashboard$/);
    await page.goto('/#/categories');const shell=page.getByTestId('app-shell');const cat=page.getByTestId('categories-page');await expect(cat).toBeVisible();
    await expect(shell).toHaveAttribute('data-premier-register-motion','true');await expect(shell).toHaveAttribute('data-premier-single-row-tools','true');
    const catTable=cat.getByTestId('data-table-scroll');await expect(catTable.locator('tbody tr')).toHaveCount(4);await expect(catTable.locator('tbody td').filter({hasText:long}).first()).toHaveText(long);await expect(cat.getByTestId('data-table-tools-row')).toHaveCSS('flex-wrap','nowrap');await expect(page.getByTestId('categories-add')).toHaveCount(0);
    const header=page.getByTestId('app-header');await expect(header).toHaveCSS('height','56px');const before=await header.boundingBox();
    await page.goto('/#/warehouses');const root=page.getByTestId('warehouses-page');await expect(root).toBeVisible();await expect(shell).toHaveAttribute('data-premier-register-motion','true');await expect(shell).toHaveAttribute('data-premier-single-row-tools','true');await expect(header).toHaveCSS('height','56px');const after=await header.boundingBox();expect(after?.width).toBe(before?.width);
    const row=page.getByTestId('page-top-controls');const tools=row.getByTestId('warehouses-register-tools');await expect(tools).toHaveCSS('flex-wrap','nowrap');await expect(row).toHaveCSS('flex-wrap','nowrap');const tab=tools.getByRole('tab');await expect(tab).toHaveCount(3);const search=tools.getByTestId('warehouses-search');await expect(search).toBeVisible();
    const list=tools.getByTitle(mode.lang==='ar'?'عرض الجدول':'Table view');await list.scrollIntoViewIfNeeded();await list.click();const table=root.getByTestId('data-table-scroll');await expect(table.locator('tbody tr')).toHaveCount(4);
    await expect(table.locator('tbody td').filter({hasText:long}).first()).toHaveText(long);
    await tab.nth(2).scrollIntoViewIfNeeded();await tab.nth(2).click();await expect(table.locator('tbody tr')).toHaveCount(1);await expect(table.locator('tbody tr')).toContainText('Warehouse 4');await tab.first().scrollIntoViewIfNeeded();await tab.first().click();await expect(table.locator('tbody tr')).toHaveCount(4);
    await search.scrollIntoViewIfNeeded();await search.fill('Warehouse 2');await expect(table.locator('tbody tr')).toHaveCount(1);await search.clear();await expect(table.locator('tbody tr')).toHaveCount(4);
    await expect(root.getByTestId('data-table-tools-row')).toHaveCSS('flex-wrap','nowrap');await expect(page.getByTestId('warehouses-add')).toHaveCount(0);await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    expect(reads.length).toBeGreaterThan(1);expect(reads.every(scope=>scope===`in.(${branch})`)).toBe(true);expect(writes).toEqual([]);
    const cards=tools.getByTitle(mode.lang==='ar'?'عرض البطاقات':'Cards view');await cards.scrollIntoViewIfNeeded();await cards.click();await expect(root.getByText('Warehouse 4',{exact:true})).toBeVisible();
  });
}
