import { expect, test } from '@playwright/test';
import { ALL_PERMISSIONS } from '../../src/lib/permissionDefs';

const project=process.env.VITE_SUPABASE_URL || 'https://premier-browser-fixture.invalid';
const id=(i:number)=>`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`;
const foreignBranch=id(9999), secondOrderId=id(9998);
const branch=id(9901), userId=id(9902), warehouse=id(9903), orderId=id(9904), tableId=id(9905), itemId=id(9906);
const category=id(9907), station=id(9908), secondStation=id(9909);
for(const scenario of ['delayed','failed','stale','empty','foreign'] as const){
 const lang='en' as const;
 test(`mobile WebKit scroll layout: saved workspace, ${scenario}: no apparent empty order`,async({page})=>{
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
  let releaseRead!:()=>void;const pendingRead=new Promise<void>(resolve=>{releaseRead=resolve;});
  let recoveryAllowed=false, firstReadFinished=false;
  let workspaceReadCount=0;const orderReadStarted=()=>workspaceReadCount>0;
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
    const requested=route.request().postDataJSON().p_order_id;expect([orderId,secondOrderId]).toContain(requested);return json({success:true,branch_id:branch,order_id:requested,cashier_id:userId});
   }
   if(url.pathname.endsWith('/orders')&&[`eq.${orderId}`,`eq.${secondOrderId}`].includes(url.searchParams.get('id')||'')&&url.searchParams.get('select')?.includes('items:order_items')){
    workspaceReadCount++;const readNumber=workspaceReadCount;if(readNumber===1)await pendingRead;
    if(scenario==='failed'&&!recoveryAllowed)return route.fulfill({status:503,json:{message:'Synthetic order read failed'}});
    const second=url.searchParams.get('id')===`eq.${secondOrderId}`;
    const payload=[{...order,id:second?secondOrderId:orderId,order_number:second?'POS-SECOND':order.order_number,branch_id:scenario==='foreign'&&!recoveryAllowed?foreignBranch:branch,items:scenario==='empty'?[]:[{...item,order_id:second?secondOrderId:orderId,quantity:second?2:1,product:products[0]}],table}];
    if(scenario==='stale'&&readNumber===1){try{return await json(payload);}catch{/* The old navigation may abort its own request. */return;}finally{firstReadFinished=true;}}
    return json(payload);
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

  await page.setViewportSize(scenario==='delayed'?{width:1440,height:900}:{width:390,height:844});
  await page.goto('/#/login');
  await page.locator('#login-username').fill('mobile-catalog-fixture');
  await page.locator('#login-pin').fill('1234');
  await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
  await expect(page).toHaveURL(/#\/dashboard$/);
  await page.goto('/#/pos/'+orderId);
  const header=page.getByTestId('pos-top-action-bar');
  await expect.poll(orderReadStarted).toBe(true);
  try {
   await expect(header).toBeVisible();
   // The old workspace advertised a new order with zero items during this read.
   await expect(header.getByTestId('pos-order-loading')).toBeVisible();
   await expect(header).not.toContainText('0 items');
   await expect(header).not.toContainText('New Order');
   await expect(page.getByTestId('pos-product-grid')).toBeHidden();
   if(scenario==='stale'){
    await page.getByRole('button',{name:'Back to orders'}).click();
    await expect(page).toHaveURL(/#\/pos$/);
    await page.goto('/#/pos/'+secondOrderId);
    await expect.poll(()=>workspaceReadCount,{timeout:15_000}).toBeGreaterThanOrEqual(2);
    await expect(header.getByText('#POS-SECOND',{exact:true})).toBeVisible();
    await expect(header).toContainText('2 items');
   }
  } finally { releaseRead(); }
  if(scenario==='stale')await expect.poll(()=>firstReadFinished,{timeout:10_000}).toBe(true);
  if(scenario==='failed'||scenario==='foreign'){
   // A persistent failure (including automatic GET retries) or mismatched scope must not become a writable empty cart.
   await expect(page.getByTestId('pos-order-load-error')).toBeVisible({timeout:45_000});
   await expect(header).not.toContainText('0 items');
   await expect(page.getByTestId('pos-product-grid')).toBeHidden();
   recoveryAllowed=true;
   await page.getByRole('button',{name:/Retry.*order|Retry/i}).click();
  }
  await expect(header.getByText(scenario==='stale'?'#POS-SECOND':'#POS-00046',{exact:true})).toBeVisible();
  await expect(header).toContainText('Table 10');
  await expect(header).toContainText(scenario==='empty'?'0 items':scenario==='stale'?'2 items':'1 items');
  expect(writes).toEqual([]);
 });
}
