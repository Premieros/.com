import {ALL_PERMISSIONS} from '../../src/lib/permissionDefs';
import {expect,test} from '@playwright/test';
import {formatCurrency} from '../../src/lib/format';

test('mobile WebKit scroll layout: Treasury saved day report opens a readable in-app preview on mobile even when browser popups are blocked',async({page})=>{
 test.setTimeout(150_000);
 const project=process.env.VITE_SUPABASE_URL;
 if(project!=='https://premier-browser-fixture.invalid')throw new Error('Isolated fixture required');
 const uid='00000000-0000-4000-8000-000000000421',branch='00000000-0000-4000-8000-000000000422';
 const email='treasury-report@example.test',day='2026-12-20';
 const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
 const encode=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url'),exp=Math.floor(Date.now()/1000)+3600;
 const session={access_token:[encode({alg:'none',typ:'JWT'}),encode({...user,sub:uid,exp}),'fixture-signature'].join('.'),refresh_token:'treasury-fixture',expires_in:3600,expires_at:exp,token_type:'bearer',user};
 const close={daily_close_id:'00000000-0000-4000-8000-000000000423',business_date:day,closed_at:day+'T22:00:00Z',movement_until:day+'T22:00:00Z',is_latest:true,
 cash_sales:123.45,bank_sales:0,credit_sales:0,net_sales:123.45,expenses:10,cash_purchases:5,cash_balance_after_close:108.45,bank_balance_after_close:0,total_balance_after_close:108.45,
 cash_movement_after_close:0,bank_movement_after_close:0,total_movement_after_close:0,cash_balance_after_movement:108.45,bank_balance_after_movement:0,total_balance_after_movement:108.45,movement_details:[]};
 const report={success:true,branch_id:branch,branch_name:'فرع تقرير الخزنة التجريبي',business_date:day,daily_close_status:'closed',snapshot:true,
 historical_reconciled:false,business_day_mode:'fixed_time',window_start:day+'T00:00:00Z',window_end:day+'T22:00:00Z',gross_sales:123.45,net_sales:123.45,
 cash_sales:123.45,expenses:10,cash_purchases:5,net_after_expenses:113.45,net_after_expenses_and_cash_purchases:108.45,cash_expenses:10,cash_after_outflows:108.45,
 invoice_count:1,shift_count:1,payment_methods:[],shifts:[],sales_details:[],expense_details:[],cash_purchase_details:[],users:[]};
 const requested:unknown[]=[];let writes=0;let fundingReads=0;let rawCostFailure=false;
 await page.addInitScript(branchId=>{
  localStorage.setItem('pos_lang','ar');localStorage.setItem('pos_lang_preference_locked','1');
  localStorage.setItem('premier_active_branch',branchId);localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[branchId]}));
  const fixture=window as Window & {popupAttempts?:number};
  fixture.popupAttempts=0;
  window.open=()=>{fixture.popupAttempts=(fixture.popupAttempts||0)+1;return null;};
 },branch);
 await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
 await page.route(/^https?:\/\//,async route=>{
  const request=route.request(),url=new URL(request.url());
  if(['127.0.0.1','localhost'].includes(url.hostname))return route.continue();
  if(url.origin!==project)return route.abort();
  const json=(data:unknown)=>route.fulfill({json:data});
  if(url.pathname.endsWith('/token'))return json(session);
  if(url.pathname.endsWith('/auth/v1/user'))return json(user);
  if(url.pathname.endsWith('/get_login_email'))return json({success:true,email});
  if(url.pathname.endsWith('/record_login_success'))return json({success:true});
  if(/\/(?:rpc\/process_treasury_.*|treasury_transactions)$/.test(url.pathname)&&!['GET','HEAD'].includes(request.method())){writes++;return route.abort();}
  if(url.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Treasury Fixture',role:'owner',is_active:true,branch_id:branch,username:'treasury-fixture'}]);
  if(url.pathname.endsWith('/roles'))return json([{role:'owner',name_ar:'مدير تجريبي',name_en:'Fixture owner',scope:'global',permissions:ALL_PERMISSIONS,is_active:true}]);
  if(url.pathname.endsWith('/branches'))return json([{id:branch,name:'فرع تقرير الخزنة التجريبي',is_active:true,organization_id:branch}]);
  if(url.pathname.endsWith('/organizations')||url.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({id:branch,name:'Fixture restaurant',business_type:'restaurant',business_profile:{}});
  if(url.pathname.endsWith('/subscription_status'))return json({expired:false});
  if(url.pathname.endsWith('/settings'))return json({id:1,currency:'EGP',language:'ar',theme:'light'});
  if(url.pathname.endsWith('/get_accessible_treasury_accounts'))return json([{id:'00000000-0000-4000-8000-000000000424',branch_id:branch,scope:'branch',account_type:'cash',kind:'cash',balance:108.45,account_name:'Cash fixture'}]);
  if(url.pathname.endsWith('/get_branch_treasury_day_close_reconciliation'))return json({success:true,rows:[close]});
  if(url.pathname.endsWith('/get_day_closing_report')){requested.push(request.postDataJSON());await new Promise(resolve=>setTimeout(resolve,150));return json(report);}
  if(url.pathname.endsWith('/get_raw_consumption_cost_breakdown'))return rawCostFailure
    ? route.fulfill({status:503,json:{message:'Synthetic supplemental raw cost unavailable',code:'57014'}}) : json([]);
  if(url.pathname.endsWith('/treasury_transactions')&&url.searchParams.get('transaction_type')==='eq.deposit'){
    fundingReads++;
    expect(request.method()).toBe('GET');
    expect(url.searchParams.get('branch_id')).toBe('eq.'+branch);
    expect(url.searchParams.getAll('created_at')).toEqual(['gte.'+day+'T00:00:00Z','lt.'+day+'T22:00:00Z']);
    return json([{id:'deposit-fixture',branch_id:branch,transaction_type:'deposit',reference_number:'TREASURY-FIXTURE-1',amount:18546.8,created_at:day+'T17:20:00Z'}]);
  }
  return json([]);
 });
 await page.goto('/#/login');
 await page.locator('#login-username').fill('treasury-fixture');await page.locator('#login-pin').fill('1234');
 await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();await expect(page).toHaveURL(/#\/dashboard$/);
 await page.setViewportSize({width:390,height:844});
 await page.goto('/#/treasury');
 const panel=page.getByTestId('treasury-day-close-reconciliation-panel');
 await expect(panel).toContainText(day);
 const button=panel.getByRole('button',{name:'تقرير اليوم',exact:true});
 await expect(button).toHaveCount(1);await expect(button).toBeVisible();await button.click();
 await expect.poll(()=>requested).toEqual([{p_branch_id:branch,p_day:day}]);
 const dialog=page.getByRole('dialog',{name:'معاينة تقرير الإغلاق'});
 await expect(dialog).toBeVisible();
 const frame=dialog.locator('iframe');
 await expect(frame).toHaveAttribute('sandbox','allow-same-origin allow-modals');
 await expect(frame).toHaveAttribute('srcdoc',/نسخة إغلاق ثابتة/);
 await expect(frame).not.toHaveAttribute('srcdoc',/onload="window.print/);
 const content=dialog.frameLocator('iframe').locator('body');
 await expect(content).toContainText('فرع تقرير الخزنة التجريبي');
 await expect(content).toContainText(day);
 await expect(content).toContainText('عملة العرض من إعدادات الفرع الحالية: EGP');
 await expect(content).toContainText('عملة الإغلاق وقت التسجيل غير متاحة');
 const funding=dialog.frameLocator('iframe').locator('[data-day-treasury-funding="available"]');
 await expect(funding).toContainText('TREASURY-FIXTURE-1');
 await expect(funding).toContainText('18546.8');
 await expect(funding).toContainText('ليست مبيعات أو إيرادات أو رصيد درج الوردية');
 const operatingCash=content.getByRole('row').filter({hasText:'صافي الكاش التشغيلي (قبل تمويل الخزينة)'});
 await expect(operatingCash).toHaveCount(1);
 await expect(operatingCash).toContainText(formatCurrency(108.45,'EGP','ar'));
 expect(fundingReads).toBe(1);
 await expect(dialog.getByRole('button',{name:'طباعة'})).toBeVisible();
 const closeButton=dialog.getByRole('button',{name:'إغلاق'});
 await expect(closeButton).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await closeButton.click();await expect(dialog).toBeHidden();
 // The optional current-cost request can fail without suppressing the fixed
 // saved-day report or the separately recorded deposit on its real button.
 rawCostFailure=true;
 await button.click();
 await expect(dialog).toBeVisible();
 await expect(content).toContainText(day);
 await expect(operatingCash).toHaveCount(1);
 await expect(operatingCash).toContainText(formatCurrency(108.45,'EGP','ar'));
 await expect(funding).toContainText('TREASURY-FIXTURE-1');
 await expect(funding).toContainText('18546.8');
 const unavailable=dialog.frameLocator('iframe').locator('[data-day-raw-cost="unavailable"]');
 await expect(unavailable).toContainText('عرض تكلفة صرف الخامات الحالي غير متاح');
 await expect(unavailable.locator('table')).toHaveCount(0);
 await closeButton.click();await expect(dialog).toBeHidden();
 expect(requested).toEqual([{p_branch_id:branch,p_day:day},{p_branch_id:branch,p_day:day}]);
 expect(fundingReads).toBe(2);
 expect(await page.evaluate(()=>(window as Window & {popupAttempts?:number}).popupAttempts)).toBe(0);
 expect(writes).toBe(0);
});
