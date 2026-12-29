import { expect, test } from '@playwright/test';

// Verify the visible local clock in both browser engines without relying on host timezone.
test.use({timezoneId:'Africa/Cairo'});

const project=process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const uid='00000000-0000-4000-8000-000000001251',branch='00000000-0000-4000-8000-000000001252',other='00000000-0000-4000-8000-000000001253',org='00000000-0000-4000-8000-000000001254';
const warehouse='00000000-0000-4000-8000-000000001255',warehouse2='00000000-0000-4000-8000-000000001256',date='2026-12-28T08:00:00Z',email='inventory-register-fixture@example.test';
for(const mode of [{lang:'ar',theme:'light',width:320,height:640},{lang:'en',theme:'light',width:390,height:844},{lang:'en',theme:'light',width:1024,height:768},{lang:'ar',theme:'dark',width:390,height:844}] as const){
  test(`mobile WebKit scroll layout: inventory register tools ${mode.lang} ${mode.theme} ${mode.width}`,async({page},info)=>{
    test.setTimeout(60_000);
    await page.setViewportSize({width:mode.width,height:mode.height});await page.emulateMedia({reducedMotion:mode.theme==='dark'?'reduce':'no-preference'});
    const site={id:branch,name:'Authorized Branch A',name_en:'Authorized Branch A',is_active:true,organization_id:org,created_at:date};
    const locations=[{id:warehouse,name:'Warehouse A',branch_id:branch,is_active:true},{id:warehouse2,name:'Warehouse B',branch_id:branch,is_active:true}];
    const long='Synthetic inventory raw material with a long full name that remains readable in the register';
    const material=[{id:'00000000-0000-4000-8000-000000001257',name:long,code:'RM-1257'},{id:'00000000-0000-4000-8000-000000001258',name:'Second material',code:'RM-1258'}];
    const batches=[{id:'00000000-0000-4000-8000-000000001260',batch_number:'BATCH-ONE',raw_material:material[0],warehouse:locations[0],warehouse_id:warehouse,branch_id:branch,branch:site,quantity:12,unit_cost:3,expiry_date:'2020-01-01',source_type:'purchase',created_at:date},{id:'00000000-0000-4000-8000-000000001261',batch_number:'BATCH-TWO',raw_material:material[1],warehouse:locations[1],warehouse_id:warehouse2,branch_id:branch,branch:site,quantity:0,unit_cost:5,expiry_date:null,source_type:'opening',created_at:date},{id:'00000000-0000-4000-8000-000000001262',batch_number:'BATCH-THREE',raw_material:material[1],warehouse:locations[0],warehouse_id:warehouse,branch_id:branch,branch:site,quantity:8,unit_cost:5,expiry_date:null,source_type:'purchase',created_at:date}];
    const movements=[{id:1251,branch_id:branch,warehouse_id:warehouse,warehouse_name:'Warehouse A',product_id:null,raw_material_id:material[0].id,raw_material_name:long,batch_number:'BATCH-ONE',quantity:12,unit_cost:3,total_cost:36,before_qty:0,after_qty:12,entry_type:'purchase',reference_number:'MOVE-ONE',created_at:date},{id:1252,branch_id:branch,warehouse_id:warehouse2,warehouse_name:'Warehouse B',product_id:null,raw_material_id:material[1].id,raw_material_name:'Second material',batch_number:'BATCH-TWO',quantity:-4,unit_cost:5,total_cost:-20,before_qty:5,after_qty:1,entry_type:'adjustment',reference_number:'MOVE-TWO',created_at:date},{id:1253,branch_id:branch,warehouse_id:warehouse,warehouse_name:'Warehouse A',product_id:null,raw_material_id:material[1].id,raw_material_name:'Second material',batch_number:'BATCH-THREE',quantity:8,unit_cost:5,total_cost:40,before_qty:1,after_qty:9,entry_type:'purchase',reference_number:'MOVE-THREE',created_at:date}];
    const counts=['draft','submitted','applied'].map((status,i)=>({id:`00000000-0000-4000-8000-00000000127${i}`,count_number:`COUNT-${i+1}`,branch_id:branch,branch:site,warehouse_id:warehouse,warehouse:locations[0],count_type:'cycle',status,items:[],created_at:date}));
    const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
    const exp=Math.floor(Date.now()/1000)+3600,enc=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
    const session={access_token:[enc({alg:'none',typ:'JWT'}),enc({...user,sub:uid,exp}),'synthetic-signature'].join('.'),refresh_token:'synthetic-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
    const scopeReads:{table:string;scope:string}[]=[],ledgerRequests:Record<string,unknown>[]=[],writes:string[]=[];
    await page.addInitScript(({lang,theme,branch})=>{localStorage.setItem('pos_lang',lang);localStorage.setItem('pos_lang_preference_locked','1');localStorage.setItem('pos_theme',theme);localStorage.setItem('pos_theme_preference_locked','1');localStorage.setItem('premier_active_branch',branch);},{lang:mode.lang,theme:mode.theme,branch});
    await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
    await page.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url()),method=req.method(),json=(v:unknown)=>route.fulfill({json:v});
      if(['127.0.0.1','localhost'].includes(u.hostname))return route.continue();
      if(u.origin!==project)return route.fulfill({status:200,contentType:req.resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
      if(u.pathname.endsWith('/token'))return json(session);
      if(u.pathname.endsWith('/auth/v1/user'))return json(user);
      if(u.pathname.endsWith('/get_login_email'))return json({success:true,email});
      if(u.pathname.endsWith('/record_login_success'))return json({success:true});
      if(u.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Inventory reviewer',role:'review_inventory',branch_id:branch,organization_id:org,is_active:true,created_at:date,username:'inventory-register-fixture'}]);
      if(u.pathname.endsWith('/roles'))return json([{role:'review_inventory',name_ar:'عرض فقط',name_en:'View only',scope:'branch',branch_id:branch,is_active:true,permissions:['dashboard.view','inventory.view','inventory.ledger.view'],updated_at:date}]);
      if(u.pathname.endsWith('/branches'))return json([site,{...site,id:other,name:'Other Branch B'}]);
      if(u.pathname.endsWith('/warehouses'))return json(locations);
      if(u.pathname.endsWith('/raw_materials'))return json(material.map(m=>({...m,branch_id:branch,is_active:true})));
      if(u.pathname.endsWith('/raw_material_batches')||u.pathname.endsWith('/stock_counts')){
        const batch=u.pathname.endsWith('/raw_material_batches'),scope=u.searchParams.get('branch_id')??'';scopeReads.push({table:batch?'batches':'counts',scope});
        if(method!=='GET'&&method!=='HEAD'){writes.push(u.pathname);return route.fulfill({status:403,json:{message:'No mutation in fixture'}});}
        if(scope!==(batch?`eq.${branch}`:`in.(${branch})`))return json([]);
        return route.fulfill({json:batch?batches:counts,headers:{'content-range':'0-2/3'}});
      }
      if(u.pathname.endsWith('/search_inventory_ledger')){
        const body=req.postDataJSON() as Record<string,unknown>;ledgerRequests.push(body);
        if(body.p_branch_id!==branch)return json([]);
        return json(movements.filter(m=>(!body.p_entry_type||m.entry_type===body.p_entry_type)&&(!body.p_search||m.reference_number.includes(String(body.p_search)))));
      }
      if(u.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({business_type:'restaurant',business_profile:null});
      if(u.pathname.includes('/rpc/')&&/\b(create|post|reverse|delete|update|edit|approve|void|apply|submit|reject|save)_/.test(u.pathname)){writes.push(u.pathname);return route.fulfill({status:403,json:{message:'No mutation in fixture'}});}
      return json([]);
    });
    await page.goto('/#/login');await page.locator('#login-username').fill('inventory-register-fixture');await page.locator('#login-pin').fill('1234');await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();await expect(page).toHaveURL(/#\/dashboard$/);
    const shell=page.getByTestId('app-shell'),top=page.getByTestId('page-top-controls'),header=page.getByTestId('app-header');let headerWidth:number|undefined;
    // The expected display uses the fixture dates, explicitly Gregorian and Latin,
    // independently of the application formatter. Cairo local clock is 10:00.
    const expectedDates=await page.evaluate(({lang,date})=>{
      const locale=lang==='ar'?'ar-EG':'en-US';
      const opts={calendar:'gregory',numberingSystem:'latn',year:'numeric',month:'short',day:'numeric'} as const;
      return {
        expiry:new Intl.DateTimeFormat(locale,opts).format(new Date('2020-01-01')),
        stamp:new Intl.DateTimeFormat(locale,{...opts,hour:'2-digit',minute:'2-digit'}).format(new Date(date)),
      };
    },{lang:mode.lang,date});
    expect(expectedDates.expiry).toContain('2020');expect(expectedDates.stamp).toContain('2026');expect(expectedDates.stamp).toContain('10:00');
    expect(expectedDates.expiry+expectedDates.stamp).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9]/);

    for(const route of [{path:'/inventory-batches',root:'inventory-batches-page',prefix:'batches',query:'BATCH-TWO',filter:'expired',row:'BATCH-ONE',column:'warehouse'},{path:'/inventory-ledger',root:'inventory-ledger-page',prefix:'inventory-ledger',query:'MOVE-TWO',filter:'adjustment',row:'MOVE-TWO',column:'warehouse'},{path:'/stock-counts',root:'stock-counts-page',prefix:'stock-counts',query:'COUNT-2',filter:'submitted',row:'COUNT-2',column:'warehouse'}]){
      await page.goto('/#'+route.path);const root=page.getByTestId(route.root);await expect(root).toBeVisible();
      await expect(shell).toHaveAttribute('data-premier-register-motion','true');await expect(shell).toHaveAttribute('data-premier-single-row-tools','true');
      await expect(root).toHaveCSS('animation-name',mode.theme==='dark'?'none':'premier-register-reveal');await expect(root).toHaveCSS('transform','none');await expect(header).toHaveCSS('animation-name','none');
      await expect(header).toHaveCSS('height','56px');const width=(await header.boundingBox())?.width;if(headerWidth!==undefined)expect(width).toBe(headerWidth);headerWidth=width;
      await expect(top).toHaveCSS('flex-wrap','nowrap');const search=top.getByTestId(route.prefix+'-search');await expect(search).toBeVisible();await expect(page.getByTestId(route.prefix+'-search')).toHaveCount(1);
      const table=root.getByTestId('data-table-scroll');await expect(table.locator('tbody tr')).toHaveCount(3);
      const actualDate=table.locator('tbody tr').filter({hasText:route.row}).getByText(route.prefix==='batches'?expectedDates.expiry:expectedDates.stamp,{exact:true});
      await expect(actualDate).toBeVisible();
      expect(await actualDate.innerText()).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9]/);

      if(route.prefix!=='stock-counts')await expect(table.locator('tbody td').filter({hasText:long}).first()).toHaveText(new RegExp(long));
      await search.scrollIntoViewIfNeeded();await search.fill(route.query);if(route.prefix==='stock-counts')await search.press('Enter');await expect(table.locator('tbody tr')).toHaveCount(1);await expect(table.locator('tbody tr')).toContainText(route.query);await search.clear();await expect(table.locator('tbody tr')).toHaveCount(3);
      const filters=top.getByTestId('workspace-filters'),trigger=filters.locator('summary');await trigger.scrollIntoViewIfNeeded();await trigger.click();const panel=filters.getByTestId(route.prefix+'-search-panel');await expect(panel).toBeVisible();await expect(panel.getByTestId(route.prefix+'-search')).toHaveCount(0);
      const status=panel.locator('select').first();await status.selectOption(route.filter);await expect(table.locator('tbody tr')).toHaveCount(1);await expect(table.locator('tbody tr')).toContainText(route.row);await status.selectOption('all');await expect(table.locator('tbody tr')).toHaveCount(3);
      await page.keyboard.press('Escape');await expect(panel).toBeHidden();await expect(trigger).toBeFocused();
      if(route.prefix==='batches')await expect(table.locator('tbody tr').filter({hasText:'BATCH-ONE'})).toContainText('12');
      if(route.prefix==='inventory-ledger')await expect(table.locator('tbody tr').filter({hasText:'MOVE-TWO'})).toContainText('-4');
      if(route.prefix==='stock-counts'){
        await expect(top.getByRole('button',{name:mode.lang==='ar'?'جرد جديد':'New Count',exact:true})).toHaveCount(0);
        await expect(table.locator('tbody button')).toHaveCount(3);
      }
      const tools=root.getByTestId('data-table-tools-row');await expect(tools).toHaveCSS('flex-wrap','nowrap');
      const cols=tools.getByTestId('data-table-columns'),summary=cols.locator('summary');await summary.scrollIntoViewIfNeeded();await summary.click();const chooser=cols.locator(':scope > div');await expect(chooser).toBeVisible();const warehouseColumn=chooser.getByRole('checkbox',{name:mode.lang==='ar'?'المستودع':'Warehouse',exact:true});await warehouseColumn.scrollIntoViewIfNeeded();
      const before=await table.locator('thead th').count();await warehouseColumn.uncheck();await expect(table.locator('thead th')).toHaveCount(before-1);await warehouseColumn.check();await expect(table.locator('thead th')).toHaveCount(before);await warehouseColumn.focus();await page.keyboard.press('Escape');await expect(chooser).toBeHidden();await expect(summary).toBeFocused();
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
      await info.attach(`${route.prefix}-${mode.lang}-${mode.width}`,{body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
    }
    expect(scopeReads.some(r=>r.table==='counts')).toBe(true);expect(scopeReads.some(r=>r.table==='batches')).toBe(true);expect(scopeReads.every(r=>r.scope===(r.table==='batches'?`eq.${branch}`:`in.(${branch})`))).toBe(true);
    expect(ledgerRequests.every(r=>r.p_branch_id===branch)).toBe(true);expect(ledgerRequests.some(r=>r.p_search==='MOVE-TWO')).toBe(true);expect(ledgerRequests.some(r=>r.p_entry_type==='adjustment')).toBe(true);expect(writes).toEqual([]);
  });
}
