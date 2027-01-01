import { randomUUID as id } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { describe,expect,it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=Boolean(url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname));
(local?describe:describe.skip)('QR modifier candidate committed race (disposable only)',()=>{
  it.each(['lf','production','installed'] as const)('serializes catalog edits/staff review and duplicate guest intake, restores exact source (%s)',async(mode)=>{
    const [seed,editor,staff,guestA,guestB,observe]=Array.from({length:6},()=>new Client({connectionString:url,statement_timeout:7000}));
    const clients=[seed,editor,staff,guestA,guestB,observe];
    const [org,branch,otherBranch,wh,admin,operator,product,group,option,t1,t2,t3,shift]=Array.from({length:13},()=>id());
    const marker=org.slice(0,8);
    const selected=[option];
    const signatures=[
      'qr_private.menu_core_scoped(text,boolean)','qr_private.submit_selected_core(text,uuid,jsonb,uuid)',
      'qr_private.guest_place(text,text,uuid,jsonb,uuid)','qr_private.decide(uuid,boolean)',
      'qr_private.decide_delivery(uuid,boolean)','qr_private.track_core(text,text)','qr_private.branch_customer_history(uuid)',
      'public.save_modifier_group(uuid,uuid,jsonb,jsonb)','public.archive_modifier_group(uuid)',
      'public.save_product_modifiers(uuid,jsonb)','public.set_modifier_group_product_link(uuid,uuid,uuid,boolean)',
      'qr_private.configure(uuid,uuid[])','qr_private.save_settings(uuid,boolean,jsonb,text[])',
    ];
    const helpers=[
      'qr_private.customer_assert_snapshot_v1(uuid,jsonb,text)',
      'qr_private.customer_line_snapshot_v1(uuid,jsonb,text)',
      'qr_private.customer_items_canonical_v1(jsonb)',
      'qr_private.customer_modifier_quote_v1(uuid,uuid,jsonb)',
      'qr_private.customer_modifier_catalog_v1(uuid,uuid)',
      'qr_private.customer_modifier_fence_v1(uuid,boolean)',
    ];
    const allSignatures=[...signatures,...helpers];
    type Definition={fn:string;def:string;acl:string|null;owner:string;config:string[]|null;secure:boolean};
    const metadata=async():Promise<Definition[]> => (await seed.query(
      "select p.oid::regprocedure::text fn,pg_get_functiondef(p.oid) def,p.proacl::text acl,p.proowner::text owner,p.proconfig config,p.prosecdef secure from pg_proc p where p.oid=any($1::regprocedure[]) order by fn",[allSignatures])).rows;
    const identity=async(c:Client,user:string|null)=>{
      await c.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('request.jwt.claims',$2,true),set_config('app.register_branch','off',true)",[user??'',JSON.stringify(user?{sub:user,role:'authenticated'}:{role:'anon'})]);
      await c.query(user?'SET LOCAL ROLE authenticated':'SET LOCAL ROLE anon');
    };
    const read=async(c:Client,sql:string,args:unknown[]=[]) => (await c.query(sql,args)).rows[0]?.result;
    const pid=async(c:Client)=>(await c.query('select pg_backend_pid() pid')).rows[0].pid as number;
    const waitBlocked=async(blocked:number,blocker:number,advisory:boolean)=>{
      let waiting=false;
      for(let i=0;i<100&&!waiting;i++){
        waiting=(await observe.query("select ($2::int=any(pg_blocking_pids($1::int))) and (not $3::boolean or exists(select 1 from pg_locks where pid=$1 and locktype='advisory' and not granted)) waiting",[blocked,blocker,advisory])).rows[0].waiting;
        if(!waiting)await new Promise(r=>setTimeout(r,20));
      }
      expect(waiting,'the independent session reached the measured database lock').toBe(true);
    };
    const captured:Promise<unknown>[]=[];
    const capture=<T>(p:Promise<T>)=>{const safe=p.then(value=>({value}),error=>({error:String(error?.message??error)}));captured.push(safe);return safe;};
    let original:Definition[]=[];
    let committed=false;
    const restore=async()=>{
      await seed.query('BEGIN');
      try{
        for(const old of original)await seed.query(old.def);
        for(const fn of helpers)await seed.query('REVOKE ALL ON FUNCTION '+fn+' FROM PUBLIC,anon,authenticated,service_role');
        expect(await metadata()).toEqual(original);
        await seed.query('COMMIT');
      }catch(error){await seed.query('ROLLBACK');throw error;}
    };
    await Promise.all(clients.map(c=>c.connect()));
    try{
      expect((await seed.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
      const staffPid=await pid(staff),editorPid=await pid(editor),guestAPid=await pid(guestA),guestBPid=await pid(guestB);
      original=await metadata();expect(original).toHaveLength(allSignatures.length);
      await seed.query('BEGIN');
      const activation=readFileSync(new URL('../../supabase/migrations/20270101124851_qr_customer_modifiers_v1.sql',import.meta.url),'utf8');
      expect(activation).toBe(readFileSync(new URL('../../docs/operations/qr-customer-modifiers-activation.sql',import.meta.url),'utf8'));
      if(mode!=='installed'){
        await seed.query(readFileSync(new URL('../fixtures/qr-customer-modifier-native-preimages.sql',import.meta.url),'utf8'));
        if(mode==='production')await seed.query(readFileSync(new URL('../fixtures/qr-customer-modifier-production-format.sql',import.meta.url),'utf8'));
        await seed.query(activation);
      }
      const staged=await metadata();
      const permissions=(rows:Definition[])=>rows.map(m=>({fn:m.fn,acl:m.acl,owner:m.owner,config:m.config,secure:m.secure}));
      expect(permissions(staged)).toEqual(permissions(original));
      await seed.query("insert into public.organizations(id,name,slug,business_type) values($1,'CI modifier race',$1::uuid::text,'restaurant')",[org]);
      await seed.query("insert into public.branches(id,name,is_active,organization_id) values($1,'CI modifier race branch',true,$3),($2,'CI unrelated branch',true,$3)",[branch,otherBranch,org]);
      await seed.query("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
      await seed.query("select set_config('app.register_branch','on',true)");
      for(const [user,role] of [[admin,'super_admin'],[operator,'cashier']]){
        const email=user+'@ci.invalid';
        await seed.query('insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())',[user,email]);
        await seed.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI modifier race actor',$3,$4,true)",[user,email,role,branch]);
      }
      await seed.query("select set_config('app.register_branch','off',true),set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('request.jwt.claims',$2,true)",[admin,JSON.stringify({sub:admin,role:'authenticated'})]);
      await seed.query("insert into public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) values($1,false,0,false) on conflict(branch_id) do update set tax_enabled=false,tax_rate=0,allow_negative_stock=false",[branch]);
      await seed.query("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI race stock',$2,true,true)",[wh,branch]);
      await seed.query('select public.seed_account_mappings($1)',[branch]);
      const station=(await seed.query("select id from public.kitchen_stations where branch_id=$1 and code='drinks' and is_active",[branch])).rows[0]?.id;
      expect(station).toBeTruthy();
      const category=(await seed.query("insert into public.categories(name,branch_id,kitchen_station_id) values('CI race drinks',$1,$2) returning id",[branch,station])).rows[0].id;
      await seed.query("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id,category_id) values($1,'CI race product',$2,5,20,20,true,'ready',$3,$4)",[product,'SKU-'+marker,branch,category]);
      expect(await read(seed,"select public.process_purchase($1,null,$2,$3,40,0,0,40,40,'cash','completed','CI stock',jsonb_build_array(jsonb_build_object('product_id',$4::text,'quantity',8,'unit_cost',5,'unit_name','piece','batch_number',$5::text))) result",['PUR-'+marker,branch,wh,product,'LOT-'+marker])).toMatchObject({success:true});
      await seed.query("insert into public.product_modifier_groups(id,branch_id,name,name_en,min_selections,max_selections,is_active) values($1,$2,'الحجم','Size',1,1,true)",[group,branch]);
      await seed.query("insert into public.product_modifier_group_products(group_id,product_id,branch_id) values($1,$2,$3)",[group,product,branch]);
      await seed.query("insert into public.product_modifier_options(id,branch_id,group_id,name,name_en,price_delta,is_active) values($1,$2,$3,'كبير','Large',5,true)",[option,branch,group]);
      await seed.query("insert into public.dining_tables(id,branch_id,name,status) values($1,$4,'Race 1','vacant'),($2,$4,'Race 2','vacant'),($3,$4,'Race 3','vacant')",[t1,t2,t3,branch]);
      await seed.query("insert into public.shifts(id,branch_id,cashier_id,status,opening_amount) values($1,$2,$3,'open',0)",[shift,branch,operator]);
      await seed.query('SET LOCAL ROLE authenticated');
      await read(seed,'select public.qr_configure($1,$2::uuid[]) result',[branch,[product]]);
      const token=await read(seed,'select public.qr_branch_code($1) result',[branch]);
      expect(token).toMatch(/^[a-f0-9]{64}$/);
      await seed.query('COMMIT');committed=true;
      const session=()=>id().replace(/-/g,'')+id().replace(/-/g,'');
      const quote=(price:number)=>[{product_id:product,quantity:1,price,notes:'',modifier_option_ids:selected}];
      const place=(c:Client,table:string,secret:string,key:string,price:number)=>read(c,'select public.qr_place($1,$2,$3,$4::jsonb,$5) result',[token,secret,key,JSON.stringify(quote(price)),table]);
      const pendingRequest=async(table:string,price:number)=>{
        await guestA.query('BEGIN');await identity(guestA,null);
        const req=await place(guestA,table,session(),id(),price);
        await guestA.query('COMMIT');return req;
      };
      const save=(price:number)=>read(editor,'select public.save_modifier_group($1,$2,$3::jsonb,$4::jsonb) result',[group,branch,JSON.stringify({
        name:'الحجم',name_en:'Size',min_selections:1,max_selections:1,sort_order:0,
        options:[{id:option,name:'كبير',name_en:'Large',price_delta:price,is_default:false,sort_order:0,inventory_effects:[]}]
      }),JSON.stringify([product])]);
      // Editor owns the exclusive branch fence before approval begins.
      const stale=await pendingRequest(t1,25);
      await editor.query('BEGIN');await identity(editor,admin);
      expect(await save(6)).toMatchObject({success:true});
      await staff.query('BEGIN');await identity(staff,operator);
      const staleReview=capture(read(staff,'select public.qr_review($1,true,$2) result',[stale.id,t1]));
      await waitBlocked(staffPid,editorPid,true);
      await observe.query('BEGIN');
      expect((await observe.query("select pg_try_advisory_xact_lock(hashtextextended('premier_qr_modifiers_v1:'||$1::uuid::text,0)) ok",[otherBranch])).rows[0].ok).toBe(true);
      await observe.query('ROLLBACK');await editor.query('COMMIT');
      expect(await staleReview).toMatchObject({error:expect.stringContaining('QR_PRICE_CHANGED')});
      await staff.query('ROLLBACK');
      expect((await seed.query("select status from qr_private.requests where id=$1",[stale.id])).rows[0].status).toBe('pending');
      expect((await seed.query('select count(*)::int n from public.orders where branch_id=$1',[branch])).rows[0].n).toBe(0);
      // Approval owns the shared fence before the editor begins. Admin must
      // recheck after waiting, see the committed open order, and refuse edit.
      const fresh=await pendingRequest(t2,26);
      await staff.query('BEGIN');await identity(staff,operator);
      const approval=await read(staff,'select public.qr_review($1,true,$2) result',[fresh.id,t2]);
      expect(approval).toMatchObject({status:'accepted',order_id:expect.any(String)});
      await editor.query('BEGIN');await identity(editor,admin);
      const blockedEdit=capture(save(7));
      await waitBlocked(editorPid,staffPid,true);
      await staff.query('COMMIT');
      expect(await blockedEdit).toMatchObject({value:{success:false,error:'MODIFIER_GROUP_HAS_OPEN_ORDERS'}});
      await editor.query('COMMIT');
      expect(Number((await seed.query('select price_delta from public.product_modifier_options where id=$1',[option])).rows[0].price_delta)).toBe(6);
      expect((await seed.query('select modifier_option_ids,unit_price::text price from public.order_items where order_id=$1',[approval.order_id])).rows.map(m=>({...m,price:Number(m.price)}))).toEqual([{modifier_option_ids:selected,price:26}]);
      // Independent sessions, same original device/key and canonical selection.
      const sharedSession=session(),sharedKey=id();
      await guestA.query('BEGIN');await identity(guestA,null);
      const first=await place(guestA,t3,sharedSession,sharedKey,26);
      await guestB.query('BEGIN');await identity(guestB,null);
      const second=capture(place(guestB,t3,sharedSession,sharedKey,26));
      await waitBlocked(guestBPid,guestAPid,false);
      await guestA.query('COMMIT');expect(await second).toEqual({value:first});await guestB.query('COMMIT');
      expect((await seed.query('select count(*)::int n from qr_private.requests where branch_id=$1 and request_key=$2',[branch,sharedKey])).rows[0].n).toBe(1);
      expect((await seed.query('select count(*)::int n from public.orders where branch_id=$1',[branch])).rows[0].n).toBe(1);
      expect((await seed.query("select count(*)::int n from public.sales where branch_id=$1",[branch])).rows[0].n).toBe(0);
      // Post-COMMIT rollback proof: refuse unreviewed, running writer, and
      // both actual selected requests and unknown/empty option-bearing rows.
      const rollback=readFileSync(new URL('../../docs/operations/qr-customer-modifiers-rollback.sql',import.meta.url),'utf8');
      const beginRollback=async()=>{
        await observe.query('BEGIN');
        await observe.query("select set_config('app.qr_modifier_rollback_reviewed','20270101124851',true),set_config('app.qr_modifier_rollback_quiesced','yes',true)");
      };
      await observe.query('BEGIN');
      await expect(observe.query(rollback)).rejects.toThrow('QR_MODIFIER_ROLLBACK_REVIEW_REQUIRED');
      await observe.query('ROLLBACK');
      await editor.query('BEGIN');
      await editor.query("select pg_advisory_xact_lock_shared(hashtextextended('premier_qr_modifiers_v1:'||$1::uuid::text,0))",[branch]);
      await beginRollback();
      await expect(observe.query(rollback)).rejects.toThrow('QR_MODIFIER_ROLLBACK_ACTIVE_WRITER');
      await observe.query('ROLLBACK');await editor.query('ROLLBACK');
      await beginRollback();
      await expect(observe.query(rollback)).rejects.toThrow('QR_MODIFIER_ROLLBACK_PENDING_SELECTION');
      await observe.query('ROLLBACK');
      await beginRollback();
      await observe.query("update qr_private.requests set items=jsonb_build_array(jsonb_build_object('modifier_option_ids','[]'::jsonb)),payload=jsonb_build_array(jsonb_build_object('modifier_option_ids','[]'::jsonb)) where branch_id=$1 and status='pending'",[branch]);
      await expect(observe.query(rollback)).rejects.toThrow('QR_MODIFIER_ROLLBACK_PENDING_SELECTION');
      await observe.query('ROLLBACK');
      expect((await seed.query("select count(*)::int n from qr_private.requests where branch_id=$1 and status='pending'",[branch])).rows[0].n).toBe(2);
      // Resolve only the synthetic pending requests via the legitimate staff
      // rejection route. Then post the previously accepted real native bill.
      await staff.query('BEGIN');await identity(staff,operator);
      expect(await read(staff,'select public.qr_review($1,false,$2) result',[stale.id,t1])).toMatchObject({status:'rejected'});
      expect(await read(staff,'select public.qr_review($1,false,$2) result',[first.id,t3])).toMatchObject({status:'rejected'});
      expect(await read(staff,'select public.send_to_kitchen($1,null::uuid) result',[approval.order_id])).toMatchObject({success:true});
      const preview=await read(staff,'select public.get_order_settlement_preview($1) result',[approval.order_id]);
      expect(preview).toMatchObject({success:true,total:26});
      const sale=await read(staff,"select public.process_sale_idempotent($1,$2,$3,$4,null,null,26,0,'amount',0,0,26,26,'cash','completed',$5::jsonb,$6,'dine_in',$7,$8,1) result",['sale:'+id(),'BILL-'+marker,branch,wh,JSON.stringify(preview.items),shift,t2,approval.order_id]);
      expect(sale).toMatchObject({success:true,sale_id:expect.any(String)});
      await staff.query('COMMIT');
      const snapshot=()=>read(seed,`select jsonb_build_object(
        'requests',(select jsonb_agg(to_jsonb(r) order by r.id) from qr_private.requests r where r.branch_id=$1),
        'orders',(select jsonb_agg(to_jsonb(o) order by o.id) from public.orders o where o.branch_id=$1),
        'order_items',(select jsonb_agg(to_jsonb(i) order by i.id) from public.order_items i where i.order_id=$2),
        'sales',(select jsonb_agg(to_jsonb(s) order by s.id) from public.sales s where s.branch_id=$1),
        'sale_items',(select jsonb_agg(to_jsonb(i) order by i.id) from public.sale_items i where i.sale_id=$3),
        'journals',(select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_entries j where j.branch_id=$1),
        'journal_lines',(select jsonb_agg(to_jsonb(l) order by l.id) from public.journal_entry_lines l join public.journal_entries j on j.id=l.journal_entry_id where j.branch_id=$1),
        'shift_ops',(select jsonb_agg(to_jsonb(o) order by o.id) from public.shift_operations o where o.shift_id=$4)
        ) result`,[branch,approval.order_id,sale.sale_id,shift]);
      const posted=await snapshot();
      expect(posted.sale_items).toEqual(expect.arrayContaining([expect.objectContaining({modifier_option_ids:selected,modifiers_snapshot:expect.any(Array)})]));
      const gl=(await seed.query("select coalesce(sum(l.debit-l.credit),0) balance from public.journal_entries j join public.journal_entry_lines l on l.journal_entry_id=j.id where j.branch_id=$1 and j.reference_type='sale' and j.reference_id=$2",[branch,sale.sale_id])).rows[0];
      expect(Number(gl.balance)).toBeCloseTo(0,5);
      expect((await seed.query("select count(*)::int n from qr_private.requests where branch_id=$1 and status='pending'",[branch])).rows[0].n).toBe(0);
      await beginRollback();await observe.query(rollback);await observe.query('COMMIT');
      expect(await snapshot()).toEqual(posted);
      expect((await seed.query("select to_regprocedure('qr_private.customer_modifier_catalog_v1(uuid,uuid)') is null removed")).rows[0].removed).toBe(true);
      await guestA.query('BEGIN');await identity(guestA,null);
      const legacyMenu=await read(guestA,'select public.qr_public_catalog($1) result',[token]);
      expect(legacyMenu.products).toEqual([]);
      await guestA.query('COMMIT');
      // The original migration-installed definitions and exact ACL are restored
      // by the existing isolated test cleanup, not by applying production SQL.

    }finally{
      await Promise.all([editor,staff,guestA,guestB,observe].map(c=>c.query('ROLLBACK').catch(()=>{})));
      await Promise.allSettled(captured);
      try {
        if(committed){
          await restore();
          await seed.query("select set_config('app.user_id',$1,false),set_config('app.jwt',$2,false),set_config('request.jwt.claims',$2,false)",[admin,JSON.stringify({sub:admin,role:'authenticated'})]);
          const cleanup=await read(seed,"select public.super_admin_delete_organization($1,'CI modifier race','DELETE') result",[org]);
          expect(cleanup).toMatchObject({success:true});
        }else await seed.query('ROLLBACK').catch(()=>{});
      }finally{await Promise.all(clients.map(c=>c.end()));}
    }
  },45000);
});
