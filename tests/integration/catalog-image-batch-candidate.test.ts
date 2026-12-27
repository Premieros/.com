import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const disposable=Boolean(url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname));
(disposable?describe:describe.skip)('reviewed catalogue image batch native disposable database',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect();});afterAll(async()=>{await db.end();});
 it('requires all three permissions and branch scope, creates reviewed units, never moves stock, and retries without modifying existing records',async()=>{
  const [org,foreignOrg,branch,foreignBranch,user,blockedUser]=Array.from({length:6},()=>randomUUID());
  const tag=randomUUID().slice(0,8),role='ci_img_catalog_'+tag,blockedRole='ci_img_no_view_'+tag;
  await db.query('BEGIN');
  try{
   expect((await db.query("SELECT to_regprocedure('public.create_catalog_image_product_batch(uuid,uuid,jsonb)') IS NOT NULL AS installed")).rows[0].installed).toBe(true);
   await db.query("SELECT set_config('app.register_branch','on',true)");
   await db.query('INSERT INTO public.organizations(id,name,slug,is_active) VALUES($1,$2,$3,true),($4,$5,$6,true)',[org,'CI catalog image','ci-image-'+tag,foreignOrg,'CI foreign','ci-image-foreign-'+tag]);
   await db.query("INSERT INTO public.branches(id,name,is_active,organization_id) VALUES($1,'CI catalogue',true,$2),($3,'CI foreign',true,$4)",[branch,org,foreignBranch,foreignOrg]);
   for(const [id,r,permissions] of [[user,role,['products.view','products.create','products.import']],[blockedUser,blockedRole,['products.create','products.import']]] as const){
    await db.query("INSERT INTO public.roles(role,name_ar,name_en,permissions,scope,is_active) VALUES($1,'CI catalogue','CI catalogue',$2::jsonb,'global',true)",[r,JSON.stringify(permissions)]);
    const email='ci-img-'+id+'@example.invalid';
    await db.query('INSERT INTO auth.users(id,email,created_at,updated_at) VALUES($1,$2,now(),now())',[id,email]);
    await db.query("INSERT INTO public.users(id,email,full_name,username,role,branch_id,is_active) VALUES($1,$2,'CI Catalogue',$3,$4,$5,true)",[id,email,'ci-user-'+id.slice(0,12),r,branch]);
   }
   await db.query("SELECT set_config('app.register_branch','off',true)");
   const code='CI-'+tag+'-A',existing='CI-'+tag+'-B';
   await db.query("INSERT INTO public.products(branch_id,name,sku,sale_price) VALUES($1,'Original', $2,8),($3,'Sibling', $4,99)",[branch,existing,foreignBranch,code]);
   const actor=async(id:string)=>{
    await db.query('RESET ROLE');
    await db.query("SELECT set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
    await db.query('SET LOCAL ROLE authenticated');
   };
   const payload=[{name:'CI Sugar',code,unit:'kg',price:12.5},{name:'Do not rename',code:existing,unit:'box',price:1}];
   const call=(target=branch,items=payload)=>db.query('SELECT public.create_catalog_image_product_batch($1,NULL,$2::jsonb) AS result',[target,JSON.stringify(items)]);
   expect((await db.query("SELECT has_function_privilege('anon','public.create_catalog_image_product_batch(uuid,uuid,jsonb)','execute') allowed")).rows[0].allowed).toBe(false);
   await actor(blockedUser);await db.query('SAVEPOINT blocked_view');
   await expect(call()).rejects.toThrow('CATALOG_IMAGE_NOT_AUTHORIZED');await db.query('ROLLBACK TO SAVEPOINT blocked_view');
   await actor(user);await db.query('SAVEPOINT blocked_branch');
   await expect(call(foreignBranch)).rejects.toThrow('CATALOG_IMAGE_NOT_AUTHORIZED');await db.query('ROLLBACK TO SAVEPOINT blocked_branch');
   await db.query('SAVEPOINT invalid_unit');
   await expect(call(branch,[{...payload[0],unit:'unknown'}])).rejects.toThrow('CATALOG_IMAGE_INVALID_ROW');await db.query('ROLLBACK TO SAVEPOINT invalid_unit');
   const result=(await call()).rows[0].result;expect(result.map((r:{status:string})=>r.status)).toEqual(['added','existing']);
   const productId=result[0].product_id;
   expect((await call()).rows[0].result.map((r:{status:string})=>r.status)).toEqual(['existing','existing']);
   await db.query('RESET ROLE');
   expect((await db.query("SELECT p.name,p.sku,p.sale_price::float8 price,p.cost_price::float8 cost,u.unit_name,u.is_base,u.conversion_factor::float8 factor FROM public.products p JOIN public.product_units u ON u.product_id=p.id WHERE p.id=$1",[productId])).rows).toEqual([{name:'CI Sugar',sku:code,price:12.5,cost:0,unit_name:'kg',is_base:true,factor:1}]);
   expect((await db.query('SELECT name,sale_price::float8 price FROM public.products WHERE branch_id=$1 AND sku=$2',[branch,existing])).rows).toEqual([{name:'Original',price:8}]);
   expect((await db.query('SELECT name,sale_price::float8 price FROM public.products WHERE branch_id=$1 AND sku=$2',[foreignBranch,code])).rows).toEqual([{name:'Sibling',price:99}]);
   expect((await db.query('SELECT count(*)::int n FROM public.inventory_ledger WHERE product_id=$1',[productId])).rows[0].n).toBe(0);
  }finally{await db.query('ROLLBACK');}
 },120000);
});
