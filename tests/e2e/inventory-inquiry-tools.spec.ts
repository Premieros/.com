import { expect, test, type Locator } from '@playwright/test';

const project = process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const uid = '00000000-0000-4000-8000-000000001351';
const branch = '00000000-0000-4000-8000-000000001352';
const warehouse = '00000000-0000-4000-8000-000000001353';
const warehouse2 = '00000000-0000-4000-8000-000000001354';
const product = '00000000-0000-4000-8000-000000001355';
const raw = '00000000-0000-4000-8000-000000001356';
const batch = '00000000-0000-4000-8000-000000001357';
const org = '00000000-0000-4000-8000-000000001358';
const email = 'inventory-inquiry@example.test';

async function reachable(control: Locator) {
  await control.scrollIntoViewIfNeeded();
  await expect(control).toBeVisible();
  await expect.poll(() => control.evaluate(el => {
    const r = el.getBoundingClientRect();
    const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!target && (el === target || el.contains(target));
  })).toBe(true);
}

for (const mode of [
  {lang:'ar', theme:'light', width:320, height:640, history:true},
  {lang:'en', theme:'light', width:390, height:844, history:true},
  {lang:'en', theme:'light', width:1280, height:900, history:true},
  {lang:'ar', theme:'dark', width:390, height:844, history:false},
] as const) {
  test(`mobile WebKit scroll layout: inventory inquiry ${mode.lang} ${mode.theme} ${mode.width}`, async ({page}) => {
    test.setTimeout(90_000);
    const ar = mode.lang === 'ar';
    await page.setViewportSize({width:mode.width,height:mode.height});
    await page.emulateMedia({reducedMotion:mode.theme === 'dark' ? 'reduce' : 'no-preference'});
    const site = {id:branch,name:'Authorized branch',organization_id:org,is_active:true};
    const locations = [{id:warehouse,branch_id:branch,name:'Warehouse A',is_active:true},{id:warehouse2,branch_id:branch,name:'Warehouse B',is_active:true}];
    const valuation = [
      {product_id:product,product_name:'Fixture balance A',barcode:'12345',sku:'STOCK-A',warehouse_id:warehouse,warehouse_name:'Warehouse A',branch_id:branch,quantity:7,unit_cost:5,total_value:35},
      {product_id:raw,product_name:'Fixture balance B',barcode:'12346',sku:'STOCK-B',warehouse_id:warehouse2,warehouse_name:'Warehouse B',branch_id:branch,quantity:2,unit_cost:10,total_value:20},
    ];
    const balances = [
      {item_type:'product',item_id:product,item_name:'Fixture balance A',branch_id:branch,warehouse_id:warehouse,quantity:7,unit_cost:5,sale_price:12,cost_source:'recorded'},
      {item_type:'raw',item_id:raw,item_name:'Fixture balance B',branch_id:branch,warehouse_id:warehouse2,quantity:-2,unit_cost:0,sale_price:0,cost_source:'unknown'},
    ];
    const healthRows = {
      cover:[{item_type:'product',item_id:product,item_name:'Fixture balance A',quantity:7,usage_quantity:3,cover_days:70,batch_id:null,batch_number:null,expiry_date:null}],
      idle:[{item_type:'raw',item_id:raw,item_name:'Fixture balance B',quantity:3,usage_quantity:0,cover_days:null,batch_id:null,batch_number:null,expiry_date:null}],
      expiry:[{item_type:'raw',item_id:raw,item_name:'Fixture balance B',quantity:3,usage_quantity:null,cover_days:null,batch_id:batch,batch_number:'LOT-TEST-1',expiry_date:'2020-01-01'}],
    };
    const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
    const exp=Math.floor(Date.now()/1000)+3600, enc=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
    const session={access_token:[enc({alg:'none',typ:'JWT'}),enc({...user,sub:uid,exp}),'synthetic-signature'].join('.'),refresh_token:'synthetic-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
    const valuationReads:Record<string,unknown>[]=[], healthReads:Record<string,unknown>[]=[], balanceScopes:string[]=[], writes:string[]=[];
    await page.addInitScript(({lang,theme,branch})=>{
      localStorage.setItem('pos_lang',lang);localStorage.setItem('pos_lang_preference_locked','1');
      localStorage.setItem('pos_theme',theme);localStorage.setItem('pos_theme_preference_locked','1');
      localStorage.setItem('premier_active_branch',branch);
      localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[branch]}));
    },{lang:mode.lang,theme:mode.theme,branch});
    await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
    await page.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url()),method=req.method(),json=(data:unknown)=>route.fulfill({json:data});
      if(['127.0.0.1','localhost'].includes(u.hostname))return route.continue();
      if(u.origin!==project)return route.fulfill({status:200,contentType:req.resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
      if(u.pathname.endsWith('/token'))return json(session);
      if(u.pathname.endsWith('/auth/v1/user'))return json(user);
      if(u.pathname.endsWith('/get_login_email'))return json({success:true,email});
      if(u.pathname.endsWith('/record_login_success'))return json({success:true});
      if(u.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Inquiry reviewer',role:'review_inventory',branch_id:branch,organization_id:org,is_active:true,username:'inventory-inquiry-fixture'}]);
      if(u.pathname.endsWith('/roles'))return json([{role:'review_inventory',name_ar:'عرض فقط',name_en:'View only',scope:'branch',branch_id:branch,is_active:true,permissions:['dashboard.view','inventory.view','inventory.ledger.view',...(mode.history?['history.unlimited']:[])]}]);
      if(u.pathname.endsWith('/branches'))return json([site]);
      if(u.pathname.endsWith('/warehouses'))return json(locations);
      if(u.pathname.endsWith('/get_branch_business_runtime'))return json({business_type:'restaurant',business_profile:null});
      if(u.pathname.endsWith('/get_stock_valuation')){
        const body=req.postDataJSON();valuationReads.push(body);
        if(body.p_branch_id!==branch || (body.p_warehouse_id&&!locations.some(w=>w.id===body.p_warehouse_id)))return json([]);
        return json(valuation.filter(r=>!body.p_warehouse_id||r.warehouse_id===body.p_warehouse_id));
      }
      if(u.pathname.endsWith('/v_current_stock_position')){
        if(method!=='GET'&&method!=='HEAD'){writes.push(u.pathname);return route.fulfill({status:403,json:{message:'No mutation in fixture'}});}
        const select=u.searchParams.get('select')||'';
        if(select.includes('cost_source') && select.includes('sale_price')){
          const scope=u.searchParams.get('branch_id')||'';balanceScopes.push(scope);
          if(scope!==`in.(${branch})`)return json([]);
          return json(balances.filter(r=>!u.searchParams.has('item_id')||u.searchParams.get('item_id')===`eq.${r.item_id}`));
        }
        return json([]);
      }
      if(u.pathname.endsWith('/get_workspace_stock_health')){
        const body=req.postDataJSON();healthReads.push(body);
        if(body.p_branch!==branch)return json([]);
        return json(healthRows[body.p_view as keyof typeof healthRows]||[]);
      }
      if((u.pathname.includes('/rest/v1/') && !u.pathname.includes('/rpc/') && !['GET','HEAD'].includes(method))
        || (u.pathname.includes('/rpc/')&&/\b(create|post|reverse|delete|update|edit|approve|void|apply|submit|reject|save)_/.test(u.pathname))){
        writes.push(u.pathname);return route.fulfill({status:403,json:{message:'No mutation in fixture'}});
      }
      return json([]);
    });
    await page.goto('/#/login');
    await page.locator('#login-username').fill('inventory-inquiry-fixture');
    await page.locator('#login-pin').fill('1234');
    await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
    await expect(page).toHaveURL(/#\/dashboard$/);
    const top=page.getByTestId('page-top-controls'),shell=page.getByTestId('app-shell'),header=page.getByTestId('app-header');
    let headerWidth:number|undefined;
    async function layout(root:Locator, requiresMobileOverflow=true){
      await expect(root).toBeVisible();
      await expect(shell).toHaveAttribute('data-premier-single-row-tools','true');
      await expect(top).toHaveCSS('flex-wrap','nowrap');
      await expect(header).toHaveCSS('height','56px');
      const width=(await header.boundingBox())?.width;
      if(headerWidth!==undefined)expect(width).toBe(headerWidth);
      headerWidth=width;
      await expect(root).toHaveCSS('animation-name',mode.theme==='dark'?'none':'premier-register-reveal');
      await expect(root).toHaveCSS('transform','none');
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
      if(mode.width<400){
        const overflow=()=>top.evaluate(el=>el.scrollWidth-el.clientWidth);
        if(requiresMobileOverflow)await expect.poll(overflow).toBeGreaterThan(0);
        else await expect.poll(overflow).toBeLessThanOrEqual(1);
      }
    }
    await page.goto('/#/stock-valuation');
    const valuationRoot=page.getByTestId('stock-valuation-page'),valuationTable=valuationRoot.getByTestId('data-table-scroll');
    await layout(valuationRoot);
    await expect(valuationTable.locator('tbody tr')).toHaveCount(2);
    const summary=valuationRoot.getByTestId('valuation-summary-panel');
    await expect(summary).toContainText('55');await expect(summary).toContainText('9');
    const search=top.getByTestId('valuation-search');
    await expect(page.getByTestId('valuation-search')).toHaveCount(1);
    await reachable(search);await search.fill('12345');
    await expect(valuationTable.locator('tbody tr')).toHaveCount(1);await expect(valuationTable).toContainText('Fixture balance A');
    await expect(summary).toContainText('55');await search.clear();
    const filters=top.getByTestId('workspace-filters'),trigger=filters.locator('summary');
    await reachable(trigger);await trigger.click();
    const valuationPanel=filters.getByTestId('valuation-search-panel');
    await expect(valuationPanel).toBeVisible();await expect(valuationPanel.getByTestId('valuation-search')).toHaveCount(0);
    await valuationPanel.locator('select').selectOption(warehouse2);
    await expect(valuationTable.locator('tbody tr')).toHaveCount(1);await expect(valuationTable).toContainText('Fixture balance B');
    await expect(summary).toContainText('20');
    await valuationPanel.locator('select').selectOption('');await expect(valuationTable.locator('tbody tr')).toHaveCount(2);
    await page.keyboard.press('Escape');await expect(valuationPanel).toBeHidden();
    const exportControl=top.getByRole('button',{name:ar?/Excel|إكسل|اكسل/i:/Export.*Excel/i}).first();
    await reachable(exportControl);await expect(exportControl).toBeEnabled();

    await page.goto('/#/stock-balances');
    const balanceRoot=page.getByTestId('stock-balances-page');
    await layout(balanceRoot);
    const balanceTable=balanceRoot.locator('table');
    await expect(balanceTable.locator('tbody tr')).toHaveCount(2);
    await expect(balanceTable.locator('tr').filter({hasText:'Fixture balance A'})).toContainText('35');
    const negative=balanceTable.locator('tr').filter({hasText:'Fixture balance B'});
    await expect(negative).toContainText('-2');await expect(negative).toContainText('—');
    const balanceSearch=top.getByRole('textbox',{name:ar?'بحث':'Search',exact:true});
    await reachable(balanceSearch);await balanceSearch.fill('Fixture balance B');
    await expect(balanceTable.locator('tbody tr')).toHaveCount(1);await expect(negative).toBeVisible();
    await balanceSearch.clear();await expect(balanceTable.locator('tbody tr')).toHaveCount(2);
    await reachable(trigger);await trigger.click();
    await filters.getByLabel(ar?'حالة الرصيد':'Balance status',{exact:true}).selectOption('negative');
    await expect(balanceTable.locator('tbody tr')).toHaveCount(1);await expect(negative).toBeVisible();
    await filters.getByLabel(ar?'حالة الرصيد':'Balance status',{exact:true}).selectOption('all');
    await page.keyboard.press('Escape');

    await page.goto('/#/stock-health?view=cover');
    const healthRoot=page.getByTestId('stock-health-page');
    // Expiry-only viewers have fewer tools; they should fit rather than require scrolling.
    await layout(healthRoot,mode.history);
    const group=top.getByRole('group',{name:ar?'تحليلات المخزون':'Stock analyses'});
    const expiry=group.getByRole('button',{name:ar?'الصلاحية':'Expiry',exact:true});
    await expect(expiry).toBeVisible();
    if(mode.history){
      const cover=group.getByRole('button',{name:ar?'أيام التغطية':'Days of cover',exact:true});
      await expect(cover).toHaveAttribute('aria-pressed','true');
      await expect(healthRoot.getByRole('link',{name:'Fixture balance A',exact:true})).toHaveAttribute('href','#/stock-balances?record='+product);
      const idle=group.getByRole('button',{name:ar?'أرصدة بلا صرف خلال 30 يومًا':'Stock with no issues in 30 days',exact:true});
      await reachable(idle);await idle.click();
      await expect(idle).toHaveAttribute('aria-pressed','true');await expect(healthRoot).toContainText('Fixture balance B');
      await reachable(expiry);await expiry.click();
    }else{
      await expect(group.getByRole('button')).toHaveCount(1);
      await expect(top.getByRole('button',{name:ar?'أيام التغطية':'Days of cover',exact:true})).toHaveCount(0);
      await expect(top.getByRole('button',{name:ar?'أرصدة بلا صرف خلال 30 يومًا':'Stock with no issues in 30 days',exact:true})).toHaveCount(0);
      const refresh=top.getByRole('button',{name:ar?'تحديث':'Refresh',exact:true});
      // Both allowed controls must be completely within the tool row without
      // scrolling, and hit testing must prove each can be reached.
      for(const control of [expiry,refresh]){
        await expect(control).toBeEnabled();
        await expect.poll(()=>control.evaluate(el=>{
          const row=el.closest('[data-testid="page-top-controls"]');
          if(!row)return false;
          const item=el.getBoundingClientRect(),bounds=row.getBoundingClientRect();
          return item.width>0 && item.height>0 && item.left>=bounds.left-1 && item.right<=bounds.right+1
            && item.top>=bounds.top-1 && item.bottom<=bounds.bottom+1;
        })).toBe(true);
        await reachable(control);
      }
      await expect(healthRoot).toContainText('LOT-TEST-1');
      const before=healthReads.length;
      await refresh.click();
      await expect.poll(()=>healthReads.length).toBeGreaterThan(before);
    }
    await expect(expiry).toHaveAttribute('aria-pressed','true');
    await expect(healthRoot).toContainText('LOT-TEST-1');
    const recordLink=healthRoot.getByRole('link',{name:'Fixture balance B',exact:true}).filter({visible:true}).first();
    await expect(recordLink).toHaveAttribute('href','#/stock-balances?record='+raw);
    await recordLink.click();
    await expect(page).toHaveURL(/stock-balances\?record=/);
    await expect(balanceRoot.locator('tbody tr')).toHaveCount(1);
    await expect(balanceRoot.locator('tbody')).toContainText('Fixture balance B');
    await expect(top.getByRole('textbox',{name:ar?'بحث':'Search',exact:true})).toHaveCount(0);
    expect(valuationReads.length).toBeGreaterThanOrEqual(3);
    expect(valuationReads.every(r=>r.p_branch_id===branch)).toBe(true);
    expect(valuationReads.some(r=>r.p_warehouse_id===warehouse2)).toBe(true);
    expect(balanceScopes.length).toBeGreaterThanOrEqual(2);expect(balanceScopes.every(s=>s===`in.(${branch})`)).toBe(true);
    expect(healthReads.every(r=>r.p_branch===branch&&r.p_offset===0)).toBe(true);
    expect(new Set(healthReads.map(r=>r.p_view))).toEqual(new Set(mode.history?['cover','idle','expiry']:['expiry']));
    expect(writes).toEqual([]);
  });
}
