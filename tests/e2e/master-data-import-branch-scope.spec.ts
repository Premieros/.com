import { expect, test, type Page } from '@playwright/test';
import { ALL_PERMISSIONS } from '../../src/lib/permissionDefs';

const project=process.env.VITE_SUPABASE_URL||'https://hvqlkapynjfjikqithvd.supabase.co';
const uid='00000000-0000-4000-8000-000000008801';
const home='00000000-0000-4000-8000-000000008802';
const target='00000000-0000-4000-8000-000000008803';
const foreign='00000000-0000-4000-8000-000000008804';
const org='00000000-0000-4000-8000-000000008805';
const rows={
 products:[{id:'p-home',branch_id:home,name:'Same product',sku:'SAME-SKU',barcode:'111',product_units:[{unit_name:'Piece',is_base:true}]},{id:'p-target',branch_id:target,name:'Same product',sku:'SAME-SKU',barcode:'111',product_units:[{unit_name:'Piece',is_base:true}]}],
 categories:[{id:'c-home',branch_id:home,name:'Same category'},{id:'c-target',branch_id:target,name:'Same category'}],
 suppliers:[{id:'s-home',branch_id:home,name:'Same Supplier',phone:'1234'},{id:'s-target',branch_id:target,name:'Same Supplier',phone:'1234'}],
 customers:[{id:'u-home',branch_id:home,name:'Same Customer',phone:'2345',customer_type:'customer',employee_user_id:null},{id:'u-target',branch_id:target,name:'Same Customer',phone:'2345',customer_type:'customer',employee_user_id:null}],
 warehouses:[{id:'w-home',branch_id:home,name:'Same Warehouse'},{id:'w-target',branch_id:target,name:'Same Warehouse'}],
};
type Entity=keyof typeof rows;
type Write={entity:string;id:string|null;branch:string|null;body:Record<string,unknown>;method:string};
async function fixture(page:Page,initialDeniedPermission?:string){
 const email='master-data-fixture@example.test';
 const user={id:uid,email,aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
 const encode=(x:object)=>Buffer.from(JSON.stringify(x)).toString('base64url');
 const exp=Math.floor(Date.now()/1000)+3600;
 const session={access_token:[encode({alg:'none',typ:'JWT'}),encode({...user,sub:uid,exp}),'mock-master-signature'].join('.'),refresh_token:'mock-master-refresh',expires_at:exp,expires_in:3600,token_type:'bearer',user};
 const writes:Write[]=[];const reads:Array<{entity:string;branch:string|null}>=[];
 let revoked=false,denied=initialDeniedPermission,noRow=false,changedMatch=false;
 const branches=[{id:home,name:'Primary Branch',is_active:true,organization_id:org},{id:target,name:'Explicit Target',is_active:true,organization_id:org}];
 await page.addInitScript(()=>{localStorage.setItem('pos_lang','en');localStorage.setItem('pos_lang_preference_locked','1');localStorage.setItem('pos_theme','light');localStorage.setItem('pos_theme_preference_locked','1');});
 await page.routeWebSocket(/\/realtime\/v1\/websocket/,ws=>ws.onMessage(()=>{}));
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(['127.0.0.1','localhost'].includes(url.hostname))return route.continue();
  const json=(value:unknown)=>route.fulfill({json:value});
  if(url.origin!==project)return route.fulfill({status:200,contentType:route.request().resourceType()==='stylesheet'?'text/css':'application/javascript',body:''});
  const name=url.pathname.split('/').pop()||'';
  const method=route.request().method();
  if(name==='token')return json(session);
  if(url.pathname.endsWith('/auth/v1/user'))return json(user);
  if(name==='get_login_email')return json({success:true,email});
  if(name==='record_login_success')return json({success:true});
  if(name==='users')return json([{id:uid,email,full_name:'Import Fixture',role:'owner',is_active:true,branch_id:home,username:'fixture-owner'}]);
  if(name==='roles')return json([{role:'owner',name_ar:'owner',name_en:'owner',scope:'global',branch_id:null,is_active:true,permissions:ALL_PERMISSIONS.filter(p=>p!==initialDeniedPermission)}]);
  if(name==='branches'){
    const allowed=branches.filter(row=>!revoked||row.id!==target);
    const id=url.searchParams.get('id');
    return json(id?allowed.find(row=>id==='eq.'+row.id)||null:allowed);
  }
  if(name==='get_branch_business_runtime'||name==='organizations')return json({name:'Synthetic restaurant',business_type:'restaurant',business_profile:{}});
  if(name==='subscription_status')return json({expired:false});
  if(name==='settings')return json({id:1,currency:'EGP',tax_rate:14,tax_enabled:true,language:'en',theme:'light'});
  if(name==='branch_settings')return json([]);
  if(name==='can_permission')return json(route.request().postDataJSON().p_permission!==denied);
  if(name==='user_may_access_branch'){
    const id=route.request().postDataJSON().p_branch_id;
    return json(id===home||(id===target&&!revoked));
  }
  if(name==='create_product'){
    const body=route.request().postDataJSON();
    writes.push({entity:name,id:null,branch:body.p_branch_id,body,method});
    return json({success:true,product_id:'p-created',branch_id:body.p_branch_id});
  }
  if(Object.prototype.hasOwnProperty.call(rows,name)&&['GET','HEAD'].includes(method)){
    const entity=name as Entity;
    const branch=url.searchParams.get('branch_id');
    if(url.searchParams.get('select')?.startsWith('id,branch_id,name'))reads.push({entity,branch});
    const matching=rows[entity].filter(row=>!branch||branch==='eq.'+row.branch_id);
    return json(changedMatch&&entity==='products'?matching.map(row=>row.branch_id===target?{...row,id:'p-replaced'}:row):matching);
  }
  if(url.pathname.includes('/rest/v1/')&&!url.pathname.includes('/rpc/')&&!['GET','HEAD'].includes(method)){
    const body=route.request().postDataJSON() as Record<string,unknown>;
    const branch=url.searchParams.get('branch_id')||String(body.branch_id||'');
    const id=url.searchParams.get('id');
    writes.push({entity:name,id,branch,body,method});
    if(name==='audit_log')return json({});
    if(noRow&&method==='PATCH')return json(null);
    return json({id:id?.replace('eq.','')||'created',branch_id:branch.replace('eq.','')});
  }
  return json([]);
 });
 await page.goto('/#/login');
 await page.locator('#login-username').fill('fixture-owner');
 await page.locator('#login-pin').fill('1234');
 await page.locator('form').getByRole('button',{name:/دخول|Sign in/i}).click();
 await expect(page).toHaveURL(/#\/dashboard$/);
 await page.goto('/#/import-export');
 await expect(page.getByTestId('import-export-center')).toBeVisible();
 reads.length=0;writes.length=0;
 return {reads,writes,revoke(){revoked=true},deny(permission:string){denied=permission},denyRow(){noRow=true},replaceMatch(){changedMatch=true}};
}
async function prepare(page:Page,entity:string,csv:string,branch=target,expectValid=true){
 if(entity!=='Products')await page.getByRole('heading',{name:entity,exact:true}).click();
 const selector=page.locator('#master-import-target');
 await expect(selector.locator('option')).toHaveCount(3);
 await selector.selectOption(branch);
 const next=page.getByRole('button',{name:'Continue to Template & Upload'});
 await expect(next).toBeEnabled();
 await next.click();
 await expect(selector).toBeDisabled();
 await page.locator('input[type=file]').setInputFiles({name:'fixture.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
 const execute=page.getByRole('button',{name:/Import Matching Records/});
 await expect(execute).toBeVisible();
 if(expectValid)await expect(execute).toBeEnabled({timeout:5000});
 return execute;
}
for(const scenario of [
 {entity:'Products',table:'products',id:'p-target',csv:'sku,name,price,category\nSAME-SKU,Updated target,12,Same category',category:'c-target'},
 {entity:'Categories',table:'categories',id:'c-target',csv:'name,name_en\nSame category,Target category'},
 {entity:'Suppliers',table:'suppliers',id:'s-target',csv:'name,phone,email\nSame Supplier,1234,target@example.test'},
 {entity:'Customers',table:'customers',id:'u-target',csv:'name,phone,email\nSame Customer,2345,target@example.test'},
]){
 test(`wizard imports ${scenario.entity} only to explicit allowed branch even with same identifiers in another branch`,async({page})=>{
   const {reads,writes}=await fixture(page);
   const execute=await prepare(page,scenario.entity,scenario.csv);
   await expect(execute).toContainText('1 of 1');
   await execute.click();
   await expect(page.getByText('Successfully imported 1 records!',{exact:true})).toBeVisible();
   const operations=writes.filter(w=>w.entity!=='audit_log');
   expect(operations).toHaveLength(1);
   expect(operations[0]).toMatchObject({entity:scenario.table,id:'eq.'+scenario.id,branch:'eq.'+target,method:'PATCH'});
   expect(operations[0].body.branch_id).toBeUndefined();
   if(scenario.category)expect(operations[0].body.category_id).toBe(scenario.category);
   // Master data catalog and warehouse reads never search other branches.
   expect(reads.filter(r=>r.branch!==null).every(r=>r.branch==='eq.'+target)).toBeTruthy();
   expect(reads.some(r=>r.entity==='warehouses'&&r.branch==='eq.'+target)).toBeTruthy();
   expect(writes.every(w=>['products','categories','suppliers','customers','audit_log'].includes(w.entity))).toBeTruthy();
 });
}
test('wizard rejects a branch revoked after preview without writing any record',async({page})=>{
 const {writes,revoke}=await fixture(page);
 const execute=await prepare(page,'Products','sku,name,price\nSAME-SKU,Updated target,12');
 revoke();await execute.click();
 await expect(page.getByText('Branch inaccessible or access was revoked',{exact:true}).first()).toBeVisible();
 expect(writes).toHaveLength(0);
});
test('wizard rejects permission revoked after preview without writing any record',async({page})=>{
 const {writes,deny}=await fixture(page);
 const execute=await prepare(page,'Products','sku,name,price\nSAME-SKU,Updated target,12');
 deny('products.edit');await execute.click();
 await expect(page.getByText(/You do not have permission to import or edit these records/).first()).toBeVisible();
 expect(writes).toHaveLength(0);
});
test('wizard does not count a zero-row update as imported',async({page})=>{
 const {writes,denyRow}=await fixture(page);
 const execute=await prepare(page,'Products','sku,name,price\nSAME-SKU,Updated target,12');
 denyRow();await execute.click();
 await expect(page.getByText(/Import completed with 1 errors/)).toBeVisible();
 expect(writes.filter(w=>w.entity==='products')).toHaveLength(1);
 await expect(page.getByText('Successfully imported 1 records!',{exact:true})).toHaveCount(0);
});
test('wizard refuses a stale catalog match and an injected unauthorized branch',async({page})=>{
 const {writes,replaceMatch}=await fixture(page);
 const selector=page.locator('#master-import-target');
 await expect(selector.locator(`option[value="${foreign}"]`)).toHaveCount(0);
 await selector.evaluate((element,id)=>{const option=document.createElement('option');option.value=id;option.text='Injected';element.appendChild(option);},foreign);
 await selector.selectOption(foreign);
 await expect(page.getByText('Branch inaccessible or access was revoked',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Continue to Template & Upload'})).toBeDisabled();
 await selector.evaluate((element,id)=>{element.querySelector(`option[value="${id}"]`)?.remove();},foreign);
 const execute=await prepare(page,'Products','sku,name,price\nSAME-SKU,Updated target,12');
 replaceMatch();await execute.click();
 await expect(page.getByText(/Matching data changed since preview/).first()).toBeVisible();
 expect(writes).toHaveLength(0);
});

test('wizard new master records carry the explicit branch and never write financial tables',async({page})=>{
 const {writes}=await fixture(page);
 const execute=await prepare(page,'Suppliers','name,phone\nNew Supplier,7890');
 await execute.click();
 await expect(page.getByText('Successfully imported 1 records!',{exact:true})).toBeVisible();
 expect(writes.filter(w=>w.entity!=='audit_log')).toEqual([expect.objectContaining({entity:'suppliers',branch:target,method:'POST',body:expect.objectContaining({name:'New Supplier',branch_id:target})})]);
});
test('wizard product creation uses the native branch-aware RPC',async({page})=>{
 const {writes}=await fixture(page);
 const execute=await prepare(page,'Products','sku,name,price,category\nNEW-SKU,New Product,10,Same category');
 await execute.click();
 await expect(page.getByText('Successfully imported 1 records!',{exact:true})).toBeVisible();
 expect(writes.filter(w=>w.entity!=='audit_log')).toEqual([expect.objectContaining({entity:'create_product',branch:target,body:expect.objectContaining({p_sku:'NEW-SKU',p_branch_id:target,p_category_id:'c-target'})})]);
});
test('wizard blocks a user without entity management permission before file selection',async({page})=>{
 const {writes}=await fixture(page,'suppliers.manage');
 await page.getByRole('heading',{name:'Suppliers',exact:true}).click();
 await page.locator('#master-import-target').selectOption(target);
 await expect(page.getByText('You do not have permission to import this entity',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Continue to Template & Upload'})).toBeDisabled();
 expect(writes).toHaveLength(0);
});

test('wizard flags unsupported product tax field and never silently drops it',async({page})=>{
 const {writes}=await fixture(page);
 const execute=await prepare(page,'Products','sku,name,price,tax_rate\nSAME-SKU,Target,12,15',target,false);
 await expect(execute).toBeDisabled();
 await expect(page.getByText(/Tax rate is controlled by system settings/).first()).toBeVisible();
 expect(writes).toHaveLength(0);
});
