import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const connectionString=process.env.SUPABASE_DB_URL;
const local=!!connectionString&&['localhost','127.0.0.1','[::1]'].includes(new URL(connectionString).hostname);
(local?describe:describe.skip)('master data import native branch contracts',()=>{
 const db=new Client({connectionString});
 beforeAll(async()=>{await db.connect();});
 afterAll(async()=>{await db.end();});
 it('matches same identifiers only in the selected branch, verifies native create/update and revocation without financial writes',async()=>{
  const [orgA,orgB,home,target,foreign,manager,homeCategory,targetCategory,homeProduct,targetProduct,homeSupplier,targetSupplier,homeCustomer,targetCustomer,admin]=Array.from({length:15},()=>randomUUID());
  const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
  expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  await q('begin');
  try{
   await q("select set_config('app.register_branch','on',true)");
   await q("insert into public.organizations(id,name,slug) values($1,'CI Import A',$1::uuid::text),($2,'CI Import B',$2::uuid::text)",[orgA,orgB]);
   await q("insert into public.branches(id,organization_id,name,is_active) values($1,$4,'Import Home',true),($2,$4,'Import Target',true),($3,$5,'Import Foreign',true)",[home,target,foreign,orgA,orgB]);
   const email=`ci-import-${manager}@example.invalid`;
   await q('insert into auth.users(id,email) values($1,$2)',[manager,email]);
   await q("insert into public.users(id,email,username,full_name,role,branch_id,is_active) values($1,$2,$1::uuid::text,'CI Manager','branch_manager',$3,true)",[manager,email,home]);
   const adminEmail=`ci-import-admin-${admin}@example.invalid`;
   await q('insert into auth.users(id,email) values($1,$2)',[admin,adminEmail]);
   await q("insert into public.users(id,email,username,full_name,role,branch_id,is_active) values($1,$2,$1::uuid::text,'CI Admin','super_admin',$3,true)",[admin,adminEmail,home]);
   await q("select set_config('app.register_branch','off',true)");
   await q("update public.roles set permissions=permissions||'[\"settings.manage\",\"products.view\",\"products.import\",\"products.create\",\"products.edit\",\"categories.manage\",\"suppliers.manage\",\"customers.manage\"]'::jsonb where role='branch_manager'");
   await q("insert into public.user_branch_access(user_id,branch_id) values($1,$2)",[manager,target]);
   await q("insert into public.categories(id,branch_id,name) values($1,$3,'Same category'),($2,$4,'Same category')",[homeCategory,targetCategory,home,target]);
   await q("insert into public.products(id,branch_id,name,sku,category_id,sale_price) values($1,$3,'Same product','SAME-SKU',$5,10),($2,$4,'Same product','SAME-SKU',$6,20)",[homeProduct,targetProduct,home,target,homeCategory,targetCategory]);
   await q("insert into public.suppliers(id,branch_id,name,phone) values($1,$3,'Same Supplier','1234'),($2,$4,'Same Supplier','1234')",[homeSupplier,targetSupplier,home,target]);
   await q("insert into public.customers(id,branch_id,name,phone,customer_type) values($1,$3,'Same Customer','2345','customer'),($2,$4,'Same Customer','2345','customer')",[homeCustomer,targetCustomer,home,target]);
   const counts=async()=>Object.fromEntries(await Promise.all(['purchases','expenses','inventory_movements','journal_entries'].map(async table=>[table,Number((await q(`select count(*) n from public.${table} where branch_id=$1`,[target])).rows[0].n)])));
   const before=await counts();
   const signIn=async(id=manager)=>{
    await q('reset role');
    await q("select set_config('app.user_id',$1,true),set_config('request.jwt.claim.sub',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
    await q('set local role authenticated');
   };
   await signIn();
   expect((await q("select public.user_may_access_branch($1) t,public.user_may_access_branch($2) f,public.can_permission('products.import') p",[target,foreign])).rows).toEqual([{t:true,f:false,p:true}]);
   expect((await q("select id from public.products where branch_id=$1 and sku='SAME-SKU'",[target])).rows).toEqual([{id:targetProduct}]);
   expect((await q("select id from public.categories where branch_id=$1 and name='Same category'",[target])).rows).toEqual([{id:targetCategory}]);
   expect((await q("update public.products set name='Target edited',category_id=$3 where id=$1 and branch_id=$2 returning id,branch_id",[targetProduct,target,targetCategory])).rows).toEqual([{id:targetProduct,branch_id:target}]);
   expect((await q("update public.products set name='Wrong target' where id=$1 and branch_id=$2 returning id",[homeProduct,target])).rows).toEqual([]);
   for(const [table,id] of [['categories',targetCategory],['suppliers',targetSupplier],['customers',targetCustomer]]){
    expect((await q(`update public.${table} set name='Target edited' where id=$1 and branch_id=$2 returning id,branch_id`,[id,target])).rows).toEqual([{id,branch_id:target}]);
   }
   for(const table of ['categories','suppliers','customers']){
    const inserted=(await q(`insert into public.${table}(name,branch_id) values('New target',$1) returning id,branch_id`,[target])).rows[0];
    expect(inserted.branch_id).toBe(target);expect(inserted.id).toBeTruthy();
   }
   const created=(await q("select public.create_product(p_name:='New target product',p_branch_id:=$1,p_sku:='NEW-SKU',p_category_id:=$2,p_sale_price:=12) result",[target,targetCategory])).rows[0].result;
   expect(created).toMatchObject({success:true,branch_id:target});
   await q('reset role');
   expect((await q("select name from public.products where id=$1",[homeProduct])).rows).toEqual([{name:'Same product'}]);
   expect((await q("select name from public.categories where id=$1",[homeCategory])).rows).toEqual([{name:'Same category'}]);
   expect((await q("select name from public.suppliers where id=$1",[homeSupplier])).rows).toEqual([{name:'Same Supplier'}]);
   expect((await q("select name from public.customers where id=$1",[homeCustomer])).rows).toEqual([{name:'Same Customer'}]);
   expect(await counts()).toEqual(before);
   await q("delete from public.user_branch_access where user_id=$1 and branch_id=$2",[manager,target]);
   await signIn();
   expect((await q('select public.user_may_access_branch($1) ok',[target])).rows).toEqual([{ok:false}]);
   expect((await q("select id from public.products where branch_id=$1",[target])).rows).toEqual([]);
   expect((await q("update public.products set name='Revoked' where id=$1 and branch_id=$2 returning id",[targetProduct,target])).rows).toEqual([]);
   await q('reset role');await q("insert into public.user_branch_access(user_id,branch_id) values($1,$2)",[manager,target]);
   // Revoke through a distinct authenticated platform admin, not the manager's stale JWT.
   await signIn(admin);
   await q("update public.roles set permissions=permissions-'products.edit'-'products.create' where role='branch_manager'");
   await signIn();
   expect((await q("select public.can_permission('products.edit') e,public.can_permission('products.create') c")).rows).toEqual([{e:false,c:false}]);
   expect((await q("update public.products set name='Revoked permission' where id=$1 and branch_id=$2 returning id",[targetProduct,target])).rows).toEqual([]);
   expect((await q("select public.create_product(p_name:='Blocked',p_branch_id:=$1,p_sku:='BLOCKED') result",[target])).rows[0].result).toMatchObject({success:false,error:'PERMISSION_DENIED'});
  }finally{await q('rollback')}
 });
});
