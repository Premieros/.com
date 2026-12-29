import { expect, test, type Locator } from '@playwright/test';

const project='https://premier-browser-fixture.invalid';
const uid='00000000-0000-4000-8000-000000001421';
const branch='00000000-0000-4000-8000-000000001422';
const org='00000000-0000-4000-8000-000000001423';
const product='00000000-0000-4000-8000-000000001424';
const product2='00000000-0000-4000-8000-000000001425';
const material='00000000-0000-4000-8000-000000001426';
const unit='00000000-0000-4000-8000-000000001427';
const account='00000000-0000-4000-8000-000000001428';
const account2='00000000-0000-4000-8000-000000001429';
const email='pricing-accounts@example.test';
async function reachable(control:Locator){
  await control.scrollIntoViewIfNeeded();
  await expect(control).toBeVisible();
  await expect.poll(()=>control.evaluate(el=>{
    const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    return !!hit&&(hit===el||el.contains(hit));
  })).toBe(true);
}
for(const config of [
  {lang:'ar',theme:'light',width:320,height:640,manage:true},
  {lang:'en',theme:'light',width:390,height:844,manage:true},
  {lang:'en',theme:'light',width:1280,height:900,manage:true},
  {lang:'ar',theme:'dark',width:390,height:844,manage:false},
] as const){
  test(`mobile WebKit scroll layout: pricing and accounts ${config.lang} ${config.theme} ${config.width}`,async({page})=>{
    test.setTimeout(90_000);
    const ar=config.lang==='ar';
    await page.setViewportSize({width:config.width,height:config.height});
    await page.emulateMedia({reducedMotion:config.theme==='dark'?'reduce':'no-preference'});
    const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
    const encode=(x:object)=>Buffer.from(JSON.stringify(x)).toString('base64url');
    const exp=Math.floor(Date.now()/1000)+3600;
    const session={access_token:[encode({alg:'none',typ:'JWT'}),encode({...user,sub:uid,exp}),'synthetic-signature'].join('.'),refresh_token:'synthetic-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
    const products=[
      {id:product,sku:'P-100',name:'Fixture product A',branch_id:branch,cost_price:25,sale_price:45,wholesale_price:35,is_active:true},
      {id:product2,sku:'P-200',name:'Fixture product B',branch_id:branch,cost_price:10,sale_price:20,wholesale_price:15,is_active:true},
    ];
    const accounts=[
      {id:account,code:'1001',name:'Fixture Cash',name_en:'Fixture Cash',branch_id:branch,account_type:'asset',is_active:true,is_system:false},
      {id:account2,code:'2001',name:'Fixture Liability',name_en:'Fixture Liability',branch_id:branch,account_type:'liability',is_active:true,is_system:false},
    ];
    const reads:URL[]=[],trialReads:Record<string,unknown>[]=[],orgReads:Record<string,unknown>[]=[],writes:string[]=[];
    await page.addInitScript(({lang,theme,branch})=>{
      localStorage.setItem('pos_lang',lang);localStorage.setItem('pos_lang_preference_locked','1');
      localStorage.setItem('pos_theme',theme);localStorage.setItem('pos_theme_preference_locked','1');
      localStorage.setItem('premier_active_branch',branch);
      localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[branch]}));
    },{lang:config.lang,theme:config.theme,branch});
    await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),name=url.pathname.split('/').pop()||'',method=req.method();
      if(['127.0.0.1','localhost'].includes(url.hostname))return route.continue();
      if(url.origin!==project)return route.fulfill({status:200,contentType:req.resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
      const json=(v:unknown)=>route.fulfill({json:v});
      const rows=(v:object[])=>route.fulfill({json:v,headers:{'content-range':v.length?`0-${v.length-1}/${v.length}`:'*/0'}});
      if(name==='token')return json(session);
      if(url.pathname.endsWith('/auth/v1/user'))return json(user);
      if(name==='get_login_email')return json({success:true,email});
      if(name==='record_login_success')return json({success:true});
      if((url.pathname.includes('/rest/v1/')&&!url.pathname.includes('/rpc/')&&!['GET','HEAD'].includes(method))||(url.pathname.includes('/rpc/')&&/^(create|post|reverse|delete|update|edit|approve|void|apply|submit|reject|save|set|receive)_/.test(name))){
        writes.push(url.pathname);return route.fulfill({status:403,json:{message:'No fixture writes permitted'}});
      }
      if(name==='users')return rows([{id:uid,email,full_name:'Fixture reviewer',role:config.manage?'super_admin':'review_pricing_accounts',branch_id:branch,organization_id:org,is_active:true,username:'pricing-accounts-fixture'}]);
      if(name==='roles')return rows([{role:'review_pricing_accounts',name_ar:'عرض فقط',name_en:'View only',scope:'branch',branch_id:branch,is_active:true,permissions:['dashboard.view','products.view','accounts.view','history.unlimited']}]);
      if(name==='branches')return rows([{id:branch,name:'Authorized branch',organization_id:org,is_active:true}]);
      if(name==='get_branch_business_runtime')return json({business_type:'restaurant',business_profile:null});
      if(name==='products'&&(url.searchParams.get('select')||'').includes('wholesale_price')){
        reads.push(url);return rows(url.searchParams.get('branch_id')===`eq.${branch}`?products:[]);
      }
      if(name==='raw_materials'&&(url.searchParams.get('select')||'').includes('default_cost')){
        reads.push(url);return rows(url.searchParams.get('branch_id')===`eq.${branch}`?[{id:material,code:'R-100',name:'Fixture raw',branch_id:branch,default_cost:5,is_active:true}]:[]);
      }
      if(name==='inventory_units'&&(url.searchParams.get('select')||'').includes('cost_price')){
        reads.push(url);return rows(url.searchParams.get('branch_id')===`eq.${branch}`&&url.searchParams.get('unit_type')==='eq.manufactured'?[{id:unit,code:'M-100',name:'Fixture component',branch_id:branch,cost_price:7,sale_price:12,is_active:true}]:[]);
      }
      if(name==='chart_of_accounts'){
        reads.push(url);return rows(url.searchParams.get('branch_id')===`in.(${branch})`?accounts:[]);
      }
      if(name==='get_trial_balance'){
        const body=req.postDataJSON();trialReads.push(body);return json(body.p_branch_id===branch?[{code:'1001',balance:1234,debit:1234,credit:0},{code:'2001',balance:-450,debit:0,credit:450}]:[]);
      }
      if(name==='get_organization_account_sync_workbench_v2'){
        const body=req.postDataJSON();orgReads.push(body);
        return json({success:true,organizations:[{id:org,name:'Fixture organization'}],requests:[],candidates:[],can_review:true,shadow_only:true});
      }
      return rows([]);
    });
    await page.goto('/#/login');
    await page.locator('#login-username').fill('pricing-accounts-fixture');
    await page.locator('#login-pin').fill('1234');
    await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
    await expect(page).toHaveURL(/#\/dashboard$/);
    const top=page.getByTestId('page-top-controls'),header=page.getByTestId('app-header'),shell=page.getByTestId('app-shell');
    let headerWidth:number|undefined;
    async function layout(root:Locator){
      await expect(root).toBeVisible();await expect(shell).toHaveAttribute('data-premier-single-row-tools','true');
      await expect(top).toHaveCSS('flex-wrap','nowrap');await expect(header).toHaveCSS('height','56px');
      const width=(await header.boundingBox())?.width;
      if(headerWidth!==undefined)expect(width).toBe(headerWidth);headerWidth=width;
      await expect(root).toHaveCSS('animation-name',config.theme==='dark'?'none':'premier-register-reveal');
      await expect(root).toHaveCSS('transform','none');
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    }
    await page.goto('/#/pricing');
    const priceRoot=page.getByTestId('pricing-page'),priceTable=priceRoot.getByTestId('pricing-table-panel').locator('table');
    await layout(priceRoot);
    await expect(priceTable.locator('tbody tr')).toHaveCount(2);
    const tabs=top.getByTestId('pricing-tabs'),search=top.getByTestId('pricing-search');
    await expect(page.getByTestId('pricing-search')).toHaveCount(1);
    await expect(tabs.getByRole('button')).toHaveCount(config.manage?3:1);
    const productsTab=tabs.getByRole('button',{name:ar?'المنتجات':'Products',exact:true});
    await expect(productsTab).toHaveAttribute('aria-pressed','true');
    if(config.width<400&&config.manage)await expect.poll(()=>top.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeGreaterThan(0);
    const sale=priceTable.getByRole('spinbutton',{name:'Fixture product A '+(ar?'سعر البيع':'sale price'),exact:true});
    await expect(sale).toHaveValue('45');
    await expect(priceTable.getByRole('spinbutton',{name:'Fixture product A '+(ar?'التكلفة':'cost'),exact:true})).toHaveValue('25');
    await expect(priceTable.getByRole('spinbutton',{name:'Fixture product A '+(ar?'سعر الجملة':'wholesale price'),exact:true})).toHaveValue('35');
    await expect(top.getByTestId('pricing-search-panel')).toContainText(ar?'2 عنصر':'2 items');
    await reachable(search);await search.fill('P-100');
    await expect(priceTable.locator('tbody tr')).toHaveCount(1);
    await expect(top.getByTestId('pricing-search-panel')).toContainText(ar?'1 عنصر':'1 items');
    await expect(priceTable).toContainText('Fixture product A');
    await search.clear();
    if(config.manage){
      await reachable(sale);await sale.fill('48');
      const raw=tabs.getByRole('button',{name:ar?'الخامات':'Raw materials',exact:true});
      const manufactured=tabs.getByRole('button',{name:ar?'مجموعات المكونات':'Component groups',exact:true});
      await reachable(raw);await raw.click();await expect(raw).toHaveAttribute('aria-pressed','true');
      const rawPrice=priceTable.getByRole('spinbutton',{name:'Fixture raw '+(ar?'سعر الخامة':'raw price'),exact:true});
      await expect(rawPrice).toHaveValue('5');await reachable(rawPrice);await rawPrice.fill('6');
      await reachable(manufactured);await manufactured.click();
      await expect(priceTable.getByRole('spinbutton',{name:'Fixture component '+(ar?'التكلفة':'cost'),exact:true})).toHaveValue('7');
      await expect(priceTable.getByRole('spinbutton',{name:'Fixture component '+(ar?'سعر البيع':'sale price'),exact:true})).toHaveValue('12');
      await reachable(raw);await raw.click();await expect(rawPrice).toHaveValue('6');
      await reachable(productsTab);await productsTab.click();await expect(sale).toHaveValue('48');
    }else{
      await expect(sale).toBeDisabled();
      await expect(priceTable.getByRole('button',{name:ar?'حفظ':'Save',exact:true})).toHaveCount(0);
      await expect(tabs.getByRole('button',{name:ar?'الخامات':'Raw materials',exact:true})).toHaveCount(0);
      await expect(tabs.getByRole('button',{name:ar?'مجموعات المكونات':'Component groups',exact:true})).toHaveCount(0);
    }
    const refresh=top.getByRole('button',{name:ar?'تحديث':'Refresh',exact:true});
    await reachable(refresh);await expect(refresh).toBeEnabled();
    await page.goto('/#/accounts');
    const accountsRoot=page.getByTestId('accounts-page'),table=accountsRoot.getByTestId('accounts-table-panel');
    await layout(accountsRoot);
    await expect(table).toContainText('Fixture Cash');await expect(table).toContainText('1001');await expect(table).toContainText(/1[,.٬]?234/);
    const cards=accountsRoot.locator('.premier-stat-card');
    await expect(cards).toHaveCount(4);
    await expect(cards.nth(0)).toContainText('2');
    await expect(cards.nth(1)).toContainText('1');
    await expect(cards.nth(2)).toContainText('1');
    await expect(cards.nth(3)).toContainText('0');
    const accountSearch=top.getByTestId('accounts-search');
    await expect(page.getByTestId('accounts-search')).toHaveCount(1);
    await reachable(accountSearch);await accountSearch.fill('2001');
    await expect(table).toContainText('Fixture Liability');await expect(table.getByText('Fixture Cash',{exact:true})).toHaveCount(0);
    await expect(cards.nth(0)).toContainText('2');
    await accountSearch.fill('1001');await expect(table).toContainText('Fixture Cash');
    if(config.manage){
      const opening=top.getByRole('button',{name:ar?'الأرصدة الافتتاحية':'Opening Balances',exact:true});
      const review=top.getByTestId('organization-account-sync-toggle');
      await reachable(opening);await expect(opening).toBeEnabled();
      await reachable(review);await review.click();
      await expect(page.getByTestId('organization-account-sync-workbench')).toBeVisible();
      await expect.poll(()=>orgReads.some(r=>r.p_organization_id===org)).toBe(true);
      await review.click();
      const add=top.getByRole('button',{name:ar?'إضافة':'Add',exact:true});
      await reachable(add);await add.click();await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);
    }else{
      await expect(top.getByTestId('organization-account-sync-toggle')).toHaveCount(0);
      await expect(top.getByRole('button',{name:ar?'الأرصدة الافتتاحية':'Opening Balances',exact:true})).toHaveCount(0);
      await expect(top.getByRole('button',{name:ar?'إضافة':'Add',exact:true})).toHaveCount(0);
      await expect(table.getByRole('button',{name:ar?'تعديل':'Edit',exact:true})).toHaveCount(0);
      await expect(table.getByRole('button',{name:ar?'حذف':'Delete',exact:true})).toHaveCount(0);
    }
    expect(reads.filter(u=>u.pathname.endsWith('/products')).length).toBeGreaterThan(0);
    expect(reads.filter(u=>u.pathname.endsWith('/raw_materials')).length>0).toBe(config.manage);
    expect(reads.filter(u=>u.pathname.endsWith('/inventory_units')).length>0).toBe(config.manage);
    expect(reads.filter(u=>u.pathname.endsWith('/chart_of_accounts')).every(u=>u.searchParams.get('branch_id')===`in.(${branch})`)).toBe(true);
    expect(trialReads.length).toBeGreaterThan(0);
    expect(trialReads.every(r=>r.p_branch_id===branch)).toBe(true);
    expect(orgReads.every(r=>r.p_organization_id===org)).toBe(true);
    expect(writes).toEqual([]);
  });
}
