import {expect,test} from '@playwright/test';
import {ALL_PERMISSIONS} from '../../src/lib/permissionDefs';

const project=process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const branch='00000000-0000-4000-8000-000000009002';
const userId='00000000-0000-4000-8000-000000009001';
const warehouse='00000000-0000-4000-8000-000000009003';
const category='00000000-0000-4000-8000-000000009004';

test('mobile WebKit scroll layout: branch catalogue suggestions stay local and never add cart items',async({page})=>{
 const email='catalog-display-fixture@example.test';
 const user={id:userId,email,role:'authenticated',aud:'authenticated',app_metadata:{},user_metadata:{}};
 const encode=(value:object)=>Buffer.from(JSON.stringify(value)).toString('base64url');
 const exp=Math.floor(Date.now()/1000)+3600;
 const session={access_token:[encode({alg:'none',typ:'JWT'}),encode({...user,sub:userId,exp}),'mock-catalog-signature'].join('.'),refresh_token:'mock-catalog-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user};
 const products=[
  {id:'rice-exact',name:'أَرُزّ بسمتى',name_en:'Basmati rice',barcode:'001234',sku:'RICE-01',category_id:category},
  {id:'rice-premium',name:'أرز بسمتي فاخر',name_en:'Premium basmati rice',barcode:'0001234',sku:'RICE-02',category_id:category},
  {id:'water',name:'مياه',name_en:'Water',barcode:'123456',sku:'WATER',category_id:null}
 ].map(p=>({...p,branch_id:branch,is_active:true,product_type:'ready',sale_price:10}));
 const reads:string[]=[];const writes:string[]=[];
 await page.addInitScript(()=>{localStorage.setItem('pos_lang','en');localStorage.setItem('pos_lang_preference_locked','1');});
 await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
 await page.route(/^https?:\/\//,async route=>{
  const url=new URL(route.request().url());
  if(url.origin==='http://127.0.0.1:4173')return route.continue();
  if(url.origin!==project)return route.fulfill({status:403,body:''});
  const json=(value:unknown)=>route.fulfill({json:value});
  if(url.pathname.endsWith('/token'))return json(session);
  if(url.pathname.endsWith('/auth/v1/user'))return json(user);
  if(url.pathname.endsWith('/get_login_email'))return json({success:true,email});
  if(url.pathname.endsWith('/record_login_success'))return json({success:true});
  if(url.pathname.endsWith('/users'))return json([{id:userId,email,full_name:'Catalog fixture',role:'owner',branch_id:branch,is_active:true}]);
  if(url.pathname.endsWith('/roles'))return json([{role:'owner',name_ar:'Owner',name_en:'Owner',is_active:true,scope:'global',branch_id:null,permissions:ALL_PERMISSIONS}]);
  if(url.pathname.endsWith('/branches'))return json([{id:branch,name:'Synthetic branch',is_active:true,organization_id:branch}]);
  if(url.pathname.endsWith('/organizations'))return route.fulfill({status:403,json:{message:'Direct organization read denied'}});
  if(url.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({name:'Synthetic retail',business_type:'retail',business_profile:{}});
  if(url.pathname.endsWith('/get_active_shift'))return json({open:true,shift:{id:'00000000-0000-4000-8000-000000009099',opening_amount:0,expected:0,opened_at:new Date().toISOString()}});
  if(url.pathname.endsWith('/warehouses'))return json([{id:warehouse,branch_id:branch,name:'Synthetic warehouse',is_active:true}]);
  if(url.pathname.endsWith('/categories'))return json([{id:category,branch_id:branch,name:'أرز',name_en:'Rice'}]);
  if(url.pathname.endsWith('/products')){
   if(route.request().method()!=='GET'){writes.push(url.pathname);return route.fulfill({status:403,json:{message:'Writes forbidden'}});}
   reads.push(url.searchParams.get('branch_id')||'');
   return json(url.searchParams.get('branch_id')==='eq.'+branch?products:[]);
  }
  if(url.pathname.endsWith('/v_current_stock_position'))return json(products.map(p=>({item_type:'product',item_id:p.id,quantity:7})));
  if(/\/(?:process_sale[^/]*|create_order|update_order|send_to_kitchen|guard_sale[^/]*)$/.test(url.pathname)||(/\/(?:orders|order_items|sales)$/.test(url.pathname)&&route.request().method()!=='GET')){
   writes.push(url.pathname);return route.fulfill({status:403,json:{message:'No business writes permitted'}});
  }
  return json([]);
 });
 await page.setViewportSize({width:1440,height:900});
 await page.goto('/#/login');
 await page.locator('#login-username').fill('catalog-display-fixture');
 await page.locator('#login-pin').fill('1234');
 await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
 await expect(page).toHaveURL(/#\/dashboard$/);
 await page.goto('/#/pos');
 await expect(page.getByTestId('pos-business-sale-header')).toBeVisible();
 const grid=page.getByTestId('pos-product-grid');
 await expect(grid.getByTestId('pos-product-card-water')).toBeVisible();
 const categories=page.getByTestId('pos-category-strip').filter({visible:true});
 await categories.getByRole('button',{name:/Rice/}).click();
 await expect(grid.getByTestId('pos-product-card-water')).toHaveCount(0);
 await categories.getByRole('button',{name:/All/}).click();
 await expect(grid.getByTestId('pos-product-card-water')).toBeVisible();
 const input=()=>page.getByRole('textbox',{name:'Search or scan barcode'}).filter({visible:true});
 await input().fill('ارز بسمتي');
 await expect(grid.getByTestId('pos-product-card-rice-exact')).toBeVisible();
 await expect(grid.getByTestId('pos-product-card-rice-premium')).toBeVisible();
 await expect(grid.getByTestId('pos-product-card-water')).toHaveCount(0);
 await page.setViewportSize({width:390,height:844});
 await input().fill('rice premium');
 await expect(page.getByTestId('support-floating-button')).toHaveCount(0);
 await page.getByRole('button',{name:'More',exact:true}).click();
 await page.getByTestId('pos-customer-support').click();
 await expect(page.getByTestId('support-chat-panel')).toBeVisible();
 await expect(page.getByTestId('pos-more-menu')).toHaveCount(0);
 await page.getByRole('button',{name:'Close customer support'}).click();
 await expect(page).toHaveURL(/#\/pos$/);
 await expect(input()).toHaveValue('rice premium');

 await expect(grid.getByTestId('pos-product-card-rice-premium')).toBeVisible();
 await expect(grid.getByTestId('pos-product-card-rice-exact')).toHaveCount(0);
 await input().fill('٠٠١٢٣٤');
 await expect(grid.locator('[data-testid^=pos-product-card-]').first()).toHaveAttribute('data-testid','pos-product-card-rice-exact');
 await expect(grid.getByTestId('pos-product-card-rice-premium')).toBeVisible();
 await expect(grid.getByTestId('pos-product-card-water')).toHaveCount(0);
 expect(reads.length).toBeGreaterThan(0);expect(reads.every(v=>v==='eq.'+branch)).toBe(true);
 expect(writes).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
