import { expect, test } from '@playwright/test';
import { ALL_PERMISSIONS } from '../../src/lib/permissionDefs';

const project=process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const id=(i:number)=>`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`;
const branch=id(9901), userId=id(9902), warehouse=id(9903), orderId=id(9904), tableId=id(9905), itemId=id(9906);
const category=id(9907), station=id(9908), secondStation=id(9909);
for(const lang of ['ar','en'] as const){
 test(`mobile WebKit scroll layout: compact saved restaurant order and catalog, ${lang}`,async({page},info)=>{
  test.setTimeout(90_000);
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
   if(url.pathname.endsWith('/get_active_shift'))return json({open:true,shift:{id:id(9911),opening_amount:0,expected:0,opened_at:new Date().toISOString()}});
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
  const header=page.getByTestId('pos-top-action-bar'),grid=page.getByTestId('pos-product-grid'),scroll=page.getByTestId('pos-catalog-scroll');
  await expect(header.getByText('#POS-00046',{exact:true})).toBeVisible();
  await expect(header).toContainText('Table 10');
  await expect(header.getByTestId('pos-action-pay')).toBeVisible();
  await expect(header.getByTestId('pos-action-send-kitchen')).toBeVisible();
  await expect(grid.locator('[data-testid^="pos-product-card-"]')).toHaveCount(products.length);
  await expect(page.getByTestId('pos-station-'+station)).toBeVisible();
  const measurements:Array<{width:number;height:number;catalogRatio:number;cardHeight:number}>=[];
  for(const {width,height} of [{width:320,height:700},{width:375,height:812},{width:390,height:844},{width:430,height:932},{width:844,height:390}]){
   await page.setViewportSize({width,height});
   const dock=page.getByTestId('pos-mobile-command-dock'),workspace=page.getByTestId('pos-main-workspace');
   await expect(dock).toBeVisible();
   await expect(header.getByTestId('pos-mobile-order-details-toggle')).toHaveAttribute('aria-expanded','false');
   await expect(header.getByTestId('pos-top-action-customer')).toBeHidden();
   await expect(header.getByTestId('pos-action-print')).toBeHidden();
   await expect(header.getByTestId('pos-action-hold')).toBeHidden();
   await expect(header.getByTestId('pos-top-action-merge-transfer')).toBeHidden();
   for(const action of ['pos-action-pay','pos-action-send-kitchen','pos-mobile-order-details-toggle']){
    const box=await header.getByTestId(action).boundingBox();expect(box).not.toBeNull();expect(box!.height).toBeGreaterThanOrEqual(43);expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(width+1);
   }
   await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
   expect(await header.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);
   const [ws,sc,db,first]=await Promise.all([workspace.boundingBox(),scroll.boundingBox(),dock.boundingBox(),grid.getByTestId('pos-product-card-'+products[0].id).boundingBox()]);
   expect(ws&&sc&&db&&first).toBeTruthy();
   expect(sc!.y+sc!.height).toBeLessThanOrEqual(db!.y+1);
   const ratio=sc!.height/ws!.height;
   expect(ratio).toBeGreaterThanOrEqual(height>500?0.63:0.58);
   expect(first!.height).toBeLessThanOrEqual(190);
   const card=grid.getByTestId('pos-product-card-'+products[0].id);
   const label=card.getByText(lang==='ar'?products[0].name:products[0].name_en,{exact:true});
   await expect(label).toBeVisible();
   expect(await label.evaluate(node=>node.scrollHeight-node.clientHeight)).toBeLessThanOrEqual(1);
   const fallback=card.locator('[data-product-image-fallback="true"]');
   await expect(fallback).toBeVisible();
   await expect(fallback.locator('> span')).toBeHidden();
   const categoryLabel=card.locator('div:last-child > p:nth-child(2)');
   await expect(categoryLabel).toHaveText(lang==='ar'?categories[0].name:categories[0].name_en);
   expect(await categoryLabel.evaluate(node=>node.scrollHeight-node.clientHeight)).toBeLessThanOrEqual(1);
   const upload=card.getByTestId('product-image-upload-'+products[0].id).locator('..');
   const adjust=card.getByTestId('product-image-adjust-'+products[0].id);
   const [mediaBox,uploadBox,adjustBox]=await Promise.all([fallback.boundingBox(),upload.boundingBox(),adjust.boundingBox()]);
   expect(mediaBox&&uploadBox&&adjustBox).toBeTruthy();
   expect(mediaBox!.height).toBeGreaterThanOrEqual(44);expect(mediaBox!.height).toBeLessThanOrEqual(53);
   for(const box of [uploadBox!,adjustBox!]){
    expect(box.height).toBeGreaterThanOrEqual(43);expect(box.width).toBeGreaterThanOrEqual(43);
    expect(box.y).toBeGreaterThanOrEqual(mediaBox!.y-1);expect(box.y+box.height).toBeLessThanOrEqual(mediaBox!.y+mediaBox!.height+1);
   }
   expect(Math.min(uploadBox!.x+uploadBox!.width,adjustBox!.x+adjustBox!.width)-Math.max(uploadBox!.x,adjustBox!.x)).toBeLessThanOrEqual(1);
   const add=card.getByRole('button',{name:lang==='ar'?'إضافة':'Add',exact:true});
   const addBox=await add.boundingBox();expect(addBox!.width).toBeGreaterThanOrEqual(43);expect(addBox!.height).toBeGreaterThanOrEqual(43);
   await expect(page.getByTestId('pos-station-'+station)).toBeVisible();
   measurements.push({width,height,catalogRatio:ratio,cardHeight:first!.height});
   await page.screenshot({path:info.outputPath(`compact-pos-${lang}-${width}x${height}.png`),animations:'disabled'});
   await scroll.evaluate(node=>{node.scrollTop=node.scrollHeight;});
   expect(await scroll.evaluate(node=>node.scrollTop)).toBeGreaterThan(0);
   await scroll.evaluate(node=>{node.scrollTop=0;});
  }
  console.log('mobile catalog measurements',JSON.stringify(measurements));
  await header.getByTestId('pos-mobile-order-details-toggle').click();
  await expect(header.getByTestId('pos-mobile-order-details-toggle')).toHaveAttribute('aria-expanded','true');
  for(const action of ['pos-top-action-customer','pos-top-action-merge-transfer','pos-action-print','pos-action-hold']){
   const button=header.getByTestId(action);await button.scrollIntoViewIfNeeded();await expect(button).toBeVisible();
  }
  await expect(header.getByText('Mobile fixture operator',{exact:true})).toBeVisible();
  const expandedCatalog=await scroll.boundingBox(), expandedDock=await page.getByTestId('pos-mobile-command-dock').boundingBox();
  expect(expandedCatalog&&expandedDock).toBeTruthy();
  expect(expandedCatalog!.height).toBeGreaterThanOrEqual(44);
  expect(expandedCatalog!.y+expandedCatalog!.height).toBeLessThanOrEqual(expandedDock!.y+1);
  await header.getByTestId('pos-mobile-order-details-toggle').click();
  await expect(header.getByTestId('pos-action-print')).toBeHidden();
  await page.getByTestId('pos-station-'+station).click();
  await expect(page.getByTestId('pos-station-back')).toBeVisible();
  await page.getByTestId('pos-station-category-'+category).click();
  await expect(grid.locator('[data-testid^="pos-product-card-"]')).toHaveCount(products.length);
  await page.getByTestId('pos-station-back').click();
  await expect(page.getByTestId('pos-station-'+station)).toBeVisible();
  await page.setViewportSize({width:1440,height:900});
  await expect(header.getByTestId('pos-mobile-order-details-toggle')).toBeHidden();
  for(const action of ['pos-top-action-customer','pos-top-action-merge-transfer','pos-action-print','pos-action-hold','pos-action-send-kitchen','pos-action-pay'])await expect(header.getByTestId(action)).toBeVisible();
  expect(writes).toEqual([]);
 });
}
