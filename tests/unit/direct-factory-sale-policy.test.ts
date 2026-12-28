import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { explicitShiftlessFactoryRuntime } from '@/features/pos/services/directFactorySalePolicy';

const db=new PGlite();
afterAll(()=>db.close());
const file='supabase/migrations/20261228124545_direct_factory_sale_shift_policy.sql';

describe('explicit factory profile and guarded migration',()=>{
  it('only trusts explicit wholesale factory capabilities without shifts',()=>{
    expect(explicitShiftlessFactoryRuntime({business_type:'food_manufacturing',business_profile:{capabilities:['wholesale_sales','raw_materials']}})).toBe(true);
    expect(explicitShiftlessFactoryRuntime({business_type:'carton_manufacturing',business_profile:{capabilities:['wholesale_sales']}})).toBe(true);
    for(const value of [null,{}, {business_type:'restaurant',business_profile:{capabilities:['wholesale_sales']}}, {business_type:'food_manufacturing',business_profile:{capabilities:['wholesale_sales','shifts']}}, {business_type:'food_manufacturing',business_profile:{capabilities:'wholesale_sales'}}, {business_type:'food_manufacturing',business_profile:{capabilities:['wholesale_sales',null]}}]) expect(explicitShiftlessFactoryRuntime(value)).toBe(false);
  });
  it('applies the exact one-marker patch on a synthetic core and preserves linked, malformed, disabled and normal guards',async()=>{
    await db.exec(`
      CREATE TABLE public.organizations(id uuid primary key,business_type text,business_profile jsonb,is_active boolean);
      CREATE TABLE public.branches(id uuid primary key,organization_id uuid,is_active boolean);
      CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql AS $$select $1='pos.payment.take'$$;
      CREATE FUNCTION public.is_pos_admin() RETURNS boolean LANGUAGE sql AS $$select false$$;
      CREATE FUNCTION public._process_sale_core(p_invoice_number text,p_branch_id uuid,p_warehouse_id uuid,p_customer_id uuid,p_salesperson_id uuid,p_subtotal numeric,p_discount_amount numeric,p_discount_type text,p_tax_amount numeric,p_bonus_amount numeric,p_total numeric,p_paid_amount numeric,p_payment_method text,p_status text,p_items jsonb,p_shift_id uuid,p_order_type text,p_table_id uuid,p_order_id uuid,p_guest_count integer)
      RETURNS jsonb LANGUAGE plpgsql AS $fn$ BEGIN
        IF public.can_permission('pos.payment.take') AND NOT public.can_permission('shifts.manage') AND NOT public.is_pos_admin() THEN
          RETURN jsonb_build_object('success',false,'error','NO_OPEN_SHIFT');
        END IF;
        RETURN jsonb_build_object('success',true);
      END $fn$;
      INSERT INTO public.organizations VALUES ('00000000-0000-0000-0000-000000000001','food_manufacturing','{"capabilities":["wholesale_sales"]}',true);
      INSERT INTO public.branches VALUES ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000001',true);
    `);
    const run=async(orderType:string|null='takeaway',shift:string|null=null,table:string|null=null,order:string|null=null)=>(await db.query<{r:{success:boolean,error?:string}}>(`select public._process_sale_core('test','00000000-0000-0000-0000-000000000002',null,null,null,0,0,'amount',0,0,0,0,'cash','completed','[]'::jsonb,$1::uuid,$2,$3::uuid,$4::uuid,1) r`,[shift,orderType,table,order])).rows[0].r;
    expect(await run()).toMatchObject({success:false});
    await db.exec(readFileSync(file,'utf8'));
    expect(await run()).toEqual({success:true});
    const id='00000000-0000-0000-0000-000000000003';
    for(const result of [await run(null),await run('dine_in'),await run('takeaway',id),await run('takeaway',null,id),await run('takeaway',null,null,id)])expect(result).toMatchObject({success:false,error:'NO_OPEN_SHIFT'});
    for(const [type,profile] of [['restaurant',{capabilities:['wholesale_sales']}],['food_manufacturing',{capabilities:['wholesale_sales','shifts']}],['food_manufacturing',{}],['food_manufacturing',{capabilities:'wholesale_sales'}],['food_manufacturing',{capabilities:['wholesale_sales',null]}]] as const){
      await db.query('update public.organizations set business_type=$1,business_profile=$2::jsonb',[type,JSON.stringify(profile)]);
      expect(await run()).toMatchObject({success:false,error:'NO_OPEN_SHIFT'});
    }
    await db.exec(`UPDATE public.organizations SET business_type='food_manufacturing', business_profile='{"capabilities":["wholesale_sales"]}';UPDATE public.branches SET is_active=false;`);
    expect(await run()).toMatchObject({success:false,error:'NO_OPEN_SHIFT'});
  },20000);
});
