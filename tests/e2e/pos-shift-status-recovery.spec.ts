import { expect, test } from '@playwright/test';
import { ALL_PERMISSIONS } from '../../src/lib/permissionDefs';

const project=process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const id=(i:number)=>`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`;
const branch=id(9901), userId=id(9902), warehouse=id(9903), orderId=id(9904), tableId=id(9905), itemId=id(9906);
const category=id(9907), station=id(9908), secondStation=id(9909);
const lang='en' as const;
test('mobile WebKit scroll layout: POS shift read failure remains unverified and retry restores the current branch',async({page})=>{
  test.setTimeout(90_000);
  if(project!=='https://premier-browser-fixture.invalid')throw new Error('Isolated fixture required');
  const email='mobile-catalog-fixture@example.test';
  const authUser={id:userId,email,role:'authenticated',aud:'authenticated',app_metadata:{},user_metadata:{}};
  const encode=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
  const exp=Math.floor(Date.now()/1000)+3600;
  const session={access_token:[encode({alg:'none',typ:'JWT'}),encode({...authUser,sub:userId,exp}),'mock-mobile-fixture'].join('.'),refresh_token:'fixture-refresh',expires_in:3600,expires_at:exp,token_type:'bearer',user:authUser};
  const products=Array.from({length:18},(_,i)=>({
   id:id(10000+i),name:i===0?'ساندوتش دجاج مشوي مع إضافات خاصة':`صنف تجريبي ${i+1}`,name_en:i===0?'Grilled chicken sandwich with special additions':`Fixture product ${i+1}`,
   barcode:String(100000+i),sku:'SKU-'+i,category_id:category,branch_id:branch,is_active:true,product_type:'ready',sale_price:5.7,
  }));
  const table={id:tableId,name:'Table 10',branch_id:branch,status:'occupied',is_active:true};
  const order={id:orderId,order_number:'POS-00046',branch_id:branch,warehouse_id:warehouse,table_id:tableId,order_type:'dine_in',status:'open',cashier_id:userId,created_at:new Date().toISOString(),subtotal:5.7,total:5.7,discount_amount:0,guest_count:2};
  const item={id:itemId,order_id:orderId,product_id:products[0].id,quantity:1,unit_price:5.7,total:5.7,discount_amount:0,bonus_quantity:0,unit_name:'piece',modifier_option_ids:[]};
  const send={id:id(9910),branch_id:branch,order_id:orderId,order_item_id:itemId,sent_quantity:1,sent_at:new Date().toISOString(),sent_by:userId};
  const categories=[{id:category,branch_id:branch,name:'الوجبات الرئيسية',name_en:'Main meals',kitchen_station_id:station}];
  const writes:string[]=[];
  let verifyShift=false;const shiftReads:unknown[]=[];
  await page.addInitScript(locale=>{localStorage.setItem('pos_lang',locale);localStorage.setItem('pos_lang_preference_locked','1');},lang);
  await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
  await page.route(/^https?:\/\//,async route=>{
   const url=new URL(route.request().url());
   if(['127.0.0.1','localhost'].includes(url.hostname))return route.continue();
   if(url.origin!==project)return route.fulfill({status:403,body:''});
   const json=(value:unknown)=>route.fulfill({json:value});
   if(url.pathname.endsWith('/token'))return json(session);
   if(url.pathname.endsWith('/auth/v1/user'))return json(authUser);
   if(url.pathname.endsWith('/get_login_email'))return json({success:true,email});
   if(url.pathname.endsWith('/record_login_success'))return json({success:true});
   if(/\/(?:process_sale[^/]*|create_order|update_order|send_to_kitchen[^/]*|set_table_status|hold_order|print[^/]*|guard_sale[^/]*)$/.test(url.pathname)||(/\/(?:orders|order_items|sales|dining_tables|products)$/.test(url.pathname)&&!['GET','HEAD'].includes(route.request().method()))){
    writes.push(url.pathname);return route.fulfill({status:403,json:{message:'No business writes in layout fixture'}});
   }
   if(url.pathname.endsWith('/users'))return json([{id:userId,email,full_name:'Mobile fixture operator',role:'owner',branch_id:branch,is_active:true}]);
   if(url.pathname.endsWith('/roles'))return json([{role:'owner',name_ar:'Owner',name_en:'Owner',is_active:true,scope:'global',branch_id:null,permissions:ALL_PERMISSIONS}]);
   if(url.pathname.endsWith('/branches'))return json([{id:branch,name:'Synthetic restaurant branch',is_active:true,organization_id:branch}]);
   if(url.pathname.endsWith('/organizations'))return route.fulfill({status:403,json:{message:'Direct organization read denied'}});
   if(url.pathname.endsWith('/get_branch_business_runtime'))return json({name:'Synthetic restaurant',business_type:'restaurant',business_profile:{}});
   if(url.pathname.endsWith('/get_active_shift')){
    if(page.url().includes('#/pos/')){shiftReads.push(route.request().postDataJSON());if(!verifyShift)return route.fulfill({status:503,json:{message:'Synthetic shift read failed'}});}
    return json({open:true,shift:{id:id(9911),opening_amount:0,expected:0,opened_at:new Date().toISOString()}});
   }
   if(url.pathname.endsWith('/settings'))return json({id:1,currency:'EGP',tax_enabled:false,tax_rate:0,language:lang});
   if(url.pathname.endsWith('/branch_settings'))return json([{branch_id:branch,tax_enabled:false,tax_rate:0,allow_negative_stock:true}]);
   if(url.pathname.endsWith('/warehouses'))return json([{id:warehouse,branch_id:branch,name:'Synthetic warehouse',is_active:true,is_default:true}]);
   if(url.pathname.endsWith('/authorize_pos_order_access')){
    expect(route.request().postDataJSON()).toEqual({p_order_id:orderId});return json({success:true,branch_id:branch,order_id:orderId,cashier_id:userId});
   }
   if(url.pathname.endsWith('/orders')&&url.searchParams.get('id')===`eq.${orderId}`)return json([{...order,items:[{...item,product:products[0]}],table}]);
   if(url.pathname.endsWith('/orders'))return json([order]);
   if(url.pathname.endsWith('/order_items'))return json([item]);
   if(url.pathname.endsWith('/order_kitchen_sends'))return json([send]);
   if(url.pathname.endsWith('/get_pos_order_operator_labels'))return json([{order_id:orderId,cashier_id:userId,operator_name:'Mobile fixture operator'}]);
   if(url.pathname.endsWith('/dining_tables'))return json([table]);
   if(url.pathname.endsWith('/categories'))return json(categories);
   if(url.pathname.endsWith('/products'))return json(url.searchParams.get('branch_id')==='eq.'+branch?products:[]);
   if(url.pathname.endsWith('/get_my_kitchen_stations'))return json([
    {id:station,code:'kit',branch_id:branch,name_ar:'المطبخ',name_en:'Kitchen',is_active:true},
    {id:secondStation,code:'bar',branch_id:branch,name_ar:'المشروبات',name_en:'Drinks',is_active:true},
   ]);
   if(url.pathname.endsWith('/v_current_stock_position'))return json(products.map(p=>({item_type:'product',item_id:p.id,quantity:7})));
   if(url.pathname.endsWith('/get_pos_cart_product_availability'))return json(products.map(p=>({product_id:p.id,available_quantity:7})));
   return json([]);
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto('/#/login');
  await page.locator('#login-username').fill('mobile-catalog-fixture');
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  await page.goto('/#/pos/'+orderId);
  const header=page.getByTestId('pos-top-action-bar'),grid=page.getByTestId('pos-product-grid');
  await expect(header.getByText('#POS-00046',{exact:true})).toBeVisible();
  await expect(header).toContainText('Table 10');
  await expect(header.getByTestId('pos-action-pay')).toBeVisible();
  await expect(header.getByTestId('pos-action-send-kitchen')).toBeVisible();
  await expect(grid.locator('[data-testid^="pos-product-card-"]')).toHaveCount(products.length);
  await expect(page.getByTestId('pos-station-'+station)).toBeVisible();
  const error=page.getByTestId('pos-shift-status-error');
  await expect(error).toBeVisible();
  await expect(error).toContainText('No open or closed shift has been confirmed.');
  await expect(page.getByText('Checking the shift before adding items…',{exact:true})).toHaveCount(0);
  const product=grid.getByTestId('pos-product-card-'+products[0].id).locator('button[data-pos-editable-media]').first();
  await expect(product).toBeDisabled();
  expect(shiftReads.length).toBeGreaterThan(0);
  expect(shiftReads.every(row=>JSON.stringify(row)===JSON.stringify({p_branch_id:branch}))).toBe(true);
  const before=shiftReads.length;verifyShift=true;
  await error.getByRole('button',{name:'Retry shift check',exact:true}).click();
  await expect(error).toBeHidden();
  await expect(product).toBeEnabled();
  expect(shiftReads.length).toBeGreaterThan(before);
  const shiftButton=page.getByTestId('pos-shift-button');
  const heading=page.getByRole('heading',{name:'Day & Shift Closing Management',exact:true});
  await shiftButton.click();
  await expect(heading).toBeVisible();
  const cash=page.locator('input[type="number"][placeholder="0.00"]');
  await cash.fill('123');
  await expect(cash).toHaveValue('123');
  await heading.locator('../..').getByRole('button',{name:'Close',exact:true}).click();
  await expect(heading).toBeHidden();
  await shiftButton.click();
  await expect(heading).toBeVisible();
  await expect(cash).toHaveValue('');
  await heading.locator('../..').getByRole('button',{name:'Close',exact:true}).click();
  await expect(heading).toBeHidden();
  expect(writes).toEqual([]);
});
