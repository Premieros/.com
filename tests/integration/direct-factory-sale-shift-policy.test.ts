import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);

(local?it:it.skip)('explicitly shiftless factory direct sales post once for a normal cashier, retain restaurant and unknown-settings guards',async()=>{
  const db=new Client({connectionString:url});await db.connect();
  const q=(sql:string,params:unknown[]=[])=>db.query(sql,params);
  const rpc=async(sql:string,params:unknown[]=[]) => (await q(sql,params)).rows[0].result;
  try {
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('BEGIN');
    const org=randomUUID(),branch=randomUUID(),warehouse=randomUUID(),admin=randomUUID(),actor=randomUUID(),product=randomUUID(),tag=randomUUID();
    const profile={capabilities:['wholesale_sales','raw_materials']};
    await q("insert into public.organizations(id,name,slug,business_type,business_profile) values($1,'CI Factory',$2,'food_manufacturing',$3::jsonb)",[org,tag,JSON.stringify(profile)]);
    await q("insert into public.branches(id,name,is_active,organization_id) values($1,'CI Factory branch',true,$2)",[branch,org]);
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
    await q("update public.roles set permissions=(coalesce(permissions,'[]'::jsonb)-'shifts.manage')||$1::jsonb where role='cashier'",[JSON.stringify(['pos.view','pos.order.create','pos.payment.take'])]);
    await q("select set_config('app.register_branch','on',true)");
    for(const [id,role] of [[admin,'super_admin'],[actor,'cashier']]){
      const email=id+'@ci.invalid';
      await q('insert into auth.users(id,email) values($1,$2)',[id,email]);
      await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI user',$3,$4,true)",[id,email,role,branch]);
    }
    await q("select set_config('app.register_branch','off',true)");
    const claimant=(id:string)=>q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
    await claimant(admin);
    await q("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI Factory warehouse',$2,true,true)",[warehouse,branch]);
    await q("insert into public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) values($1,false,0,false) on conflict(branch_id) do update set tax_enabled=false,tax_rate=0,allow_negative_stock=false,updated_at=now()",[branch]);
    await q('select public.seed_account_mappings($1)',[branch]);
    await q("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,'CI Factory item',$2,5,20,20,true,'ready',$3)",[product,'FAC-'+tag,branch]);
    const purchase=await rpc("select public.process_purchase($1,null,$2,$3,25,0,0,25,25,'cash','completed','CI synthetic factory seed',jsonb_build_array(jsonb_build_object('product_id',$4::text,'quantity',5,'unit_cost',5,'unit_name','piece','batch_number',$5::text))) result",['PUR-'+tag,branch,warehouse,product,'B-'+tag]);
    expect(purchase?.success,JSON.stringify(purchase)).toBe(true);
    await claimant(actor);
    expect((await q("select public.can_permission('pos.payment.take') pay, public.can_permission('shifts.manage') manage, public.is_pos_admin() admin")).rows[0]).toEqual({pay:true,manage:false,admin:false});
    expect((await q("select count(*)::int n from public.shifts where branch_id=$1 and status='open'",[branch])).rows[0].n).toBe(0);
    const items=JSON.stringify([{product_id:product,quantity:1,unit_name:'piece',discount_amount:0,modifier_option_ids:[]}]);
    const directSql="select public.process_sale_idempotent($1,$2,$3,$4,null,$5,20,0,'amount',0,0,20,20,$6,'completed',$7::jsonb,null,'takeaway',null,null,1) result";
    const splitSql="select public.process_sale_split_idempotent($1,$2,$3,$4,null,$5,20,0,'amount',0,0,20,$6::jsonb,'completed',$7::jsonb,null,'takeaway',null,null,1) result";
    const ids:string[]=[];
    for(const [sql,tender] of [[directSql,'cash'],[directSql,'card'],[splitSql,JSON.stringify([{payment_method:'cash',amount:8},{payment_method:'card',amount:12}])]]){
      const params=['sale:'+randomUUID(),'INV-'+randomUUID(),branch,warehouse,actor,tender,items];
      await q('SET LOCAL ROLE authenticated');
      try{
        const first=await rpc(sql,params);expect(first?.success,JSON.stringify(first)).toBe(true);expect(first.sale_id).toBeTruthy();ids.push(first.sale_id);
        const again=await rpc(sql,params);expect(again).toMatchObject({success:true,idempotent_replay:true,sale_id:first.sale_id});
      } finally { await q('RESET ROLE'); }
    }
    expect((await q('select count(*)::int n from public.sales where id=any($1::uuid[])',[ids])).rows[0].n).toBe(3);
    expect((await q('select quantity::float8 qty from public.inventory where warehouse_id=$1 AND product_id=$2',[warehouse,product])).rows[0].qty).toBe(2);
    expect((await q('select count(*)::int n from public.shift_operations where reference_id=any($1::uuid[])',[ids])).rows[0].n).toBe(0);
    const summary=(await q(`select coalesce(sum(l.debit-l.credit),0)::float8 balance,
      coalesce(sum(l.debit-l.credit) filter(where l.account_id=public.resolve_account_key($1,'cash')),0)::float8 cash,
      coalesce(sum(l.debit-l.credit) filter(where l.account_id=public.resolve_account_key($1,'bank')),0)::float8 bank
      from public.journal_entries j join public.journal_entry_lines l on l.journal_entry_id=j.id
      where j.branch_id=$1 and j.reference_id=any($2::uuid[]) and j.reference_type in ('sale','sale_split_tender_reclass')`,[branch,ids])).rows[0];
    expect(summary).toEqual({balance:0,cash:28,bank:32});
    // The policy applies only when the active server-side profile explicitly
    // confirms a manufacturing sales desk without shifts.
    for(const [type,profile] of [['food_manufacturing',{capabilities:['wholesale_sales','shifts']}],['food_manufacturing',{}],['restaurant',{capabilities:['wholesale_sales']}]] as const){
      await claimant(admin);
      await q('update public.organizations set business_type=$1,business_profile=$2::jsonb where id=$3',[type,JSON.stringify(profile),org]);
      await claimant(actor);await q('SET LOCAL ROLE authenticated');
      try {const denied=await rpc(directSql,['sale:'+randomUUID(),'DENIED-'+randomUUID(),branch,warehouse,actor,'cash',items]);expect(denied).toMatchObject({success:false,error:'NO_OPEN_SHIFT'});} finally{await q('RESET ROLE');}
    }
    expect((await q('select count(*)::int n from public.sales where branch_id=$1',[branch])).rows[0].n).toBe(3);
    expect((await q('select quantity::float8 qty from public.inventory where warehouse_id=$1 AND product_id=$2',[warehouse,product])).rows[0].qty).toBe(2);
  } finally {await q('ROLLBACK');await db.end();}
},30000);
