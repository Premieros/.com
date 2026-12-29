import { expect, test } from '@playwright/test';

const project=process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const uid='00000000-0000-4000-8000-000000001351',branch='00000000-0000-4000-8000-000000001352',other='00000000-0000-4000-8000-000000001353',org='00000000-0000-4000-8000-000000001354',date='2026-12-28T08:00:00Z',email='procurement-register@example.test';
for(const mode of [{lang:'ar',theme:'light',width:320,height:640,create:false},{lang:'en',theme:'light',width:390,height:844,create:false},{lang:'en',theme:'light',width:1024,height:768,create:false},{lang:'ar',theme:'dark',width:390,height:844,create:false},{lang:'en',theme:'light',width:1024,height:768,create:true}] as const){
  test('mobile WebKit scroll layout: procurement register tools '+mode.lang+' '+mode.theme+' '+mode.width+(mode.create?' create branch switch':''),async({page})=>{
    test.setTimeout(60_000);
    await page.setViewportSize({width:mode.width,height:mode.height});await page.emulateMedia({reducedMotion:mode.theme==='dark'?'reduce':'no-preference'});
    const site={id:branch,name:'Authorized Branch A',is_active:true,organization_id:org,created_at:date};
    const supplier={name:'Synthetic Supplier'};
    const purchases=[{id:'purchase-1',invoice_number:'PUR-ONE',total:350,paid_amount:100},{id:'purchase-2',invoice_number:'PUR-TWO',total:150,paid_amount:100},{id:'purchase-3',invoice_number:'PUR-AUDIT',total:70,paid_amount:0}].map((p,i)=>({...p,branch_id:branch,supplier,status:'completed',created_at:date,returned_amount:0,is_superseded_purchase_revision:i===2}));
    const requests=['ONE','TWO'].map((n,i)=>({id:'request-'+i,request_number:'REQ-'+n,branch_id:branch,supplier,priority:'normal',status:'draft',created_at:date}));
    const rfqs=['ONE','TWO'].map((n,i)=>({id:'rfq-'+i,rfq_number:'RFQ-'+n,branch_id:branch,status:'draft',created_at:date}));
    const backorders=[{purchase_item_id:'backorder-1',invoice_number:'PUR-BACKORDER',branch_id:branch,supplier_name:supplier.name,item_name:'Synthetic ingredient',ordered_quantity:12,received_quantity:4,remaining:8,unit_cost:3}];
    const receipts=[{receipt_id:'receipt-1',receipt_number:'RECEIPT-ONE',invoice_number:'PUR-BACKORDER',branch_id:branch,supplier_name:supplier.name,item_count:1,total_quantity:4,received_at:date}];
    const evaluation=[{supplier_id:'supplier-1',supplier_name:supplier.name,orders_count:2,total_purchased:500,total_returned:0,return_rate:0,avg_order_value:250,quotations_count:1,last_purchase_at:date}];
    const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
    const exp=Math.floor(Date.now()/1000)+3600,enc=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
    const session={access_token:[enc({alg:'none',typ:'JWT'}),enc({...user,sub:uid,exp}),'synthetic-signature'].join('.'),refresh_token:'synthetic-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
    const scopeReads:{table:string;scope:string}[]=[],rpcReads:{name:string;branch:string}[]=[],writes:string[]=[];
    const lookupReads:{scope:string;status:string;order:string}[]=[];
    let heldBranchB=false;let releaseBranchB!:()=>void;
    const pendingBranchB=new Promise<void>(resolve=>{releaseBranchB=resolve;});
    await page.addInitScript(({lang,theme,branch})=>{localStorage.setItem('pos_lang',lang);localStorage.setItem('pos_lang_preference_locked','1');localStorage.setItem('pos_theme',theme);localStorage.setItem('pos_theme_preference_locked','1');localStorage.setItem('premier_active_branch',branch);localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[branch]}));},{lang:mode.lang,theme:mode.theme,branch});
    await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
    await page.route(/^https?:\/\//,async route=>{
      const req=route.request(),u=new URL(req.url()),method=req.method(),json=(v:unknown)=>route.fulfill({json:v});
      if(['127.0.0.1','localhost'].includes(u.hostname))return route.continue();
      if(u.origin!==project)return route.fulfill({status:200,contentType:req.resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
      if(u.pathname.endsWith('/token'))return json(session);
      if(u.pathname.endsWith('/auth/v1/user'))return json(user);
      if(u.pathname.endsWith('/get_login_email'))return json({success:true,email});
      if(u.pathname.endsWith('/record_login_success'))return json({success:true});
      if(u.pathname.endsWith('/users'))return json([{id:uid,email,full_name:mode.create?'Authorized multi-branch administrator':'Procurement reviewer',role:mode.create?'super_admin':'review_procurement',branch_id:branch,organization_id:org,is_active:true,created_at:date,username:'procurement-register'}]);
      if(u.pathname.endsWith('/roles'))return json([{role:'review_procurement',name_ar:'عرض فقط',name_en:'View only',scope:'branch',branch_id:branch,is_active:true,permissions:['dashboard.view','purchases.view','purchases.requests','purchases.rfq','purchases.receiving'],updated_at:date}]);
      // Branch directory mirrors the backend-authorized actor: only A for the
      // branch reviewer; A and B for the existing platform super-admin role.
      if(u.pathname.endsWith('/branches'))return json(mode.create?[site,{...site,id:other,name:'Other Branch B'}]:[site]);
      const name=u.pathname.split('/').pop()??'';
      // Approved-request lookup is distinct from the paginated register list.
      // An unscoped lookup or a view-only lookup is explicitly rejected.
      if(name==='purchase_requests'&&u.searchParams.get('status')==='eq.approved'&&!u.searchParams.has('offset')){
        const scope=u.searchParams.get('branch_id')??'',status=u.searchParams.get('status')??'',order=u.searchParams.get('order')??'';
        lookupReads.push({scope,status,order});
        if(method!=='GET'&&method!=='HEAD'){writes.push(u.pathname);return route.fulfill({status:403,json:{message:'No mutation in fixture'}});}
        if(!mode.create||!['eq.'+branch,'eq.'+other].includes(scope))return route.fulfill({status:403,json:{message:'Missing authorized create lookup scope'}});
        if(scope==='eq.'+other&&!heldBranchB){heldBranchB=true;await pendingBranchB;}
        return json([{id:scope==='eq.'+branch?'approved-a':'approved-b',request_number:scope==='eq.'+branch?'APPROVED-A':'APPROVED-B',branch_id:scope.slice(3),status:'approved',created_at:date,priority:'normal'}]);
      }
      if(['purchases','purchase_requests','rfqs'].includes(name)){
        const scope=u.searchParams.get('branch_id')??'';scopeReads.push({table:name,scope});
        if(method!=='GET'&&method!=='HEAD'){writes.push(u.pathname);return route.fulfill({status:403,json:{message:'No mutation in fixture'}});}
        if(scope!=='in.('+branch+')')return json([]);
        let rows: Array<(typeof purchases)[number] | (typeof requests)[number] | (typeof rfqs)[number]>=name==='purchases'?purchases.filter(p=>p.is_superseded_purchase_revision===(u.searchParams.get('is_superseded_purchase_revision')==='eq.true')):name==='purchase_requests'?requests:rfqs;
        const query=u.searchParams.get('or')??'';
        if(query.includes('TWO'))rows=rows.filter(row=>JSON.stringify(row).includes('TWO'));
        return route.fulfill({json:rows,headers:{'content-range':'0-'+Math.max(0,rows.length-1)+'/'+rows.length}});
      }
      if(['get_purchase_backorders','get_purchase_receipts','get_supplier_evaluation'].includes(name)){
        const body=req.postDataJSON() as {p_branch_id:string};rpcReads.push({name,branch:body.p_branch_id});
        return json(body.p_branch_id===branch?(name==='get_purchase_backorders'?backorders:name==='get_purchase_receipts'?receipts:evaluation):[]);
      }
      if(u.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({business_type:'restaurant',business_profile:null});
      if((u.pathname.includes('/rpc/')&&/\b(create|post|reverse|delete|update|edit|approve|void|apply|submit|reject|save)_/.test(u.pathname))||(!u.pathname.includes('/rpc/')&&u.pathname.includes('/rest/v1/')&&!['GET','HEAD'].includes(method))){writes.push(u.pathname);return route.fulfill({status:403,json:{message:'No mutation in fixture'}});}
      return json([]);
    });
    await page.goto('/#/login');await page.locator('#login-username').fill('procurement-register');await page.locator('#login-pin').fill('1234');await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();await expect(page).toHaveURL(/#\/dashboard$/);
    const shell=page.getByTestId('app-shell'),top=page.getByTestId('page-top-controls'),header=page.getByTestId('app-header');let headerWidth:number|undefined;
    if(mode.create){
      await page.goto('/#/purchases/rfqs');
      await expect(page.getByTestId('rfqs-page').getByTestId('data-table-scroll').locator('tbody tr')).toHaveCount(2);
      expect(lookupReads).toEqual([]);
      const create=top.getByRole('button',{name:'Create RFQ',exact:true});await create.scrollIntoViewIfNeeded();await create.click();
      const dialog=page.getByRole('dialog',{name:'Create RFQ'}),branchSelect=dialog.getByLabel('Branch',{exact:false}),requestSelect=dialog.getByLabel('Create RFQ from Request',{exact:true});
      await expect(branchSelect).toHaveValue(branch);
      await expect(requestSelect.locator('option')).toHaveCount(2);await expect(requestSelect).toContainText('APPROVED-A');
      await requestSelect.selectOption('approved-a');
      const staleResponse=page.waitForResponse(response=>{const url=new URL(response.url());return url.pathname.endsWith('/purchase_requests')&&url.searchParams.get('branch_id')==='eq.'+other&&url.searchParams.get('status')==='eq.approved';});
      try {
        await branchSelect.selectOption(other);await expect(requestSelect).toHaveValue('');
        await expect.poll(()=>lookupReads.some(x=>x.scope==='eq.'+other)).toBe(true);
        await expect(requestSelect.locator('option')).toHaveCount(1);
        await branchSelect.selectOption(branch);await expect(requestSelect.locator('option')).toHaveCount(2);
        await expect(requestSelect).toContainText('APPROVED-A');
      } finally {releaseBranchB();}
      await staleResponse;await expect(requestSelect).toContainText('APPROVED-A');await expect(requestSelect).not.toContainText('APPROVED-B');
      await branchSelect.selectOption(other);await expect(requestSelect).toHaveValue('');
      await expect(requestSelect.locator('option')).toHaveCount(2);await expect(requestSelect).toContainText('APPROVED-B');await expect(requestSelect).not.toContainText('APPROVED-A');
      await requestSelect.selectOption('approved-b');await branchSelect.selectOption('');
      await expect(requestSelect).toHaveValue('');await expect(requestSelect.locator('option')).toHaveCount(1);
      expect(lookupReads.map(x=>x.scope)).toEqual(['eq.'+branch,'eq.'+other,'eq.'+branch,'eq.'+other]);
      expect(lookupReads.every(x=>x.status==='eq.approved'&&x.order==='request_number.desc')).toBe(true);
      expect(scopeReads.length).toBeGreaterThan(0);expect(scopeReads.filter(x=>x.scope!=='in.('+branch+')')).toEqual([]);
      expect(writes).toEqual([]);return;
    }
    for(const r of [{path:'purchases',root:'purchases-page',prefix:'purchases',query:'PUR-TWO'},{path:'purchases/requests',root:'purchase-requests-page',prefix:'purchase-requests',query:'REQ-TWO'},{path:'purchases/rfqs',root:'rfqs-page',prefix:'rfqs',query:'RFQ-TWO'},{path:'purchases/receiving',root:'receiving-page',prefix:'receiving',query:''}]){
      await page.goto('/#/'+r.path);const root=page.getByTestId(r.root);await expect(root).toBeVisible();
      await expect(shell).toHaveAttribute('data-premier-register-motion','true');await expect(shell).toHaveAttribute('data-premier-single-row-tools','true');
      await expect(root).toHaveCSS('animation-name',mode.theme==='dark'?'none':'premier-register-reveal');await expect(root).toHaveCSS('transform','none');await expect(header).toHaveCSS('animation-name','none');await expect(header).toHaveCSS('height','56px');
      const width=(await header.boundingBox())?.width;if(headerWidth!==undefined)expect(width).toBe(headerWidth);headerWidth=width;
      await expect(top).toHaveCSS('flex-wrap','nowrap');
      if(r.prefix==='receiving'){
        const controls=top.getByTestId('receiving-register-tools');await expect(controls.getByRole('button')).toHaveCount(3);
        for(const [idx,panel,record] of [[0,'backorders-panel','PUR-BACKORDER'],[1,'receipts-panel','RECEIPT-ONE'],[2,'evaluation-panel',supplier.name]] as const){
          if(idx) {await controls.getByRole('button').nth(idx).scrollIntoViewIfNeeded();await controls.getByRole('button').nth(idx).click();}
          const table=root.getByTestId(panel).getByTestId('data-table-scroll');await expect(table.locator('tbody tr')).toHaveCount(1);await expect(table.locator('tbody tr')).toContainText(record);
          if(idx===0)await expect(table.locator('tbody button')).toHaveCount(1);
        }
      }else{
        const search=top.getByTestId(r.prefix+'-search');await expect(search).toBeVisible();await expect(page.getByTestId(r.prefix+'-search')).toHaveCount(1);
        const table=root.getByTestId('data-table-scroll');await expect(table.locator('tbody tr')).toHaveCount(2);
        if(r.prefix==='purchases'){await expect(table.getByTestId('data-table-total-total')).toContainText('500');await expect(table.getByTestId('data-table-total-supplier_outstanding')).toContainText('300');}
        await search.scrollIntoViewIfNeeded();await search.fill(r.query);await search.press('Enter');await expect(table.locator('tbody tr')).toHaveCount(1);await expect(table.locator('tbody tr')).toContainText(r.query);
        if(r.prefix==='purchases')await expect(table.getByTestId('data-table-total-total')).toContainText('150');
        await search.clear();await search.press('Enter');await expect(table.locator('tbody tr')).toHaveCount(2);
        if(r.prefix==='purchases'){
          await expect(table.getByTestId('data-table-total-total')).toContainText('500');const audit=top.getByTestId('purchases-search-panel').getByRole('checkbox');await audit.scrollIntoViewIfNeeded();await audit.check();await expect(table.locator('tbody tr')).toHaveCount(1);await expect(table.locator('tbody tr')).toContainText('PUR-AUDIT');await expect(table.getByTestId('data-table-total-total')).toHaveCount(0);await audit.uncheck();await expect(table.locator('tbody tr')).toHaveCount(2);
        }
        await expect(top.getByTestId('workspace-primary-target').getByRole('button')).toHaveCount(0);
      }
      await expect(root.getByTestId('data-table-tools-row')).toHaveCSS('flex-wrap','nowrap');
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    }
    expect(new Set(scopeReads.map(x=>x.table))).toEqual(new Set(['purchases','purchase_requests','rfqs']));
    expect(scopeReads.filter(x=>x.scope!=='in.('+branch+')')).toEqual([]);
    expect(rpcReads.filter(x=>x.branch!==branch)).toEqual([]);
    expect(new Set(rpcReads.map(x=>x.name))).toEqual(new Set(['get_purchase_backorders','get_purchase_receipts','get_supplier_evaluation']));
    expect(lookupReads).toEqual([]);
    expect(writes).toEqual([]);
  });
}
