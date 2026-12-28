import { expect, test } from '@playwright/test';

// Actual expenses register with isolated, synthetic, branch-scoped reads.
// Totals are existing register totals for loaded visible records; no postings.
const project=process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const uid='00000000-0000-4000-8000-000000009841';
const branch='00000000-0000-4000-8000-000000009842';
const other='00000000-0000-4000-8000-000000009843';
const org='00000000-0000-4000-8000-000000009844';
const date='2026-12-28T08:00:00Z';
const email='finance-readable-fixture@example.test';
for(const mode of [{lang:'ar',theme:'light',width:320,height:640},{lang:'en',theme:'light',width:390,height:844},{lang:'en',theme:'light',width:1024,height:768},{lang:'ar',theme:'dark',width:390,height:844}] as const){
  test(`mobile WebKit scroll layout: populated expenses view-only ${mode.lang} ${mode.theme} ${mode.width}`,async({page},info)=>{
    await page.setViewportSize({width:mode.width,height:mode.height});
    const long=mode.lang==='ar'?'وصف مصروف تجريبي طويل جدًا يجب أن يظهر كاملاً بدون اختصار في السجل المالي':'Long synthetic expense description that must be fully visible without text compression or clipping';
    const rows=Array.from({length:30},(_,i)=>({id:`00000000-0000-4000-8000-${String(9850+i).padStart(12,'0')}`,branch_id:branch,expense_date:'2026-12-28',created_at:date,status:'posted',category:'utilities',description:i===0?long:`Synthetic expense ${i+1}`,amount:10+i,payment_method:'cash',notes:'Synthetic only',account_id:null,treasury_account_id:null,shift_id:null,created_by:uid}));
    const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
    const exp=Math.floor(Date.now()/1000)+3600;const enc=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
    const session={access_token:[enc({alg:'none',typ:'JWT'}),enc({...user,sub:uid,exp}),'synthetic-signature'].join('.'),refresh_token:'synthetic-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
    const reads:string[]=[];const writes:string[]=[];
    await page.addInitScript(({lang,theme})=>{localStorage.setItem('pos_lang',lang);localStorage.setItem('pos_lang_preference_locked','1');localStorage.setItem('pos_theme',theme);localStorage.setItem('pos_theme_preference_locked','1');},{lang:mode.lang,theme:mode.theme});
    await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url());const method=route.request().method();const json=(v:unknown)=>route.fulfill({json:v});
      if(['127.0.0.1','localhost'].includes(u.hostname))return route.continue();
      if(u.origin!==project)return route.fulfill({status:200,contentType:route.request().resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
      if(u.pathname.endsWith('/token'))return json(session);
      if(u.pathname.endsWith('/auth/v1/user'))return json(user);
      if(u.pathname.endsWith('/get_login_email'))return json({success:true,email});
      if(u.pathname.endsWith('/record_login_success'))return json({success:true});
      if(u.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Finance reviewer',role:'review_finance',branch_id:branch,organization_id:org,is_active:true,created_at:date,username:'finance-readable-fixture'}]);
      if(u.pathname.endsWith('/roles'))return json([{role:'review_finance',name_ar:'عرض فقط',name_en:'View only',scope:'branch',branch_id:branch,is_active:true,permissions:['dashboard.view','expenses.view'],updated_at:date}]);
      if(u.pathname.endsWith('/branches'))return json([{id:branch,name:'Authorized Branch A',name_en:'Authorized Branch A',organization_id:org,is_active:true,created_at:date},{id:other,name:'Other Branch B',name_en:'Other Branch B',organization_id:org,is_active:true,created_at:date}]);
      if(u.pathname.endsWith('/expenses')){
        if(method!=='GET'&&method!=='HEAD'){writes.push(method);return route.fulfill({status:403,json:{message:'No expense writes in fixture'}});}
        const scope=u.searchParams.get('branch_id')??'';reads.push(scope);
        if(scope!==`in.(${branch})`)return json([]);
        return route.fulfill({json:rows,headers:{'content-range':'0-29/30'}});
      }
      if(u.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({business_type:'restaurant',business_profile:null});
      if(u.pathname.includes('/rpc/')&&/\b(create|post|reverse|delete|update|edit|approve|void)_/.test(u.pathname)){writes.push(u.pathname);return route.fulfill({status:403,json:{message:'No mutation in fixture'}});}
      return json([]);
    });
    await page.goto('/#/login');await page.locator('#login-username').fill('finance-readable-fixture');await page.locator('#login-pin').fill('1234');await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();await expect(page).toHaveURL(/#\/dashboard$/);
    await page.goto('/#/expenses');
    const root=page.getByTestId('expenses-page');await expect(root).toBeVisible();
    const register=root.getByTestId('expenses-table-panel');
    await expect(register).toHaveClass(/premier-register-workspace/);
    await expect(register.locator('.premier-panel-surface')).toHaveCount(0);
    const row=page.getByTestId('page-top-controls');const search=row.getByTestId('expenses-search');await expect(search).toBeVisible();
    await expect(row).toHaveCSS('flex-wrap','nowrap');await expect(register.getByTestId('expenses-register-tools')).toHaveCount(0);
    const exportButton=row.getByRole('button',{name:mode.lang==='ar'?'تصدير Excel':'Export Excel',exact:true});
    await expect(exportButton).toBeVisible();const coords=await Promise.all([search,exportButton].map(async el=>{const b=(await el.boundingBox())!;return b.y+b.height/2;}));expect(Math.abs(coords[0]-coords[1])).toBeLessThanOrEqual(3);
    await expect(page.getByTestId('app-shell')).toHaveCSS('color-scheme',mode.theme);
    const table=root.getByTestId('data-table-scroll');await expect(table).toBeVisible();
    await expect(table.locator('tbody tr')).toHaveCount(30);
    const cell=table.locator('tbody td').filter({hasText:long}).first();await expect(cell).toHaveText(long);
    await expect.poll(()=>cell.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    const total=table.getByTestId('data-table-total-amount');await expect(total).toContainText('735');
    const dateCells=table.locator('tbody td').filter({hasText:/2026/});await expect(dateCells).toHaveCount(60);
    for(const cell of await dateCells.all()){const value=(await cell.textContent())??'';expect(value).not.toMatch(/[٠-٩۰-۹]/);expect(value).toMatch(mode.lang==='ar'?/ديسمبر/:/Dec/);}
    await search.scrollIntoViewIfNeeded();await search.fill(long);await expect(table.locator('tbody tr')).toHaveCount(1);await expect(total).toContainText('10');await search.clear();await expect(table.locator('tbody tr')).toHaveCount(30);await expect(total).toContainText('735');
    const tableTools=root.getByTestId('data-table-tools-row');await expect(tableTools).toHaveCSS('flex-wrap','nowrap');
    const columns=tableTools.getByTestId('data-table-columns');const summary=columns.locator('summary');await summary.scrollIntoViewIfNeeded();await summary.click();const chooser=columns.locator(':scope > div');await expect(chooser).toBeVisible();
    const notes=chooser.getByRole('checkbox',{name:mode.lang==='ar'?'ملاحظات':'Notes',exact:true});await notes.scrollIntoViewIfNeeded();await expect.poll(()=>notes.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
    const before=await table.locator('thead th').count();await notes.uncheck();await expect(table.locator('thead th')).toHaveCount(before-1);await notes.check();await expect(table.locator('thead th')).toHaveCount(before);await notes.focus();await page.keyboard.press('Escape');await expect(chooser).toBeHidden();await expect(summary).toBeFocused();await expect(total).toContainText('735');
    await expect.poll(()=>table.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
    await expect.poll(()=>table.evaluate((el,rtl)=>{el.scrollLeft=rtl?-el.scrollWidth:el.scrollWidth;return Math.abs(el.scrollLeft)>0;},mode.lang==='ar')).toBe(true);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await expect(page.getByTestId('page-top-controls').getByRole('button',{name:/^(Add|إضافة)$/})).toHaveCount(0);
    await expect(table.getByTitle(/^(Edit expense|Reverse expense|تعديل المصروف|عكس المصروف)$/)).toHaveCount(0);
    expect(reads.length).toBeGreaterThan(0);expect(reads.every(scope=>scope===`in.(${branch})`)).toBe(true);expect(writes).toEqual([]);
    await info.attach(`expenses-quiet-${mode.lang}-${mode.width}`,{body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
  });
}
