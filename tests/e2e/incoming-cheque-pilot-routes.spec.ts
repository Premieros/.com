import {test,expect} from '@playwright/test';
import {build} from 'vite';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,sep} from 'node:path';

const app='https://cheque-route-fixture.invalid';
const project='https://cheque-db-fixture.invalid';
const actor='10000000-0000-4000-8000-000000000001';
const branch='10000000-0000-4000-8000-000000000002';
const customer='10000000-0000-4000-8000-000000000003';
const sale='10000000-0000-4000-8000-000000000004';
const now=new Date().toISOString();
const email='pilot-routes@example.test';
const user={id:actor,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
const base64=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
const exp=Math.floor(Date.now()/1000)+3600;
const session={access_token:[base64({alg:'none',typ:'JWT'}),base64({...user,sub:actor,exp}),'fixture-signature'].join('.'),refresh_token:'fixture-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};

test.use({serviceWorkers:'block'});

test('actual authenticated pilot routes: Finance, Sales and Collections use the same scoped project',async({page})=>{
  test.setTimeout(180000);
  const out=await mkdtemp(resolve(tmpdir(),'premier-cheque-routes-'));
  let injected=0;
  try{
    // Compile the real app, not mock pages, with an isolated compile-time
    // injection in this build only. Never modify the ordinary App.tsx,
    // production bundle, env, database, or auth. All network is intercepted.
    await build({base:'/',logLevel:'error',define:{
      'import.meta.env.VITE_SUPABASE_URL':JSON.stringify(project),
      'import.meta.env.VITE_SUPABASE_ANON_KEY':JSON.stringify('sb_publishable_fixture')
    },plugins:[{name:'isolated-cheque-route-injection',enforce:'pre',transform(code,id){
      if(!id.endsWith('/src/app/App.tsx'))return;
      if(code.split('<AppRoutes />').length!==2)throw Error('EXPECTED_SINGLE_APP_ROUTE_ENTRY');
      injected++;
      return code.replace('<AppRoutes />','<AppRoutes organizationAddons />');
    }}],build:{outDir:out,emptyOutDir:true,reportCompressedSize:false}});
    expect(injected).toBe(1);
    const requests:{name:string;body:Record<string,unknown>}[]=[];
    const writes:string[]=[];
    let failChoices=false;
    let admitted=false;let enabled=false;
    const saleRow={id:sale,invoice_number:'PILOT-101',source_order_id:null,subtotal:100,discount_amount:0,tax_amount:0,
      total:100,paid_amount:0,refunded_amount:0,payment_method:'credit',status:'completed',notes:null,created_at:now,
      customer_id:customer,branch_id:branch,order_type:'quick',guest_count:null,is_archived:false,customer:{name:'Pilot customer'},source_order:null,sale_items:[]};
    await page.addInitScript(()=>{
      localStorage.setItem('pos_lang','en');localStorage.setItem('pos_lang_preference_locked','1');
      localStorage.setItem('pos_theme','light');localStorage.setItem('pos_theme_preference_locked','1');
    });
    await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin===app){
        const file=resolve(out,url.pathname==='/'?'index.html':'.'+url.pathname);
        if(!file.startsWith(out+sep)||!(await stat(file).catch(()=>null))?.isFile())return route.fulfill({status:404});
        return route.fulfill({path:file});
      }
      if(url.origin!==project)return route.fulfill({status:200,contentType:route.request().resourceType()==='stylesheet'?'text/css':'text/plain',body:''});
      const json=(value:unknown)=>route.fulfill({json:value});
      const rows=(value:unknown[])=>route.fulfill({json:value,headers:{'content-range':value.length?`0-${value.length-1}/${value.length}`:'*/0'}});
      const name=url.pathname.split('/').pop()!;
      if(name==='token')return json(session);
      if(url.pathname.endsWith('/auth/v1/user'))return json(user);
      if(name==='get_login_email')return json({success:true,email});
      if(name==='record_login_success')return json({success:true});
      if(url.pathname.includes('/rest/v1/')&&!url.pathname.includes('/rpc/')&&!['GET','HEAD'].includes(route.request().method())){
        writes.push(name);return route.fulfill({status:403,json:{message:'test writes forbidden'}});
      }
      if(name==='users')return rows([{id:actor,email,full_name:'Pilot manager',role:'super_admin',is_active:true,branch_id:branch,username:'pilot-manager',created_at:now}]);
      if(name==='branches')return rows([{id:branch,name:'Pilot branch',name_en:'Pilot branch',is_active:true,created_at:now}]);
      if(name==='customers')return rows([{id:customer,name:'Pilot customer',branch_id:branch,balance:74.88,customer_type:'customer',created_at:now}]);
      if(name==='sales')return rows([saleRow]);
      if(name==='get_ar_aging')return json([{customer_id:customer,name:'Pilot customer',open_amount:74.88,bucket_0_30:74.88,bucket_31_60:0,bucket_61_90:0,bucket_90_plus:0}]);
      if(name==='premier_mcp_connections')return json({success:true,connections:[],activity:[]});
      if(name==='get_branch_addon_availability'){
        expect(route.request().postDataJSON()).toEqual({p_branch_ids:[branch]});
        return json({rows:[{branch_id:branch,feature_key:'incoming_cheques',admitted,enabled}]});
      }
      if(name.startsWith('finance_incoming_cheque_')){
        const body=route.request().postDataJSON() as Record<string,unknown>;
        requests.push({name,body});
        expect(body.p_branch).toBe(branch);
        expect(route.request().headers().authorization).toBe('Bearer '+session.access_token);
        expect(route.request().headers().apikey).toBe('sb_publishable_fixture');
        if(name.endsWith('_pilot_state'))return json({branch_id:branch,enabled,configured:true});
        if(name.endsWith('_setup'))return json({branch_id:branch,ready:true,locked:true,holding_account_id:'10000000-0000-4000-8000-000000000005',party_account_id:'10000000-0000-4000-8000-000000000006',rows:[],has_more:false,next_id:null});
        if(name.endsWith('_list'))return json({branch_id:branch,has_more:false,next_cursor:null,rows:[]});
        if(name.endsWith('_customers'))return json({branch_id:branch,has_more:false,next_id:null,rows:[{id:customer,branch_id:branch,name:'Pilot customer'}]});
        if(name.endsWith('_sale_positions')){
          expect(body.p_sales).toEqual([sale]);
          return json({branch_id:branch,position_date:now.slice(0,10),rows:[{id:sale,branch_id:branch,total:'100.00',native_paid:'0.00',refunded:'0.00',
            instrument_paid:'25.12',effective_paid:'25.12',open_amount:'74.88'}]});
        }
        if(name.endsWith('_collectible_invoices')){
          expect(body.p_party).toBe(customer);
          if(failChoices)return route.fulfill({status:503,json:{message:'synthetic unavailable'}});
          return json({branch_id:branch,party_id:customer,has_more:false,next_cursor:null,rows:[{id:sale,branch_id:branch,party_id:customer,invoice_number:'PILOT-101',
            native_paid:'0.00',instrument_paid:'25.12',open_amount:'74.88',created_at:now.replace('Z','000Z')}]});
        }
        writes.push(name);return route.fulfill({status:403,json:{message:'unexpected cheque RPC'}});
      }
      if(/guard.*payment|payment.*guard|receive_payment|receive_employee_credit_payment|pay_supplier|receive_customer_payment|record_customer_payment/i.test(name)){
        writes.push(name);return route.fulfill({status:403,json:{message:'test posting forbidden'}});
      }
      return json([]);
    });
    await page.setViewportSize({width:1440,height:900});
    await page.goto(app+'/#/login');
    await page.locator('#login-username').fill('pilot-manager');
    await page.locator('#login-pin').fill('1234');
    await page.locator('form').getByRole('button',{name:/Sign in/i}).click();
    await expect(page).toHaveURL(/#\/dashboard$/);
    await page.goto(app+'/#/finance');
    // An unadmitted branch never mounts the cheque register.
    await expect(page.getByTestId('finance-center-collections')).toBeVisible();
    await expect(page.getByTestId('incoming-cheque-register')).toHaveCount(0);
    expect(requests.length).toBe(0);
    admitted=true;enabled=true;
    await page.reload();
    await expect(page.getByTestId('incoming-cheque-register')).toBeVisible();
    await expect(page.getByLabel('Receipt customer')).toBeVisible();
    await page.getByTestId('finance-center-collections').click();
    const embedded=page.getByTestId('payments-ar-aging-panel').getByTestId('premier-ant-table');
    await expect(embedded).toContainText('Pilot customer');
    await embedded.getByRole('button',{name:'Collect',exact:true}).click();
    const embeddedDialog=page.getByRole('dialog');
    await embeddedDialog.getByLabel('Invoice',{exact:true}).selectOption(sale);
    await expect(embeddedDialog.getByRole('spinbutton',{name:'Amount',exact:true})).toHaveValue('74.88');
    await embeddedDialog.getByRole('button',{name:'Cancel',exact:true}).click();
    await page.goto(app+'/#/sales');
    const sales=page.getByTestId('sales-table-panel');
    await expect(sales.getByText('PILOT-101',{exact:true}).filter({visible:true}).first()).toBeVisible();
    await expect(sales.getByText(/Cheques:.*25\.12.*Due:.*74\.88/).filter({visible:true}).first()).toBeVisible();
    const row=sales.getByTestId('premier-ant-table').locator('tbody tr[data-row-key]').first();
    await row.focus();await row.press('Enter');
    const detail=page.getByRole('dialog',{name:'Invoice Details'});
    await expect(detail.getByText(/Cheques:.*25\.12.*Due:.*74\.88/)).toBeVisible();
    await page.keyboard.press('Escape');
    await page.goto(app+'/#/payments');
    const ar=page.getByTestId('payments-ar-aging-panel').getByTestId('premier-ant-table');
    await expect(ar).toContainText('Pilot customer');
    await ar.getByRole('button',{name:'Collect',exact:true}).click();
    const dialog=page.getByRole('dialog');
    await dialog.getByLabel('Invoice',{exact:true}).selectOption(sale);
    // RequiredFieldMarker adds a visual asterisk to the label; use the actual
    // accessible spinbutton name rather than label textContent.
    const amount=dialog.getByRole('spinbutton',{name:'Amount',exact:true});
    await expect(amount).toBeVisible();
    await expect(amount).toHaveAttribute('required','');
    await expect(amount).toHaveValue('74.88');
    expect(await amount.evaluate(input=>(input as HTMLInputElement).validity.stepMismatch)).toBe(false);
    await expect(dialog.getByLabel('Invoice',{exact:true}).locator('option:checked')).toContainText('74.88');
    await amount.fill('100');
    await dialog.getByRole('button',{name:'Collect',exact:true}).click();
    await expect(page.getByText('The amount exceeds this invoice balance. No payment was sent.')).toBeVisible();
    await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
    failChoices=true;
    await ar.getByRole('button',{name:'Collect',exact:true}).click();
    await expect(page.getByText('Invoice verification failed. No payment was sent.')).toBeVisible();
    await expect(dialog.getByRole('button',{name:'Collect',exact:true})).toBeDisabled();
    enabled=false;
    await page.goto(app+'/#/finance');
    await expect(page.getByTestId('incoming-cheque-register')).toBeVisible();
    await expect(page.getByLabel('Receipt customer')).toHaveCount(0);
    await page.goto(app+'/#/sales');
    await expect(page.getByText(/Cheques:.*25\.12.*Due:.*74\.88/).filter({visible:true}).first()).toBeVisible();
    expect(requests.some(r=>r.name.endsWith('_pilot_state'))).toBe(true);
    expect(requests.some(r=>r.name.endsWith('_sale_positions'))).toBe(true);
    expect(requests.some(r=>r.name.endsWith('_collectible_invoices'))).toBe(true);
    expect(writes).toEqual([]);
  }finally{await rm(out,{recursive:true,force:true});}
});
