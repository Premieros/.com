import { expect, test } from '@playwright/test';

// Isolated, synthetic read-only branch fixture. Real page controls and lists;
// never connect to a live project or change customer/supplier accounting.
const project=process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const uid='00000000-0000-4000-8000-000000001151',branch='00000000-0000-4000-8000-000000001152',other='00000000-0000-4000-8000-000000001153',org='00000000-0000-4000-8000-000000001154';
const email='party-register-fixture@example.test',date='2026-12-28T08:00:00Z';
for(const mode of [{lang:'ar',theme:'light',width:320,height:640},{lang:'en',theme:'light',width:390,height:844},{lang:'en',theme:'light',width:1024,height:768},{lang:'ar',theme:'dark',width:390,height:844}] as const){
  test(`mobile WebKit scroll layout: party register tools ${mode.lang} ${mode.theme} ${mode.width}`,async({page},info)=>{
    await page.setViewportSize({width:mode.width,height:mode.height});
    await page.emulateMedia({reducedMotion:mode.theme==='dark'?'reduce':'no-preference'});
    const long='Synthetic extended party address with every word visible without truncating the register';
    const site={id:branch,name:'Authorized Branch A',name_en:'Authorized Branch A',organization_id:org,is_active:true,created_at:date};
    const rows=(party:string,offset:number)=>['Zeta','Alpha','Beta'].map((name,i)=>({id:`00000000-0000-4000-8000-${String(offset+i).padStart(12,'0')}`,branch_id:branch,name:`${name} ${party}`,name_en:null,phone:`0100000115${i}`,email:null,address:i===0?long:`Address ${i}`,tax_number:null,notes:null,balance:0,customer_type:'customer',created_at:date}));
    const customers=rows('Customer',1160),suppliers=rows('Supplier',1170),guest={id:'qr-guest',branch_id:branch,name:'Guest QR',phone:'01000001999',total_spent:10,purchase_count:1,rating_count:0,average_rating:null,orders:[],purchases:[],ratings:[],service_history:[]};
    const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
    const exp=Math.floor(Date.now()/1000)+3600,enc=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
    const session={access_token:[enc({alg:'none',typ:'JWT'}),enc({...user,sub:uid,exp}),'synthetic-signature'].join('.'),refresh_token:'synthetic-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
    const reads:string[]=[],aging:string[]=[],writes:string[]=[];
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
      if(u.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Party reviewer',role:'review_party',branch_id:branch,organization_id:org,is_active:true,created_at:date,username:'party-register-fixture'}]);
      if(u.pathname.endsWith('/roles'))return json([{role:'review_party',name_ar:'عرض فقط',name_en:'View only',scope:'branch',branch_id:branch,is_active:true,permissions:['dashboard.view','customers.view','suppliers.view'],updated_at:date}]);
      if(u.pathname.endsWith('/branches'))return json([site,{...site,id:other,name:'Other Branch B'}]);
      if(u.pathname.endsWith('/customers')||u.pathname.endsWith('/suppliers')){
        if(method!=='GET'&&method!=='HEAD'){writes.push(method);return route.fulfill({status:403,json:{message:'No party writes in fixture'}});}
        const scope=u.searchParams.get('branch_id')??'';reads.push(scope);
        if(scope!==`in.(${branch})`)return json([]);
        // Existing local filter is exercised while the backend returns the fixture dataset.
        return route.fulfill({json:u.pathname.endsWith('/customers')?customers:suppliers,headers:{'content-range':'0-2/3'}});
      }
      if(u.pathname.endsWith('/get_ar_aging')||u.pathname.endsWith('/get_ap_aging')||u.pathname.endsWith('/qr_customer_history')){
        const body=route.request().postDataJSON() as Record<string,string>;
        const requested=body.p_branch_id??body.p_branch;aging.push(requested);
        if(requested!==branch)return json([]);
        if(u.pathname.endsWith('/qr_customer_history'))return json([guest]);
        return json(u.pathname.endsWith('/get_ar_aging')?[{customer_id:customers[0].id,open_amount:25},{customer_id:customers[2].id,open_amount:75}]:[{supplier_id:suppliers[0].id,open_amount:40},{supplier_id:suppliers[2].id,open_amount:160}]);
      }
      if(u.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({business_type:'restaurant',business_profile:null});
      if(u.pathname.includes('/rpc/')&&/\b(create|post|reverse|delete|update|edit|approve|void|receive|pay)_/.test(u.pathname)){writes.push(u.pathname);return route.fulfill({status:403,json:{message:'No mutation in fixture'}});}
      return json([]);
    });
    await page.goto('/#/login');await page.locator('#login-username').fill('party-register-fixture');await page.locator('#login-pin').fill('1234');await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();await expect(page).toHaveURL(/#\/dashboard$/);
    const shell=page.getByTestId('app-shell'),top=page.getByTestId('page-top-controls'),header=page.getByTestId('app-header');
    const cardsTitle=mode.lang==='ar'?'عرض البطاقات':'Cards view',tableTitle=mode.lang==='ar'?'عرض الجدول':'Table view';
    let headerWidth:number|undefined;
    for(const kind of ['customers','suppliers'] as const){
      const customer=kind==='customers',party=customer?'Customer':'Supplier',count=customer?4:3;
      await page.goto(`/#/${kind}`);const root=page.getByTestId(`${kind}-page`);await expect(root).toBeVisible();
      await expect(shell).toHaveAttribute('data-premier-register-motion','true');await expect(shell).toHaveAttribute('data-premier-single-row-tools','true');
      await expect(root).toHaveCSS('animation-name',mode.theme==='dark'?'none':'premier-register-reveal');
      await expect(root).toHaveCSS('transform','none');await expect(header).toHaveCSS('animation-name','none');
      await expect(header).toHaveCSS('height','56px');const width=(await header.boundingBox())?.width;if(headerWidth!==undefined)expect(width).toBe(headerWidth);headerWidth=width;
      const tools=top.getByTestId(`${kind}-register-tools`),tabs=tools.getByRole('tab'),search=tools.getByTestId(`${kind}-search`),sort=tools.locator('select');
      await expect(top).toHaveCSS('flex-wrap','nowrap');await expect(tools).toHaveCSS('flex-wrap','nowrap');
      await expect(tools.locator('[role="tablist"]')).toHaveCSS('flex-wrap','nowrap');await expect(tabs).toHaveCount(customer?4:2);await expect(tabs.first()).toContainText(String(count));await expect(tabs.last()).toContainText('2');await expect(tools.getByTitle(cardsTitle)).toHaveAttribute('aria-pressed','true');
      await expect(root.getByText(`Zeta ${party}`,{exact:true}).first()).toBeVisible();
      await expect(top.getByTestId(`${kind}-add`)).toHaveCount(0);await expect(top.getByTestId('suppliers-evaluation')).toHaveCount(0);
      const tableButton=tools.getByTitle(tableTitle);await tableButton.scrollIntoViewIfNeeded();await tableButton.click();const table=root.getByTestId('data-table-scroll');await expect(table.locator('tbody tr')).toHaveCount(count);
      await expect(table.locator('tbody td').filter({hasText:long}).first()).toHaveText(long);
      await expect(table.locator('tbody tr').filter({hasText:`Zeta ${party}`})).toContainText(customer?'25':'40');await expect(table.locator('tbody tr').filter({hasText:`Beta ${party}`})).toContainText(customer?'75':'160');
      await tabs.last().scrollIntoViewIfNeeded();await tabs.last().click();await expect(table.locator('tbody tr')).toHaveCount(2);
      await sort.scrollIntoViewIfNeeded();await sort.selectOption('balance');await expect(table.locator('tbody tr').first()).toContainText(`Beta ${party}`);await sort.selectOption('name');await expect(table.locator('tbody tr').first()).toContainText(`Beta ${party}`);
      if(customer){await tabs.nth(2).scrollIntoViewIfNeeded();await tabs.nth(2).click();await expect(table.locator('tbody tr')).toHaveCount(1);await expect(table.locator('tbody tr')).toContainText('Guest QR');await tabs.nth(1).scrollIntoViewIfNeeded();await tabs.nth(1).click();await expect(table.locator('tbody tr')).toHaveCount(3);}
      await tabs.first().scrollIntoViewIfNeeded();await tabs.first().click();await expect(table.locator('tbody tr')).toHaveCount(count);await expect(table.locator('tbody tr').first()).toContainText(`Alpha ${party}`);
      await search.scrollIntoViewIfNeeded();await search.fill(`Alpha ${party}`);await expect(table.locator('tbody tr')).toHaveCount(1);await expect(table.locator('tbody tr')).toContainText(`Alpha ${party}`);await search.clear();await expect(table.locator('tbody tr')).toHaveCount(count);
      const tableTools=root.getByTestId('data-table-tools-row');await expect(tableTools).toHaveCSS('flex-wrap','nowrap');
      const columns=tableTools.getByTestId('data-table-columns'),summary=columns.locator('summary');await summary.scrollIntoViewIfNeeded();await summary.click();const chooser=columns.locator(':scope > div');await expect(chooser).toBeVisible();const address=chooser.getByRole('checkbox',{name:mode.lang==='ar'?'العنوان':'Address',exact:true});await address.scrollIntoViewIfNeeded();
      const before=await table.locator('thead th').count();await address.uncheck();await expect(table.locator('thead th')).toHaveCount(before-1);await address.check();await expect(table.locator('thead th')).toHaveCount(before);await address.focus();await page.keyboard.press('Escape');await expect(chooser).toBeHidden();await expect(summary).toBeFocused();
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
      if(mode.width<500)await expect.poll(()=>top.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
      await info.attach(`${kind}-${mode.lang}-${mode.width}`,{body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
      if(customer){const compact=tools.getByTitle(mode.lang==='ar'?'قائمة مضغوطة':'Compact list');await compact.scrollIntoViewIfNeeded();await compact.click();await expect(root.getByText('Guest QR',{exact:true}).first()).toBeVisible();}
      const cards=tools.getByTitle(cardsTitle);await cards.scrollIntoViewIfNeeded();await cards.click();await expect(root.getByText(`Zeta ${party}`,{exact:true}).first()).toBeVisible();
    }
    expect(reads.length).toBeGreaterThan(1);expect(reads.every(scope=>scope===`in.(${branch})`)).toBe(true);expect(aging.length).toBeGreaterThanOrEqual(3);expect(aging.every(scope=>scope===branch)).toBe(true);expect(writes).toEqual([]);
  });
}
