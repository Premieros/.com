import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
(local?it:it.skip)('MCP raw material, mixed invoice and direct menu recipe use the canonical branch workflows exactly once',async()=>{
  const db=new Client({connectionString:url});await db.connect();
  const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
  const [org,otherOrg,branch,other,admin,staff,client,sid,sid2,wh,supplier,foreignRaw]=Array.from({length:12},()=>randomUUID());
  const role='mcp_catalog_ci_'+randomUUID().slice(0,8);
  const permissions=['products.view','products.create','products.edit','raw_materials.view','raw_materials.manage','recipes.view','recipes.manage','purchases.view','purchases.manage'];
  try{
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('BEGIN');
    await q("insert into public.organizations(id,name,slug,business_type) values($1,'Catalog CI',$1::uuid::text,'restaurant'),($2,'Other org',$2::uuid::text,'restaurant')",[org,otherOrg]);
    await q("insert into public.branches(id,name,organization_id,is_active) values($1,'Catalog branch',$3,true),($2,'Other branch',$4,true)",[branch,other,org,otherOrg]);
    await q("insert into public.subscriptions(tenant_id,plan_id,status,trial_ends_at,auto_renew) select $1,id,'trialing',now()+interval '14 days',false from public.plans order by id limit 1",[org]);
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values($1,'موظف','MCP catalog staff',$2::jsonb,'branch',true)",[role,JSON.stringify(permissions)]);
    await q("select set_config('app.register_branch','on',true)");
    for(const [user,r] of [[admin,'super_admin'],[staff,role]]){
      await q("insert into auth.users(id,email) values($1,$2)",[user,user+'@ci.invalid']);
      await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI operator',$3,$4,true)",[user,user+'@ci.invalid',r,branch]);
    }
    await q("select set_config('app.register_branch','off',true)");
    await q('alter table auth.sessions add column if not exists oauth_client_id uuid');
    await q("insert into auth.sessions(id,user_id,oauth_client_id) values($1,$2,$5),($3,$4,$5)",[sid,admin,sid2,staff,client]);
    let dbRole='authenticated';
    const identity=async(user:string,oauth:boolean,session:string=sid)=>{
      dbRole=oauth?'premier_mcp_agent':'authenticated';
      await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('request.jwt.claims',$2,true)",[user,JSON.stringify({sub:user,role:dbRole,session_id:session,...(oauth?{client_id:client}:{})})]);
    };
    const rpc=async(sql:string,args:unknown[]=[])=>{
      await q(`SET LOCAL ROLE ${dbRole}`);
      try { return (await q(sql,args)).rows[0].v; } finally { await q('RESET ROLE'); }
    };
    const manage=(action:string)=>rpc('select public.premier_mcp_connections($1,$2) v',[action,client]);
    const call=(tool:string,target:string|null,args:object={},op:string|null=null)=>rpc('select public.premier_mcp_call($1,$2,$3,$4) v',[tool,target,JSON.stringify(args),op]);
    const read=(tool:string,target:string,args:object={})=>rpc('select public.premier_mcp_query($1,$2,$3) v',[tool,target,JSON.stringify(args)]);
    await identity(admin,false);expect(await manage('enable')).toMatchObject({success:true});
    await identity(admin,true);
    await q('select public.seed_account_mappings($1)',[branch]);
    await q("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI WH',$2,true,true)",[wh,branch]);
    await q("insert into public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) values($1,false,0,false) on conflict(branch_id) do update set tax_enabled=false,tax_rate=0,allow_negative_stock=false",[branch]);
    await q("insert into public.suppliers(id,name,branch_id) values($1,'CI Supplier',$2)",[supplier,branch]);

    const capabilities=await call('branch_capabilities',branch);
    expect(capabilities).toMatchObject({success:true,tools:expect.arrayContaining([
      {tool:'list_measurement_units',write:false},{tool:'list_raw_materials',write:false},{tool:'list_raw_stock',write:false},
      {tool:'get_menu_recipe',write:false},{tool:'get_purchase',write:false},{tool:'create_raw_material',write:true},
      {tool:'create_menu_product',write:true},{tool:'replace_menu_recipe',write:true},{tool:'create_purchase_with_raw_materials',write:true}
    ])});
    const units=await read('list_measurement_units',branch,{search:'GM'});
    expect(units).toMatchObject({success:true,data:expect.arrayContaining([expect.objectContaining({code:'GM',id:expect.any(String)})])});
    const unit=units.data.find((u:{code:string})=>u.code==='GM').id;
    await q("insert into public.raw_materials(id,code,name,unit_id,branch_id) values($1,$1::uuid::text,'Foreign raw',$2,$3)",[foreignRaw,unit,other]);

    const code='CI-RAW-'+randomUUID(),rawArgs={code,name:'CI Flour',unit_id:unit,min_stock:100};
    expect(await call('create_raw_material',branch,{...rawArgs,unit_id:randomUUID()},randomUUID())).toMatchObject({error:'UNIT_NOT_AVAILABLE'});
    expect(await call('create_raw_material',branch,{...rawArgs,quantity:100},randomUUID())).toMatchObject({error:'INVALID_RAW_MATERIAL'});
    const rawOp=randomUUID(),raw=await call('create_raw_material',branch,rawArgs,rawOp);
    expect(raw).toMatchObject({success:true,raw_material_id:expect.any(String)});
    expect(await call('create_raw_material',branch,rawArgs,rawOp)).toMatchObject({success:true,raw_material_id:raw.raw_material_id,replayed:true});
    expect(await call('create_raw_material',branch,rawArgs,randomUUID())).toMatchObject({error:'RAW_MATERIAL_EXISTS'});
    expect(await read('list_raw_materials',branch,{search:code})).toMatchObject({success:true,data:[{id:raw.raw_material_id,unit_id:unit,unit_active:true}]});
    expect(await read('list_raw_materials',other,{search:code})).toMatchObject({success:true,data:[]});
    expect(await read('list_raw_stock',branch,{search:code})).toMatchObject({success:true,data:[{raw_material_id:raw.raw_material_id,quantity:0}]});
    const cat=await call('create_category',branch,{name:'CI menu category'},randomUUID());
    const ready=await call('create_product',branch,{name:'CI ready',sku:'READY-'+randomUUID(),sale_price:30,category_id:cat.category_id},randomUUID());
    const item={raw_material_id:raw.raw_material_id,unit_id:unit,quantity:125,wastage_percent:5};
    const menu={name:'CI menu dish',sku:'MENU-'+randomUUID(),category_id:cat.category_id,sale_price:45,items:[item]};
    expect(await call('create_menu_product',branch,{...menu,items:[{...item,raw_material_id:foreignRaw}]},randomUUID())).toMatchObject({error:'MATERIAL_OR_UNIT_NOT_ALLOWED'});
    expect(await call('create_menu_product',branch,{...menu,items:[item,item]},randomUUID())).toMatchObject({error:'INVALID_RECIPE_QUANTITY_OR_DUPLICATE'});
    expect(await call('create_menu_product',branch,{...menu,category_id:randomUUID()},randomUUID())).toMatchObject({error:'CATEGORY_NOT_ALLOWED'});
    const menuOp=randomUUID(),created=await call('create_menu_product',branch,menu,menuOp);
    expect(created).toMatchObject({success:true,product_id:expect.any(String),recipe_id:expect.any(String),recipe_version:1,items_count:1});
    expect(await call('create_menu_product',branch,menu,menuOp)).toMatchObject({success:true,product_id:created.product_id,replayed:true});
    expect(await call('operation_status',branch,{},menuOp)).toMatchObject({success:true,recipe_id:created.recipe_id});
    const snap=await read('get_menu_recipe',branch,{product_id:created.product_id});
    expect(snap).toMatchObject({success:true,data:{product:{id:created.product_id,product_type:'manufactured'},recipe:{version:1,yield_quantity:1},items:[item]}});
    expect(await read('get_menu_recipe',other,{product_id:created.product_id})).toMatchObject({error:'PRODUCT_NOT_FOUND'});
    const replacement={product_id:created.product_id,expected_updated_at:snap.data.product.updated_at,expected_recipe_version:1,replacement_confirmation:'confirmed',items:[{...item,quantity:140}]};
    expect(await call('replace_menu_recipe',branch,{...replacement,replacement_confirmation:'no'},randomUUID())).toMatchObject({error:'RECIPE_REPLACEMENT_CONFIRMATION_REQUIRED'});
    const editOp=randomUUID(),changed=await call('replace_menu_recipe',branch,replacement,editOp);
    expect(changed).toMatchObject({success:true,recipe_id:created.recipe_id,recipe_version:2});
    expect(await call('replace_menu_recipe',branch,replacement,editOp)).toMatchObject({success:true,replayed:true});
    expect(await call('replace_menu_recipe',branch,replacement,randomUUID())).toMatchObject({error:'COMPOSITION_REFRESH_REQUIRED'});
    expect(await read('get_menu_recipe',branch,{product_id:created.product_id})).toMatchObject({data:{recipe:{version:2},items:[{quantity:140,wastage_percent:5}]}});
    expect((await q('select count(*)::int n from public.products where branch_id=$1 and sku=$2',[branch,menu.sku])).rows[0].n).toBe(1);

    const rawLine={kind:'raw',item_id:raw.raw_material_id,stock_unit_id:unit,unit_name:'كجم',quantity:2,unit_cost:80};
    const readyLine={kind:'product',item_id:ready.product_id,unit_name:'piece',quantity:3,unit_cost:10};
    const purchase={supplier_id:supplier,warehouse_id:wh,payment_method:'credit',expected_total:190,items:[rawLine,readyLine]};
    expect(await call('create_purchase_with_raw_materials',branch,{...purchase,items:[{...rawLine,item_id:foreignRaw}]},randomUUID())).toMatchObject({error:'MATERIAL_OR_UNIT_NOT_ALLOWED'});
    expect(await call('create_purchase_with_raw_materials',branch,{...purchase,items:[{...rawLine,unit_name:'لتر'}]},randomUUID())).toMatchObject({error:'INCOMPATIBLE_PURCHASE_UNIT'});
    expect(await call('create_purchase_with_raw_materials',branch,{...purchase,expected_total:1},randomUUID())).toMatchObject({error:'TOTAL_MISMATCH',current_total:190});
    expect((await q('select count(*)::int n from public.purchases where branch_id=$1',[branch])).rows[0].n).toBe(0);
    const purchaseOp=randomUUID(),posted=await call('create_purchase_with_raw_materials',branch,purchase,purchaseOp);
    expect(posted).toMatchObject({success:true,status:'posted',purchase_id:expect.any(String)});
    expect(await call('create_purchase_with_raw_materials',branch,purchase,purchaseOp)).toMatchObject({success:true,purchase_id:posted.purchase_id,replayed:true});
    expect(await call('operation_status',branch,{},purchaseOp)).toMatchObject({success:true,purchase_id:posted.purchase_id});
    expect(await read('get_purchase',branch,{purchase_id:posted.purchase_id})).toMatchObject({success:true,data:{invoice:{id:posted.purchase_id,total:190,paid_amount:0,buyer_id:admin},items:expect.arrayContaining([
      expect.objectContaining({raw_material_id:raw.raw_material_id,unit_name:'كجم',quantity:2,unit_cost:80,total:160}),
      expect.objectContaining({product_id:ready.product_id,quantity:3,total:30})
    ])}});
    expect(await read('get_purchase',other,{purchase_id:posted.purchase_id})).toMatchObject({error:'PURCHASE_NOT_FOUND'});
    expect(await read('list_raw_stock',branch,{search:code})).toMatchObject({data:[{quantity:2000}]});
    expect((await q('select quantity::numeric q from public.inventory where product_id=$1 and warehouse_id=$2',[ready.product_id,wh])).rows.map(r=>Number(r.q))).toEqual([3]);
    expect((await q('select sum(quantity)::numeric q from public.raw_material_batches where raw_material_id=$1 and warehouse_id=$2',[raw.raw_material_id,wh])).rows.map(r=>Number(r.q))).toEqual([2000]);
    const ledger=(await q('select count(*)::int n,sum(l.debit-l.credit)::numeric balance from public.journal_entries j join public.journal_entry_lines l on j.id=l.journal_entry_id where j.reference_id=$1',[posted.purchase_id])).rows[0];
    expect(ledger.n).toBeGreaterThan(0);expect(Number(ledger.balance)).toBe(0);
    expect((await q('select count(*)::int n from public.purchases where branch_id=$1',[branch])).rows[0].n).toBe(1);
    expect((await q("select count(*)::int n from private.premier_mcp_operations where actor_id=$1 and operation_id=any($2::uuid[])",[admin,[rawOp,menuOp,editOp,purchaseOp]])).rows[0].n).toBe(4);

    // Cash with an explicitly provided discount and tax: same guarded accounting.
    const cashOp=randomUUID(),cashArgs={supplier_id:supplier,warehouse_id:wh,payment_method:'cash',discount_amount:5,tax_amount:10,expected_total:105,items:[{...rawLine,quantity:1,unit_cost:100}]};
    const cash=await call('create_purchase_with_raw_materials',branch,cashArgs,cashOp);
    expect(cash).toMatchObject({success:true,status:'posted',purchase_id:expect.any(String)});
    expect(await call('create_purchase_with_raw_materials',branch,cashArgs,cashOp)).toMatchObject({success:true,replayed:true});
    expect(await read('get_purchase',branch,{purchase_id:cash.purchase_id})).toMatchObject({data:{invoice:{subtotal:100,discount_amount:5,tax_amount:10,total:105,paid_amount:105}}});
    expect(await read('list_raw_stock',branch,{search:code})).toMatchObject({data:[{quantity:3000}]});
    const cashLedger=(await q('select count(*)::int n,sum(l.debit-l.credit)::numeric balance from public.journal_entries j join public.journal_entry_lines l on j.id=l.journal_entry_id where j.reference_id=$1',[cash.purchase_id])).rows[0];
    expect(cashLedger.n).toBeGreaterThan(0);expect(Number(cashLedger.balance)).toBe(0);
    expect((await q("select count(*)::int n from public.raw_material_price_events where raw_material_id=$1 and branch_id=$2",[raw.raw_material_id,branch])).rows[0].n).toBe(2);

    await identity(staff,false,sid2);expect(await manage('enable')).toMatchObject({success:true});
    await identity(staff,true,sid2);
    expect(await read('list_raw_materials',other)).toMatchObject({error:'BRANCH_NOT_ALLOWED'});
    expect(await read('get_menu_recipe',branch,{product_id:created.product_id})).toMatchObject({success:true});
    const staffArgs={...rawArgs,code:'STAFF-'+randomUUID()};
    expect(await call('create_raw_material',branch,staffArgs,randomUUID())).toMatchObject({success:true});
    expect(await call('create_raw_material',other,staffArgs,randomUUID())).toMatchObject({error:'BRANCH_NOT_ALLOWED'});
    await identity(admin,false);
    await q("update public.roles set permissions=permissions-'recipes.manage' where role=$1",[role]);
    await identity(staff,true,sid2);
    expect((await call('context',null)).tools).not.toContain('create_menu_product');
    expect(await call('create_menu_product',branch,{...menu,sku:'NO-'+randomUUID()},randomUUID())).toMatchObject({error:'NOT_ALLOWED'});
    await identity(admin,false);
    await q("update public.roles set permissions=$2::jsonb where role=$1",[role,JSON.stringify(permissions)]);
    await q("insert into public.organization_feature_overrides(organization_id,feature_id,enabled) select $1,id,false from public.features where key='recipes' on conflict(organization_id,feature_id) do update set enabled=false",[org]);
    await identity(staff,true,sid2);
    expect((await call('branch_capabilities',branch)).tools).not.toContainEqual({tool:'create_menu_product',write:true});
    expect(await call('create_menu_product',branch,{...menu,sku:'DISABLED-'+randomUUID()},randomUUID())).toMatchObject({error:'MODULE_UNAVAILABLE'});
    await identity(staff,false,sid2);expect(await manage('disable')).toMatchObject({success:true});
    await identity(staff,true,sid2);expect(await read('list_raw_materials',branch)).toMatchObject({error:'UNAUTHORIZED'});
  }finally{await q('ROLLBACK');await db.end();}
});
