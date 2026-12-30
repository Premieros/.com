import { expect, test, type Page } from '@playwright/test';

const project=process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const uid='00000000-0000-4000-8000-000000000091';
const branch='00000000-0000-4000-8000-000000000092';
const shift='00000000-0000-4000-8000-000000000093';
const longName='كاشير'+ 'طويلةجداً'.repeat(12);
const opened='2026-12-30T07:00:00Z',closed='2026-12-30T10:00:00Z';

async function fixture(page:Page) {
  const encode=(x:object)=>Buffer.from(JSON.stringify(x)).toString('base64url');
  const email='shift-width-fixture@example.test';
  const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
  const exp=Math.floor(Date.now()/1000)+3600;
  const session={access_token:[encode({alg:'none',typ:'JWT'}),encode({...user,sub:uid,exp}),'mock-shift-signature'].join('.'),
    refresh_token:'mock-shift-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
  const writes:string[]=[];
  await page.addInitScript(()=>{
    localStorage.setItem('pos_lang','en');localStorage.setItem('pos_lang_preference_locked','1');
  });
  await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>{ws.onMessage(()=>{});});
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(['127.0.0.1','localhost'].includes(url.hostname))return route.continue();
    const json=(value:unknown)=>route.fulfill({json:value});
    if(url.origin!==project)return route.fulfill({status:200,contentType:route.request().resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
    if(url.pathname.endsWith('/token'))return json(session);
    if(url.pathname.endsWith('/auth/v1/user'))return json(user);
    if(url.pathname.endsWith('/get_login_email'))return json({success:true,email});
    if(url.pathname.endsWith('/record_login_success'))return json({success:true});
    if(url.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Shift fixture',role:'super_admin',is_active:true,branch_id:branch,username:'shift-width-fixture'}]);
    if(url.pathname.endsWith('/branches'))return json([{id:branch,name:'Shift Width Fixture',is_active:true}]);
    if(url.pathname.endsWith('/shifts'))return route.fulfill({headers:{'content-range':'0-0/1'},json:[{id:shift,branch_id:branch,cashier_id:uid,opened_at:opened,closed_at:closed,opening_amount:10,expected_amount:123.45,actual_amount:123.45,difference:0,status:'closed',notes:null,created_at:opened}]});
    if(url.pathname.endsWith('/get_shift_closing_report'))return json({success:true,branch_id:branch,branch_name:'Shift Width Fixture',cashier_name:longName,
      opened_at:opened,closed_at:closed,opening_amount:10,expected_cash:123.45,actual_cash:123.45,difference:0,invoice_count:1,gross_sales:113.45,net_sales:113.45,net_revenue:113.45,
      payment_methods:[{method:'cash',count:1,total:113.45}]});
    if(/(?:print_reserve|print_transition|enqueue.*print|close_shift)/.test(url.pathname))writes.push(url.pathname);
    return json([]);
  });
  await page.goto('/#/login');
  await page.locator('#login-username').fill('shift-width-fixture');
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  await page.getByTestId('app-header').waitFor({state:'visible'});
  await page.goto('/#/shifts');
  await page.getByRole('button',{name:'Print Thermal Z-Report',exact:true}).click();
  const overlay=page.getByRole('dialog',{name:'Closing report preview'});
  await expect(overlay).toBeVisible();
  const iframe=overlay.locator('iframe');
  const frame=iframe.contentFrame();
  await expect(frame.locator('.receipt')).toContainText('Shift Width Fixture');
  await expect(frame.locator('.receipt')).toContainText(longName);
  await expect(frame.locator('.receipt')).toContainText('123.45');
  return {overlay,frame,writes};
}

test('mobile WebKit scroll layout: Z thermal printable area stays inside 58/80mm and explicit mobile print targets the report',async({page})=>{
  await page.setViewportSize({width:320,height:720});
  const {overlay,frame,writes}=await fixture(page);
  const receipt=frame.locator('.receipt');
  const browser=await receipt.evaluate(el=>({width:el.getBoundingClientRect().width,viewport:el.ownerDocument.documentElement.clientWidth,scroll:el.scrollWidth,client:el.clientWidth}));
  expect(browser.width).toBeLessThanOrEqual(browser.viewport+1);
  expect(browser.scroll).toBeLessThanOrEqual(browser.client+1);
  for(const width of [58,80]){
    const geometry=await receipt.evaluate((el,paper)=>{
      const doc=el.ownerDocument;
      doc.getElementById('fixture-native-width')?.remove();
      // Exact relevant rules applied by F2 v2.3.1 portable/core.cjs documentHtml.
      const style=doc.createElement('style');style.id='fixture-native-width';
      style.textContent='html,body{margin:0!important;width:'+paper+'mm!important;max-width:'+paper+'mm!important;min-width:0!important}.receipt{max-width:'+(paper===58?48:72)+'mm!important;margin-inline:auto!important}*,*:before,*:after{box-sizing:border-box}img,svg,table{max-width:100%!important}';
      doc.head.append(style);
      const rect=el.getBoundingClientRect();
      const rows=[...el.querySelectorAll('.justify-between')].map(row=>({scroll:row.scrollWidth,client:row.clientWidth}));
      return {width:rect.width,scroll:el.scrollWidth,client:el.clientWidth,rows};
    },width);
    expect(geometry.width).toBeLessThanOrEqual((width===58?48:72)*96/25.4+1);
    expect(geometry.scroll).toBeLessThanOrEqual(geometry.client+1);
    for(const row of geometry.rows)expect(row.scroll).toBeLessThanOrEqual(row.client+1);
  }
  await receipt.evaluate(el=>{
    const win=el.ownerDocument.defaultView!;
    const trace:string[]=[];
    win.focus=()=>{trace.push('focus');};
    win.print=()=>{trace.push('print');el.setAttribute('data-fixture-print',trace.join(','));};
  });
  await overlay.getByRole('button',{name:'Print',exact:true}).click();
  await expect(receipt).toHaveAttribute('data-fixture-print','focus,print');
  await expect(overlay.getByRole('button',{name:'Print',exact:true})).toBeDisabled();
  expect(writes).toEqual([]);
});