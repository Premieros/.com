import { randomUUID as u } from 'node:crypto';
import { Client } from 'pg';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
(local?describe:describe.skip)('Synthetic pilot operational acceptance',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect();expect((await db.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);});
 afterAll(async()=>{await db.end();});
 const q=(sql:string,p:unknown[]=[])=>db.query(sql,p);
 const rpc=async(sql:string,p:unknown[]=[]) => (await q(sql,p)).rows[0].result;
 const actor=async(id:string)=>q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('app.register_branch','off',true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
 it.each(['restaurant','retail'])('records one %s cashier sale, stock deduction, and balanced tender',async(kind)=>{
  const org=u(),branch=u(),wh=u(),admin=u(),cashier=u(),product=u(),shift=u(),raw=u(),unit=u(),tag=u().slice(0,8),barcode='123'+tag;
  await q('BEGIN');try{
   await q("insert into public.organizations(id,name,slug,business_type) values($1,'CI pilot',$2,$3)",[org,'ci-pilot-'+tag,kind]);
   await q("insert into public.branches(id,name,is_active,organization_id) values($1,'CI pilot branch',true,$2)",[branch,org]);
   for(const [id,role] of [[admin,'super_admin'],[cashier,'cashier']]){
    const email=id+'@ci.invalid';await q('insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())',[id,email]);
    await q("select set_config('app.register_branch','on',true)");
    await q('insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,$3,$4,$5,true)',[id,email,'CI '+role,role,branch]);
   }
   await actor(admin);
   await q("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI stock',$2,true,true)",[wh,branch]);
   await q('insert into public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) values($1,false,0,false) on conflict(branch_id) do update set tax_enabled=false,tax_rate=0,allow_negative_stock=false',[branch]);
   await q('select public.seed_account_mappings($1)',[branch]);
   await q("insert into public.products(id,name,sku,barcode,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,'CI item',$2,$3,5,20,20,true,'ready',$4)",[product,'SKU-'+tag,barcode,branch]);
   if(kind==='restaurant'){
    await q("insert into public.measurement_units(id,code,name,symbol,is_active) values($1,$2,'CI Piece','pc',true)",[unit,'CIU-'+tag]);
    await q("insert into public.raw_materials(id,code,name,unit_id,default_cost,is_active,branch_id) values($1,$2,'CI ingredient',$3,5,true,$4)",[raw,'CIR-'+tag,unit,branch]);
    const recipe=(await q("insert into public.recipes(product_id,branch_id,name,yield_quantity,is_active) values($1,$2,'CI recipe',1,true) returning id",[product,branch])).rows[0].id;
    await q("insert into public.recipe_items(recipe_id,raw_material_id,quantity,wastage_percent) values($1,$2,1,0)",[recipe,raw]);
   }
   const itemKey=kind==='restaurant'?'raw_material_id':'product_id';
   const purchase=await rpc("select public.process_purchase($1,null,$2,$3,25,0,0,25,25,'cash','completed','CI seed',jsonb_build_array(jsonb_build_object('"+itemKey+"',$4::text,'quantity',5,'unit_cost',5,'unit_name','piece','batch_number',$5::text))) result",['PUR-'+tag,branch,wh,kind==='restaurant'?raw:product,'B-'+tag]);expect(purchase).toMatchObject({success:true});
   await q("insert into public.shifts(id,branch_id,cashier_id,status,opening_amount) values($1,$2,$3,'open',0)",[shift,branch,cashier]);
   let order:string|null=null,table:string|null=null;
   if(kind==='restaurant'){
    table=(await q("insert into public.dining_tables(branch_id,name,status) values($1,'CI table','occupied') returning id",[branch])).rows[0].id;
    order=(await q("insert into public.orders(order_number,branch_id,order_type,status,cashier_id,subtotal,total,table_id) values($1,$2,'dine_in','open',$3,20,20,$4) returning id",['ORDER-'+tag,branch,cashier,table])).rows[0].id;
    await q('insert into public.order_items(order_id,product_id,quantity,unit_price,total) values($1,$2,1,20,20)',[order,product]);
   }
   await actor(cashier);await q('SET LOCAL ROLE authenticated');
   expect((await q("select public.can_permission('pos.payment.take') permitted,public.is_pos_admin() admin")).rows[0]).toEqual({permitted:true,admin:false});
   let items:unknown=[{product_id:product,quantity:1,unit_name:'piece',discount_amount:0,modifier_option_ids:[]}];
   if(order){
    expect(await rpc('select public.send_to_kitchen($1,null::uuid) result',[order])).toMatchObject({success:true,sent:[expect.objectContaining({quantity:1})]});
    expect(await rpc('select public.send_to_kitchen($1,null::uuid) result',[order])).toMatchObject({success:true,sent:[]});
    const preview=await rpc('select public.get_order_settlement_preview($1) result',[order]);expect(preview).toMatchObject({success:true,total:20});items=preview.items;
   }else{expect((await q('select id from public.products where branch_id=$1 and barcode=$2 and is_active',[branch,barcode])).rows).toEqual([{id:product}]);}
   const paySql="select public.process_sale_idempotent($1,$2,$3,$4,null,null,20,0,'amount',0,0,20,20,'cash','completed',$5::jsonb,$6,$7,$8,$9,1) result";
   const params=['sale:'+u(),'BILL-'+tag,branch,wh,JSON.stringify(items),shift,order?'dine_in':'takeaway',table,order];
   const sale=await rpc(paySql,params);expect(sale,JSON.stringify(sale)).toMatchObject({success:true,sale_id:expect.any(String)});
   expect(await rpc(paySql,params)).toMatchObject({success:true,idempotent_replay:true,sale_id:sale.sale_id});
   await q('RESET ROLE');
   expect((await q('select id,cashier_id,source_order_id from public.sales where branch_id=$1',[branch])).rows).toEqual([{id:sale.sale_id,cashier_id:cashier,source_order_id:order}]);
   expect(Number((await q('select sum(quantity) qty from public.sale_items where sale_id=$1',[sale.sale_id])).rows[0].qty)).toBe(1);
   if(order){
    expect(Number((await q('select sum(quantity) qty from public.raw_material_batches where branch_id=$1 and warehouse_id=$2 and raw_material_id=$3',[branch,wh,raw])).rows[0].qty)).toBe(4);
    expect((await q('select count(*)::int n from public.order_kitchen_inventory_events where order_id=$1',[order])).rows[0].n).toBe(1);
   }else{
    expect(Number((await q('select sum(quantity) qty from public.inventory where warehouse_id=$1 and product_id=$2',[wh,product])).rows[0].qty)).toBe(4);
   }
   const gl=(await q("select count(distinct j.id)::int entries,coalesce(sum(l.debit-l.credit),0) delta,coalesce(sum(l.debit-l.credit) filter(where l.account_id=public.resolve_account_key($1,'cash')),0) cash from public.journal_entries j join public.journal_entry_lines l on l.journal_entry_id=j.id where j.branch_id=$1 and j.reference_type='sale' and j.reference_id=$2",[branch,sale.sale_id])).rows[0];
   expect(gl.entries).toBe(1);expect(Number(gl.delta)).toBeCloseTo(0,5);expect(Number(gl.cash)).toBeCloseTo(20,5);
   const ops=(await q("select count(*)::int n,sum(amount) amount from public.shift_operations where shift_id=$1 and reference_type='sale' and reference_id=$2",[shift,sale.sale_id])).rows[0];expect(ops.n).toBe(1);expect(Number(ops.amount)).toBe(20);
  }finally{await q('ROLLBACK');}
 });
 it('creates and approves one same-branch raw warehouse transfer through the supported RPCs',async()=>{
  const org=u(),branch=u(),from=u(),to=u(),raw=u(),admin=u(),manager=u(),tag=u().slice(0,8);
  await q('BEGIN');try{
   await q("insert into public.organizations(id,name,slug) values($1,'CI transfer pilot',$2)",[org,'ci-move-'+tag]);
   await q("insert into public.branches(id,name,organization_id) values($1,'CI transfer branch',$2)",[branch,org]);
   await q("insert into public.warehouses(id,branch_id,name,warehouse_type) values($1,$3,'Source','raw'),($2,$3,'Destination','raw')",[from,to,branch]);
   await q("insert into public.raw_materials(id,branch_id,code,name) values($1,$2,$3,'CI raw')",[raw,branch,'RAW-'+tag]);
   for(const [id,role] of [[admin,'super_admin'],[manager,'branch_manager']]){
    const email=id+'@ci.invalid';await q('insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())',[id,email]);
    await q("select set_config('app.register_branch','on',true)");
    await q('insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,$3,$4,$5,true)',[id,email,'CI '+role,role,branch]);
   }
   await actor(admin);
   expect(await rpc("select private.apply_unified_raw_movement_v1(gen_random_uuid(),$1,$2,$3,5,'transfer','warehouse_transfer',$4,$5,$6,true) result",[branch,from,raw,u(),'CI-REPLENISH-'+tag,admin])).toMatchObject({success:true});
   await actor(manager);await q('SET LOCAL ROLE authenticated');
   expect((await q("select public.can_permission('inventory.transfer.create') create_ok,public.can_permission('inventory.transfer.approve') approve_ok,public.is_pos_admin() admin")).rows[0]).toMatchObject({create_ok:true,approve_ok:true,admin:false});
   const created=await rpc('select public.create_warehouse_transfer($1,$2,$3,$4::jsonb,null,null) result',[from,to,branch,JSON.stringify([{item_type:'raw_material',item_id:raw,destination_item_id:raw,quantity:3,unit_cost:0}])]);expect(created,JSON.stringify(created)).toMatchObject({success:true,transfer_id:expect.any(String)});
   const approve=()=>rpc('select public.approve_warehouse_transfer($1) result',[created.transfer_id]);
   expect(await approve()).toMatchObject({success:true});expect(await approve()).toMatchObject({success:false,error:'INVALID_STATUS'});
   await q('RESET ROLE');
   expect((await q('select branch_id,to_branch_id,status from public.warehouse_transfers where id=$1',[created.transfer_id])).rows[0]).toMatchObject({branch_id:branch,to_branch_id:branch,status:'approved'});
   const stock=(await q('select warehouse_id,sum(quantity)::text qty from public.raw_material_batches where branch_id=$1 and raw_material_id=$2 group by warehouse_id',[branch,raw])).rows;
   expect(Object.fromEntries(stock.map(x=>[x.warehouse_id,Number(x.qty)]))).toEqual({[from]:2,[to]:3});
  }finally{await q('ROLLBACK');}
 });
});
