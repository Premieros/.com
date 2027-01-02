import {ALL_PERMISSIONS} from '../../src/lib/permissionDefs';
import {expect,test} from '@playwright/test';

for(const viewport of [{width:390,height:844},{width:1440,height:900}])test(`${viewport.width===390?'mobile WebKit scroll layout: ':''}manual multi-product use from Arabic catalogue at ${viewport.width}px`,async({page})=>{
 await page.setViewportSize(viewport);
 test.setTimeout(150_000);
 const project=process.env.VITE_SUPABASE_URL;
 if(project!=='https://premier-browser-fixture.invalid')throw new Error('Isolated fixture required');
 const uid='00000000-0000-4000-8000-000000000451',branch='00000000-0000-4000-8000-000000000452';
 const cat='00000000-0000-4000-8000-000000000453',cat2='00000000-0000-4000-8000-000000000454';
 const email='catalog-image@example.test',user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
 const encode=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url'),exp=Math.floor(Date.now()/1000)+3600;
 const session={access_token:[encode({alg:'none',typ:'JWT'}),encode({...user,sub:uid,exp}),'fixture-signature'].join('.'),refresh_token:'catalog-fixture',expires_in:3600,expires_at:exp,token_type:'bearer',user};
 const mutations:Record<string,unknown>[]=[];let unexpectedWrites=0,guardActive=false;
 await page.addInitScript(branchId=>{
  localStorage.setItem('pos_lang','ar');localStorage.setItem('pos_lang_preference_locked','1');
  localStorage.setItem('premier_active_branch',branchId);
  localStorage.setItem('premier_branch_scope_v1',JSON.stringify({mode:'selected',selectedIds:[branchId]}));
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
  if(url.pathname.endsWith('/get_pos_barcode_guard_state'))return json({branch_id:branch,enabled:guardActive});
  if(url.pathname.endsWith('/create_manual_product_batch')){
   const payload=request.postDataJSON();mutations.push(payload);
   if(mutations.length===1)return route.fulfill({status:504,json:{message:'synthetic uncertain response'}});
   return json({success:true,request_id:payload.p_request_id,rows:[{product_id:'fixture-1',barcode:'001234'},{product_id:'fixture-2',barcode:'1234567890123'},{product_id:'fixture-3',barcode:'001235'}]});
  }
  if(url.pathname.endsWith('/categories'))return json([{id:cat,branch_id:branch,name:'مشروبات'},{id:cat2,branch_id:branch,name:'بقالة'}]);
  if(/\/(products|product_units|raw_material_inventory|rpc\/.*(?:create|apply|approve|submit|save))$/.test(url.pathname)&&!['GET','HEAD'].includes(request.method())){unexpectedWrites++;return route.abort();}
  if(url.pathname.endsWith('/users'))return json([{id:uid,email,full_name:'Catalog Fixture',role:'owner',is_active:true,branch_id:branch,username:'catalog-fixture'}]);
  if(url.pathname.endsWith('/roles'))return json([{role:'owner',name_ar:'مدير تجريبي',name_en:'Fixture owner',scope:'global',permissions:ALL_PERMISSIONS,is_active:true}]);
  if(url.pathname.endsWith('/branches'))return json([{id:branch,name:'فرع تجريبي',is_active:true,organization_id:branch}]);
  if(url.pathname.endsWith('/organizations')||url.pathname.endsWith('/rpc/get_branch_business_runtime'))return json({id:branch,name:'Fixture restaurant',business_type:'restaurant',business_profile:{}});
  if(url.pathname.endsWith('/subscription_status'))return json({expired:false});
  if(url.pathname.endsWith('/settings'))return json({id:1,currency:'EGP',language:'ar',theme:'light'});
  return json([]);
 });
 await page.goto('/#/login');
 await page.locator('#login-username').fill('catalog-fixture');await page.locator('#login-pin').fill('1234');
 await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();await expect(page).toHaveURL(/#\/dashboard$/);
 await page.goto('/#/products');
 await page.getByTestId('products-add-batch').click();
 const popup=page.getByTestId('manual-product-batch');
 await expect(popup).toBeVisible();
 await expect(popup.getByTestId('barcode-guard-control')).toContainText('حماية الباركود غير مفعّلة');
 await expect(popup.getByRole('button',{name:'حفظ كل الأصناف'})).toBeDisabled();
 await expect(popup.getByRole('button',{name:'مراجعة الأكواد'})).toHaveCount(0);
 expect(mutations).toHaveLength(0);guardActive=true;await popup.getByRole('button',{name:'تحقق من الحالة'}).click();await expect(popup.getByTestId('barcode-guard-control')).toHaveCount(0);
 const rows=[{name:'مياه',price:'5.70',category:cat,barcode:'001234'},{name:'لبن',price:'12.50',category:cat2,barcode:''},{name:'عصير',price:'9',category:cat,barcode:'001235'}];
 for(let i=0;i<rows.length;i++){
  const el=popup.getByTestId(`manual-product-row-${i}`),r=rows[i];
  await el.getByLabel('اسم الصنف').fill(r.name);await el.getByLabel('سعر البيع').fill(r.price);await el.getByLabel('الباركود').fill(r.barcode);
  if(i!==1)await el.getByLabel('التصنيف').selectOption(r.category);
 }
 const save=popup.getByRole('button',{name:'حفظ كل الأصناف'});await expect(save).toBeDisabled();expect(mutations).toHaveLength(0);
 const second=popup.getByTestId('manual-product-row-1');await second.getByLabel('التصنيف').selectOption(cat2);
 await second.getByLabel('الباركود').fill('001234');await expect(save).toBeDisabled();await second.getByLabel('الباركود').fill('');await expect(save).toBeEnabled();
 const geometry=await page.getByTestId('modal-panel').evaluate(el=>({w:el.scrollWidth,c:el.clientWidth}));expect(geometry.w).toBeLessThanOrEqual(geometry.c+1);
 await save.click();await expect(popup.getByText('النتيجة غير مؤكدة.',{exact:false})).toBeVisible();expect(mutations.length).toBeGreaterThanOrEqual(1);
 await page.reload();await page.getByTestId('products-add-batch').click();
 await expect(popup.getByTestId('manual-product-row-1').getByLabel('اسم الصنف')).toHaveValue('لبن');
 await popup.getByRole('button',{name:'تحقق من المحاولة'}).click();await expect(popup.getByRole('status')).toContainText('تم حفظ 3');
 expect(mutations[mutations.length-1]).toEqual(mutations[0]);expect(mutations[0]).toEqual({p_branch_id:branch,p_request_id:expect.any(String),p_rows:[{name:'مياه',price:5.7,category_id:cat,barcode:'001234'},{name:'لبن',price:12.5,category_id:cat2,barcode:null},{name:'عصير',price:9,category_id:cat,barcode:'001235'}]});
 await expect(popup.getByTestId('manual-product-row-1').getByLabel('الباركود')).toHaveValue('1234567890123');expect(unexpectedWrites).toBe(0);
});
