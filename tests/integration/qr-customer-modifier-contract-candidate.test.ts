import { randomUUID as id } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const disposable=Boolean(url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname));
(disposable?describe:describe.skip)('QR customer modifier migration replay and exact preactivation profiles (disposable only)',()=>{
  const db=new Client({connectionString:url});
  beforeAll(async()=>{
    await db.connect();
    expect((await db.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  });
  afterAll(async()=>{await db.end();});
  const q=(sql:string,values:unknown[]=[])=>db.query(sql,values);
  const rpc=async(sql:string,values:unknown[]=[]) => (await q(sql,values)).rows[0].result;
  const identity=(user:string,role='authenticated')=>q(
    "select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('request.jwt.claims',$2,true),set_config('app.register_branch','off',true)",
    [user,JSON.stringify({sub:user,role})]);
  it.each(['lf','production','installed'] as const)('proves exact activation, native guest intake/approval and settlement (%s)',async(mode)=>{
    const [org,otherOrg,branch,foreign,wh,admin,cashier,product,optional,unpublished,otherProduct,requiredGroup,optionalGroup,foreignGroup,a,b,extra,inactive,foreignOption,table,raw,unit,shift]=Array.from({length:23},()=>id());
    const marker=org.slice(0,8);
    await q('BEGIN');
    try{
      const activation=readFileSync(new URL('../../supabase/migrations/20270101124851_qr_customer_modifiers_v1.sql',import.meta.url),'utf8');
      expect(activation).toBe(readFileSync(new URL('../../docs/operations/qr-customer-modifiers-activation.sql',import.meta.url),'utf8'));
      expect((await q("select to_regprocedure('qr_private.customer_modifier_catalog_v1(uuid,uuid)') is not null installed")).rows[0].installed).toBe(true);
      if(mode!=='installed')await q(readFileSync(new URL('../fixtures/qr-customer-modifier-native-preimages.sql',import.meta.url),'utf8'));
      if(mode==='production')await q(readFileSync(new URL('../fixtures/qr-customer-modifier-production-format.sql',import.meta.url),'utf8'));
      const routeAcl=async()=>(await q("select p.oid::regprocedure::text fn,p.proacl::text acl,p.proowner,p.prosecdef,p.proconfig from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='qr_private' and p.proname=any($1::text[]) order by fn",[['menu_core_scoped','submit_selected_core','guest_place','decide','decide_delivery','track_core','branch_customer_history']])).rows;
      const previousAcl=await routeAcl(); expect(previousAcl).toHaveLength(7);

      // Run the exact candidate release source; never apply a production migration.
      const baseline=(await q("select p.oid::regprocedure::text fn,md5(p.prosrc) digest from pg_proc p where p.oid=ANY(ARRAY['qr_private.menu_core_scoped(text,boolean)','qr_private.submit_selected_core(text,uuid,jsonb,uuid)','qr_private.guest_place(text,text,uuid,jsonb,uuid)','qr_private.decide(uuid,boolean)','qr_private.decide_delivery(uuid,boolean)','qr_private.track_core(text,text)','qr_private.branch_customer_history(uuid)','public.save_modifier_group(uuid,uuid,jsonb,jsonb)','public.archive_modifier_group(uuid)','public.save_product_modifiers(uuid,jsonb)','public.set_modifier_group_product_link(uuid,uuid,uuid,boolean)','qr_private.configure(uuid,uuid[])','qr_private.save_settings(uuid,boolean,jsonb,text[])']::regprocedure[]) order by fn")).rows;
      console.info('QR_MODIFIER_RELEASE_BASELINE',JSON.stringify(baseline));
      await q("insert into public.organizations(id,name,slug,business_type) values($1,'QR modifier CI',$1::uuid::text,'restaurant'),($2,'Foreign modifier CI',$2::uuid::text,'restaurant')",[org,otherOrg]);
      await q("insert into public.branches(id,name,is_active,organization_id) values($1,'CI modifier QR',true,$3),($2,'CI foreign QR',true,$4)",[branch,foreign,org,otherOrg]);
      await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
      await q("select set_config('app.register_branch','on',true)");
      for(const [user,role] of [[admin,'super_admin'],[cashier,'cashier']]){
        await q("insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())",[user,user+'@ci.invalid']);
        await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI modifier operator',$3,$4,true)",[user,user+'@ci.invalid',role,branch]);
      }
      await identity(admin);
      await q("insert into public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) values($1,false,0,false) on conflict(branch_id) do update set tax_enabled=false,tax_rate=0,allow_negative_stock=false",[branch]);
      await q("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI modifier stock',$2,true,true)",[wh,branch]);
      await q('select public.seed_account_mappings($1)',[branch]);
      const station=(await q("select id from public.kitchen_stations where branch_id=$1 and code='drinks' and is_active",[branch])).rows[0]?.id;
      expect(station).toBeTruthy();
      const category=(await q("insert into public.categories(name,branch_id,kitchen_station_id) values('CI drinks',$1,$2) returning id",[branch,station])).rows[0].id;
      for(const [pid,home,name,cat] of [[product,branch,'CI required',category],[optional,branch,'CI optional',category],[unpublished,branch,'CI unpublished',category],[otherProduct,foreign,'CI foreign',null]]){
        await q("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id,category_id) values($1,$2,$3,5,20,20,true,'ready',$4,$5)",[pid,name,'SKU-'+pid,home,cat]);
      }
      await q("insert into public.measurement_units(id,code,name,symbol,is_active) values($1,$2,'CI modifier piece','pc',true)",[unit,'CIU-'+marker]);
      await q("insert into public.raw_materials(id,code,name,unit_id,default_cost,is_active,branch_id) values($1,$2,'CI modifier ingredient',$3,5,true,$4)",[raw,'CIR-'+marker,unit,branch]);
      const recipe=(await q("insert into public.recipes(product_id,branch_id,name,yield_quantity,is_active) values($1,$2,'CI modifier recipe',1,true) returning id",[product,branch])).rows[0].id;
      await q("insert into public.recipe_items(recipe_id,raw_material_id,quantity,wastage_percent) values($1,$2,1,0)",[recipe,raw]);
      const purchase=await rpc("select public.process_purchase($1,null,$2,$3,50,0,0,50,50,'cash','completed','CI modifier seed',jsonb_build_array(jsonb_build_object('raw_material_id',$4::text,'quantity',10,'unit_cost',5,'unit_name','piece','batch_number',$5::text))) result",['PUR-'+marker,branch,wh,raw,'LOT-'+marker]);
      expect(purchase,JSON.stringify(purchase)).toMatchObject({success:true});
      await q("insert into public.product_modifier_groups(id,branch_id,name,name_en,min_selections,max_selections,sort_order,is_active) values($1,$4,'الحجم','Size',1,1,1,true),($2,$4,'إضافة','Extra',0,1,2,true),($3,$5,'Foreign group','Foreign group',0,1,1,true)",[requiredGroup,optionalGroup,foreignGroup,branch,foreign]);
      await q("insert into public.product_modifier_group_products(group_id,product_id,branch_id,sort_order) values($1,$4,$7,1),($2,$4,$7,2),($2,$5,$7,1),($3,$6,$8,1)",[requiredGroup,optionalGroup,foreignGroup,product,optional,otherProduct,branch,foreign]);
      await q("insert into public.product_modifier_options(id,branch_id,group_id,name,name_en,price_delta,is_active,sort_order) values($1,$6,$8,'كبير','Large',5,true,1),($2,$6,$8,'أكبر','XL',8,true,2),($3,$6,$9,'إضافة','Extra',2,true,1),($4,$6,$9,'Inactive','Inactive',4,false,2),($5,$7,$10,'Foreign','Foreign',50,true,1)",[a,b,extra,inactive,foreignOption,branch,foreign,requiredGroup,optionalGroup,foreignGroup]);
      await q("insert into public.product_modifier_inventory_effects(branch_id,option_id,target_type,raw_material_id,quantity_delta) values($1,$2,'raw_material',$5,2),($1,$3,'raw_material',$5,1),($1,$4,'raw_material',$5,1)",[branch,a,b,extra,raw]);
      await q("insert into public.dining_tables(id,branch_id,name,status) values($1,$2,'CI QR table','vacant')",[table,branch]);
      await q("insert into public.shifts(id,branch_id,cashier_id,status,opening_amount) values($1,$2,$3,'open',0)",[shift,branch,cashier]);
      await q('SET LOCAL ROLE authenticated');
      await rpc('select public.qr_configure($1,$2::uuid[]) result',[branch,[product,optional]]);
      const token=await rpc('select public.qr_branch_code($1) result',[branch]);
      expect(token).toMatch(/^[a-f0-9]{64}$/);
      await q('RESET ROLE');
      // Prove the actual legacy behavior before activating the exact migration source.
      if(mode!=='installed'){
      await q("select set_config('app.user_id','',true),set_config('app.jwt','{}',true),set_config('request.jwt.claims','{\"role\":\"anon\"}',true)");
      await q('SET LOCAL ROLE anon');
      const baselineCatalog=await rpc('select public.qr_public_catalog($1) result',[token]);
      expect(baselineCatalog.products.map((p:{id:string})=>p.id)).toEqual([optional]);
      expect(baselineCatalog.products[0]).not.toHaveProperty('modifier_groups');
      await q('SAVEPOINT baseline_reject');
      await expect(rpc('select public.qr_place($1,$2,$3,$4::jsonb,$5) result',[token,id().replace(/-/g,'')+id().replace(/-/g,''),id(),JSON.stringify([{product_id:product,quantity:1,price:20,notes:''}]),table])).rejects.toThrow();
      await q('ROLLBACK TO SAVEPOINT baseline_reject');await q('RELEASE SAVEPOINT baseline_reject');
      await q('RESET ROLE');
      expect((await q('select count(*)::int n from qr_private.requests where branch_id=$1',[branch])).rows[0].n).toBe(0);
      expect((await q('select count(*)::int n from public.orders where branch_id=$1',[branch])).rows[0].n).toBe(0);
      if(mode==='lf'){
        await q('SAVEPOINT unknown_preimage');
        await q("DO $drift$ DECLARE f regprocedure:='qr_private.configure(uuid,uuid[])'::regprocedure; b text; d text; BEGIN SELECT prosrc INTO b FROM pg_proc WHERE oid=f; d:=pg_get_functiondef(f); EXECUTE replace(d,b,b||E'\\n'); END $drift$;");
        await expect(q(activation)).rejects.toThrow('QR_MODIFIERS_RELEASE_BASELINE_DRIFT');
        await q('ROLLBACK TO SAVEPOINT unknown_preimage');await q('RELEASE SAVEPOINT unknown_preimage');
        expect(await routeAcl()).toEqual(previousAcl);
      }
      await q(activation);
      expect(await routeAcl()).toEqual(previousAcl);
      }
      const quote=(pid:string,options:unknown,scope=branch)=>rpc('select qr_private.customer_modifier_quote_v1($1,$2,$3::jsonb) result',[scope,pid,JSON.stringify(options)]);
      const projection=await rpc('select qr_private.customer_modifier_catalog_v1($1,$2) result',[branch,product]);
      expect(projection).toEqual([
        {id:requiredGroup,name:'الحجم',name_en:'Size',min_selections:1,max_selections:1,options:[
          {id:a,name:'كبير',name_en:'Large',price_delta:5,is_default:false},{id:b,name:'أكبر',name_en:'XL',price_delta:8,is_default:false}]},
        {id:optionalGroup,name:'إضافة',name_en:'Extra',min_selections:0,max_selections:1,options:[
          {id:extra,name:'إضافة',name_en:'Extra',price_delta:2,is_default:false}]},
      ]);
      expect(await rpc('select qr_private.customer_modifier_catalog_v1($1,$2) result',[branch,unpublished])).toBeNull();
      expect(await rpc('select qr_private.customer_modifier_catalog_v1($1,$2) result',[branch,otherProduct])).toBeNull();
      expect(await quote(product,[])).toMatchObject({success:false,error:'MODIFIER_SELECTION_REQUIRED'});
      expect(await quote(product,[a,b])).toMatchObject({success:false,error:'TOO_MANY_MODIFIER_OPTIONS'});
      expect(await quote(product,[a,a])).toMatchObject({success:false,error:'DUPLICATE_MODIFIER_OPTION'});
      expect(await quote(product,[a,inactive])).toMatchObject({success:false,error:'INVALID_MODIFIER_OPTION'});
      expect(await quote(product,[a,foreignOption])).toMatchObject({success:false,error:'INVALID_MODIFIER_OPTION'});
      expect(await quote(product,[a,id()])).toMatchObject({success:false,error:'INVALID_MODIFIER_OPTION'});
      expect(await quote(product,{options:[a]})).toMatchObject({success:false,error:'INVALID_MODIFIER_SELECTION'});
      expect(await quote(product,[a],foreign)).toMatchObject({success:false,error:'QR_PRODUCT_UNAVAILABLE'});
      expect(await quote(unpublished,[])).toMatchObject({success:false,error:'QR_PRODUCT_UNAVAILABLE'});
      expect(await quote(optional,[])).toMatchObject({success:true,price:20,modifier_option_ids:[]});
      expect(await quote(optional,[extra])).toMatchObject({success:true,price:22});
      const first=await quote(product,[extra,a]), second=await quote(product,[b]);
      expect(first).toMatchObject({success:true,price:27,price_delta:7,modifier_option_ids:[a,extra].sort()});
      expect(second).toMatchObject({success:true,price:28,price_delta:8,modifier_option_ids:[b]});
      expect(await quote(product,[a,extra])).toEqual(first);
      for(const role of ['anon','authenticated','service_role']){
        expect((await q("select has_function_privilege($1,'qr_private.customer_modifier_quote_v1(uuid,uuid,jsonb)','EXECUTE') ok",[role])).rows[0].ok).toBe(false);
        expect((await q("select has_function_privilege($1,'qr_private.customer_modifier_catalog_v1(uuid,uuid)','EXECUTE') ok",[role])).rows[0].ok).toBe(false);
      }
      expect((await q("select has_function_privilege('anon','public.resolve_product_modifiers(uuid,uuid,jsonb)','EXECUTE') ok")).rows[0].ok).toBe(false);
      // The exact release catalog exposes eligible configured choices, and no unrelated products.
      await q("select set_config('app.user_id','',true),set_config('app.jwt','{}',true),set_config('request.jwt.claims','{\"role\":\"anon\"}',true)");
      await q('SET LOCAL ROLE anon');
      const releaseCatalog=await rpc('select public.qr_public_catalog($1) result',[token]);
      expect(releaseCatalog.products.map((p:{id:string})=>p.id).sort()).toEqual([product,optional].sort());
      expect(releaseCatalog.products.find((p:{id:string})=>p.id===product).modifier_groups).toEqual(projection);
      await q('RESET ROLE');
      expect((await q('select count(*)::int n from qr_private.requests where branch_id=$1',[branch])).rows[0].n).toBe(0);
      // Confirm the native authorized staff POS resolver agrees with the exact server quote.
      await identity(cashier);
      await q('SET LOCAL ROLE authenticated');
      for(const candidate of [first,second]){
        const actual=await rpc('select public.resolve_product_modifiers($1,$2,$3::jsonb) result',[product,branch,JSON.stringify(candidate.modifier_option_ids)]);
        expect(actual).toMatchObject({success:true,price_delta:candidate.price_delta,snapshot:candidate.snapshot});
      }
      // Exact activation source is already installed inside this rolled-back synthetic transaction.
      await q('RESET ROLE');
      const requested=[first,second].map(c=>({product_id:product,quantity:1,price:c.price,modifier_option_ids:c.modifier_option_ids,notes:''}));
      const guestIdentity=async()=>{
        await q("select set_config('app.user_id','',true),set_config('app.jwt','{}',true),set_config('request.jwt.claims','{\"role\":\"anon\"}',true)");
        await q('SET LOCAL ROLE anon');
      };
      const requestKey=id(),session=id().replace(/-/g,'')+id().replace(/-/g,'');
      const place=(items:unknown,key=requestKey)=>rpc('select public.qr_place($1,$2,$3,$4::jsonb,$5) result',[token,session,key,JSON.stringify(items),table]);
      const reject=async(action:()=>Promise<unknown>,error:string)=>{
        await q('SAVEPOINT candidate_reject');
        await expect(action()).rejects.toThrow(error);
        await q('ROLLBACK TO SAVEPOINT candidate_reject');
        await q('RELEASE SAVEPOINT candidate_reject');
      };
      await guestIdentity();
      const routedCatalog=await rpc('select public.qr_public_catalog($1) result',[token]);
      const required=routedCatalog.products.find((p:{id:string})=>p.id===product);
      expect(required.modifier_groups).toEqual(projection);
      expect(routedCatalog.products.map((p:{id:string})=>p.id).sort()).toEqual([product,optional].sort());
      await reject(()=>place([{...requested[0],modifier_option_ids:[]}],id()),'MODIFIER_SELECTION_REQUIRED');
      await reject(()=>place([{...requested[0],modifier_option_ids:[a,b]}],id()),'TOO_MANY_MODIFIER_OPTIONS');
      await reject(()=>place([{...requested[0],modifier_option_ids:[a,inactive]}],id()),'INVALID_MODIFIER_OPTION');
      await reject(()=>place([{...requested[0],modifier_option_ids:[a,foreignOption]}],id()),'INVALID_MODIFIER_OPTION');
      await reject(()=>place([{...requested[0],price:20}],id()),'QR_PRICE_CHANGED');
      await reject(()=>place([requested[0],requested[0]],id()),'QR_DUPLICATE_PRODUCT');
      await q('RESET ROLE');
      expect((await q('select count(*)::int n from qr_private.requests where branch_id=$1',[branch])).rows[0].n).toBe(0);
      expect((await q('select count(*)::int n from public.orders where branch_id=$1',[branch])).rows[0].n).toBe(0);
      await guestIdentity();
      const request=await place(requested);
      expect(request,JSON.stringify(request)).toMatchObject({id:expect.any(String),status:'pending'});
      expect(await place([{...requested[0],modifier_option_ids:[...requested[0].modifier_option_ids].reverse()},requested[1]])).toEqual(request);
      await reject(()=>place([requested[1]]),'QR_IDEMPOTENCY_CONFLICT');
      await q('RESET ROLE');
      const stored=(await q('select payload,items,status from qr_private.requests where id=$1',[request.id])).rows[0];
      expect(stored.status).toBe('pending');
      expect(stored.items).toEqual(expect.arrayContaining([
        expect.objectContaining({...requested[0],name:'CI required',modifiers_snapshot:first.snapshot}),
        expect.objectContaining({...requested[1],name:'CI required',modifiers_snapshot:second.snapshot}),
      ]));
      expect(stored.items).toHaveLength(2);
      expect(stored.payload.every((p:{modifiers_snapshot?:unknown})=>p.modifiers_snapshot===undefined)).toBe(true);
      await identity(cashier);await q('SET LOCAL ROLE authenticated');
      const inbox=await rpc('select public.qr_inbox($1) result',[branch]);
      expect(inbox.find((row:{id:string})=>row.id===request.id)?.items).toEqual(stored.items);
      const review=()=>rpc('select public.qr_review($1,true,$2) result',[request.id,table]);
      // Pending quote becomes stale before acceptance; no order is written.
      await q('RESET ROLE');
      await q('SAVEPOINT stale_quote');
      await q('update public.product_modifier_options set price_delta=6 where id=$1',[a]);
      await q('SET LOCAL ROLE authenticated');
      await reject(review,'QR_PRICE_CHANGED');
      await q('RESET ROLE');
      expect((await q('select count(*)::int n from public.orders where branch_id=$1',[branch])).rows[0].n).toBe(0);
      expect((await q('select status from qr_private.requests where id=$1',[request.id])).rows[0].status).toBe('pending');
      await q('ROLLBACK TO SAVEPOINT stale_quote');await q('RELEASE SAVEPOINT stale_quote');
      await q('SET LOCAL ROLE authenticated');
      const order=await review();
      expect(order,JSON.stringify(order)).toMatchObject({status:'accepted',order_id:expect.any(String)});
      expect(await review()).toEqual(order);
      const orderId=order.order_id;
      await q('RESET ROLE');
      const lines=(await q("select quantity::numeric as quantity,unit_price::numeric as price,modifier_option_ids,modifiers_snapshot from public.order_items where order_id=$1 order by unit_price",[orderId])).rows;
      expect(lines.map(l=>({...l,quantity:Number(l.quantity),price:Number(l.price)}))).toEqual([
        {quantity:1,price:27,modifier_option_ids:first.modifier_option_ids,modifiers_snapshot:first.snapshot},
        {quantity:1,price:28,modifier_option_ids:second.modifier_option_ids,modifiers_snapshot:second.snapshot}
      ]);
      await q('SET LOCAL ROLE authenticated');
      const sent=await rpc('select public.send_to_kitchen($1,null::uuid) result',[orderId]);
      expect(sent,JSON.stringify(sent)).toMatchObject({success:true,sent:[expect.objectContaining({quantity:1}),expect.objectContaining({quantity:1})]});
      expect(await rpc('select public.send_to_kitchen($1,null::uuid) result',[orderId])).toMatchObject({success:true,sent:[]});
      const preview=await rpc('select public.get_order_settlement_preview($1) result',[orderId]);
      expect(preview,JSON.stringify(preview)).toMatchObject({success:true,total:55});
      const paySql="select public.process_sale_idempotent($1,$2,$3,$4,null,null,55,0,'amount',0,0,55,55,'cash','completed',$5::jsonb,$6,'dine_in',$7,$8,1) result";
      const params=['sale:'+id(),'BILL-'+marker,branch,wh,JSON.stringify(preview.items),shift,table,orderId];
      const sale=await rpc(paySql,params);
      expect(sale,JSON.stringify(sale)).toMatchObject({success:true,sale_id:expect.any(String)});
      expect(await rpc(paySql,params)).toMatchObject({success:true,idempotent_replay:true,sale_id:sale.sale_id});
      await q('RESET ROLE');
      const sold=(await q("select modifier_option_ids,modifiers_snapshot from public.sale_items where sale_id=$1 order by unit_price",[sale.sale_id])).rows;
      expect(sold).toEqual([{modifier_option_ids:first.modifier_option_ids,modifiers_snapshot:first.snapshot},{modifier_option_ids:second.modifier_option_ids,modifiers_snapshot:second.snapshot}]);
      const rawRemaining=Number((await q("select sum(quantity) qty from public.raw_material_batches where branch_id=$1 and warehouse_id=$2 and raw_material_id=$3",[branch,wh,raw])).rows[0].qty);
      expect(rawRemaining).toBe(4); // 2 base units + 2 Large + 1 XL + 1 Extra, exactly once.
      const cash=(await q("select count(*)::int n,sum(amount) amount from public.shift_operations where shift_id=$1 and reference_type='sale' and reference_id=$2",[shift,sale.sale_id])).rows[0];
      expect(cash.n).toBe(1);expect(Number(cash.amount)).toBe(55);
      const gl=(await q("select count(distinct j.id)::int entries,coalesce(sum(l.debit-l.credit),0) delta,coalesce(sum(l.debit-l.credit) filter(where l.account_id=public.resolve_account_key($1,'cash')),0) cash from public.journal_entries j join public.journal_entry_lines l on l.journal_entry_id=j.id where j.branch_id=$1 and j.reference_type='sale' and j.reference_id=$2",[branch,sale.sale_id])).rows[0];
      expect(gl.entries).toBe(1);expect(Number(gl.delta)).toBeCloseTo(0,5);expect(Number(gl.cash)).toBeCloseTo(55,5);
      expect((await q("select count(*)::int n from qr_private.requests where branch_id=$1 and status='accepted'",[branch])).rows[0].n).toBe(1);
      // Exercise the exact secure guest pickup/delivery/dine-in wrappers, not the POS directly.
      await identity(admin);await q('SET LOCAL ROLE authenticated');
      await rpc('select public.qr_save_customer_settings($1,true,$2::jsonb,$3::text[],true) result',[branch,'{}',[]]);
      await q('RESET ROLE');
      const nextTable=id();
      await q("insert into public.dining_tables(id,branch_id,name,status) values($1,$2,'CI QR secure table','vacant')",[nextTable,branch]);
      for(const [type,phone] of [['pickup','01000001101'],['delivery','01000001102'],['dine_in','01000001103']]){
        const nextSession=id().replace(/-/g,'')+id().replace(/-/g,'');
        const nextKey=id(),address=type==='delivery'?'CI synthetic address only':null;
        const chosenTable=type==='dine_in'?nextTable:null;
        const photo=type==='dine_in'?'data:image/jpeg;base64,/9j/'+'A'.repeat(64):null;
        await guestIdentity();
        const visit=await rpc('select public.qr_guest_begin($1,$2,$3,$4,$5,$6,$7,$8) result',
          [token,nextSession,phone,'CI guest',type,chosenTable,photo,null]);
        expect(visit).toMatchObject({id:expect.any(String),order_type:type});
        const menu=await rpc('select public.qr_guest_menu($1,$2) result',[token,nextSession]);
        expect(menu.products.find((p:{id:string})=>p.id===product).modifier_groups).toEqual(projection);
        const placeSecure=(items:unknown,key=nextKey)=>type==='delivery'?
          rpc('select public.qr_guest_place_delivery($1,$2,$3,$4::jsonb,$5) result',[token,nextSession,key,JSON.stringify(items),address]):
          rpc('select public.qr_guest_place($1,$2,$3,$4::jsonb,$5) result',[token,nextSession,key,JSON.stringify(items),chosenTable]);
        await reject(()=>placeSecure([{...requested[0],modifier_option_ids:[foreignOption]}],id()),'INVALID_MODIFIER_OPTION');
        const secureRequest=await placeSecure([requested[0]]);
        expect(secureRequest).toMatchObject({id:expect.any(String),status:'pending'});
        expect(await placeSecure([requested[0]])).toMatchObject({id:secureRequest.id,status:'pending'});
        await q('RESET ROLE');await identity(cashier);await q('SET LOCAL ROLE authenticated');
        const approveSecure=()=>rpc('select public.qr_review($1,true,$2) result',[secureRequest.id,chosenTable]);
        if(type==='dine_in'){
          await reject(approveSecure,'QR_PHOTO_REVIEW_REQUIRED');
          await rpc('select public.qr_guest_photo($1,true) result',[visit.id]);
        }
        const accepted=await approveSecure();
        expect(accepted,JSON.stringify(accepted)).toMatchObject({status:'accepted',order_id:expect.any(String)});
        expect(await approveSecure()).toEqual(accepted);
        await q('RESET ROLE');
        const saved=(await q('select order_type from public.orders where id=$1 and branch_id=$2',[accepted.order_id,branch])).rows[0];
        expect(saved.order_type).toBe(type==='pickup'?'takeaway':type);
        const acceptedItems=(await q("select unit_price::text price,modifier_option_ids,modifiers_snapshot from public.order_items where order_id=$1",[accepted.order_id])).rows;
        expect(acceptedItems.map(x=>({...x,price:Number(x.price)}))).toEqual([{price:27,modifier_option_ids:first.modifier_option_ids,modifiers_snapshot:first.snapshot}]);
        await guestIdentity();
        const tracked=await rpc('select public.qr_guest_track($1,$2) result',[token,nextSession]);
        expect(tracked.requests.find((r:{id:string})=>r.id===secureRequest.id)?.items).toEqual(expect.arrayContaining([expect.objectContaining({modifier_option_ids:first.modifier_option_ids,modifiers_snapshot:first.snapshot})]));
        expect(tracked.bills.find((bill:{id:string})=>bill.id===accepted.order_id)?.items).toEqual(expect.arrayContaining([expect.objectContaining({modifiers_snapshot:first.snapshot})]));
        await q('RESET ROLE');await identity(admin);await q('SET LOCAL ROLE authenticated');
        const records=await rpc('select public.qr_customer_history($1) result',[branch]);
        const history=records.flatMap((p:{orders:{id:string,items:unknown[]}[]})=>p.orders).find((r:{id:string})=>r.id===secureRequest.id);
        expect(history?.items).toEqual(expect.arrayContaining([expect.objectContaining({modifiers_snapshot:first.snapshot.map((o:{group_name:string,group_name_en?:string,option_name:string,option_name_en?:string})=>({group_name:o.group_name,group_name_en:o.group_name_en||'',option_name:o.option_name,option_name_en:o.option_name_en||''}))})]));
        await q('RESET ROLE');
      }
      expect((await q("select count(*)::int n from qr_private.requests where branch_id=$1 and status='accepted'",[branch])).rows[0].n).toBe(4);
      expect((await q("select count(*)::int n from public.sales where branch_id=$1",[branch])).rows[0].n).toBe(1);
    }finally{await q('ROLLBACK');}
  });
});
