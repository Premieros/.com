import {ALL_PERMISSIONS} from '../../src/lib/permissionDefs';
import {expect,test} from '@playwright/test';

test('mobile WebKit scroll layout: written product list image reviews codes, units and prices, saves only on explicit confirm',async({page})=>{
 test.setTimeout(150_000);
 const project=process.env.VITE_SUPABASE_URL;
 if(project!=='https://premier-browser-fixture.invalid')throw new Error('Isolated fixture required');
 const uid='00000000-0000-4000-8000-000000000451',branch='00000000-0000-4000-8000-000000000452';
 const email='catalog-image@example.test',user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
 const encode=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url'),exp=Math.floor(Date.now()/1000)+3600;
 const session={access_token:[encode({alg:'none',typ:'JWT'}),encode({...user,sub:uid,exp}),'fixture-signature'].join('.'),refresh_token:'catalog-fixture',expires_in:3600,expires_at:exp,token_type:'bearer',user};
 const mutations:unknown[]=[];let unexpectedWrites=0;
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
  if(url.pathname.endsWith('/create_catalog_image_product_batch')){
   mutations.push(request.postDataJSON());
   return json([{code:'001234',status:'added',product_id:'fixture-product'},{code:'b7',status:'existing'}]);
  }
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
 await page.getByTestId('products-tools').click();
 await page.getByRole('button',{name:'استيراد قائمة أصناف من صورة'}).click();
 const parent=page.getByTestId('catalog-image-import');
 await parent.getByRole('button',{name:'قراءة قائمة من صورة'}).click();
 const review=page.getByTestId('catalog-image-review');
 await review.getByLabel('صورة الأصناف').setInputFiles('tests/fixtures/catalog-list-ocr-synthetic.png');
 await review.getByRole('button',{name:'اقرأ الصورة'}).click();
 await expect(review.getByTestId('ocr-review-grid')).toBeVisible({timeout:90_000});
 const first=review.getByTestId('ocr-review-row-0'),second=review.getByTestId('ocr-review-row-1');
 await expect(first.getByLabel('كود الصنف (SKU)')).toHaveValue('001234');
 await expect(first.getByLabel('اسم الصنف')).toHaveValue('sugar');
 await expect(first.getByLabel('الوحدة')).toHaveValue('kg');
 await expect(first.getByLabel('سعر البيع')).toHaveValue('12.50');
 await expect(second.getByLabel('كود الصنف (SKU)')).toHaveValue('b7');
 await expect(second.getByLabel('الوحدة')).toHaveValue('pack');
 await expect(second.getByLabel('سعر البيع')).toHaveValue('30');
 expect(mutations).toHaveLength(0);
 await second.getByLabel('الوحدة').selectOption('');
 const approve=review.getByRole('button',{name:'اعتماد المحدد وإضافته للمسودة فقط'});
 await expect(approve).toBeDisabled();
 await second.getByLabel('الوحدة').selectOption('box');
 await approve.click();await expect(approve).toBeDisabled();
 await page.getByRole('dialog',{name:'مراجعة قائمة الأصناف'}).getByRole('button',{name:'Close'}).click();
 await expect(parent.getByTestId('catalog-image-draft')).toContainText('001234');
 expect(mutations).toHaveLength(0);
 await parent.getByRole('button',{name:'تأكيد إضافة الأصناف'}).click();
 await expect(parent.getByRole('status')).toContainText('تمت الإضافة: 1');
 expect(mutations).toEqual([{p_branch_id:branch,p_category_id:null,p_rows:[{name:'sugar',code:'001234',unit:'kg',price:12.5},{name:'pasta',code:'b7',unit:'box',price:30}]}]);
 expect(unexpectedWrites).toBe(0);
});
