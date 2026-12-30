import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';

const connectionString = process.env.SUPABASE_DB_URL;
if (!connectionString) throw new Error('SUPABASE_DB_URL is required for integration tests');

describe('future POS fallback raw count unit', () => {
  const client = new Client({ connectionString });
  beforeAll(async () => { await client.connect(); });
  afterAll(async () => { await client.end(); });

  it('creates count-unit product/modifier fallback once, keeps existing units and allows a raw purchase', async () => {
    const [org, branch, warehouse, actor, product, legacyProduct, configuredProduct, legacyRaw, configuredRaw, group, option] = Array.from({length:11},()=>randomUUID());
    const token = randomUUID().replace(/-/g,'').slice(0,12);
    const autoCode = (id:string) => 'AUTO-PROD-'+id.replace(/-/g,'');
    await client.query('BEGIN');
    try {
      await client.query(`insert into public.roles(role,name_ar,name_en,permissions,scope,is_active)
       values('super_admin','مدير النظام','Super Admin','[]'::jsonb,'global',true) on conflict(role) do nothing`);
      await client.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[org,'CI Fallback','ci-fallback-'+token]);
      await client.query('insert into public.branches(id,name,is_active,organization_id) values($1,$2,true,$3)',[branch,'CI Fallback',org]);
      await client.query('insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())',[actor,`ci-fallback-${token}@ci.invalid`]);
      await client.query("select set_config('app.register_branch','on',true)");
      await client.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI Fallback','super_admin',$3,true)",[actor,`ci-fallback-${token}@ci.invalid`,branch]);
      await client.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('app.register_branch','off',true)",[actor,JSON.stringify({sub:actor,role:'authenticated'})]);
      await client.query("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI Warehouse',$2,true,true)",[warehouse,branch]);
      await client.query("select public.seed_account_mappings($1)",[branch]);
      const countUnit=(await client.query("select id,name,symbol from public.measurement_units where code='UNIT' and is_active")).rows[0];
      const existingUnit=(await client.query("select id from public.measurement_units where code='KG' and is_active")).rows[0];
      expect(countUnit).toBeDefined(); expect(existingUnit).toBeDefined();
      for(const [i,id] of [product,legacyProduct,configuredProduct].entries()) {
        await client.query("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,$2,$3,0,15,15,true,'manufactured',$4)",[id,'CI Fallback '+i,`CI-FB-${token}-${i}`,branch]);
      }
      await client.query("insert into public.raw_materials(id,code,name,unit_id,category,min_stock,default_cost,is_active,branch_id) values($1,$2,'CI Legacy',null,'POS_AUTO',0,0,true,$3),($4,$5,'CI Configured',$6,'POS_AUTO',0,0,true,$3)",[legacyRaw,autoCode(legacyProduct),branch,configuredRaw,autoCode(configuredProduct),existingUnit.id]);
      const ensureProduct = async (id:string) => (await client.query('select public._ensure_pos_fallback_product_raw($1,$2) id',[id,branch])).rows[0].id;
      const rawId=await ensureProduct(product);
      expect(await ensureProduct(product)).toBe(rawId);
      expect(await ensureProduct(legacyProduct)).toBe(legacyRaw);
      expect(await ensureProduct(configuredProduct)).toBe(configuredRaw);
      const rows=(await client.query('select id,unit_id from public.raw_materials where id=any($1::uuid[])',[ [rawId,legacyRaw,configuredRaw] ])).rows;
      expect(rows).toEqual(expect.arrayContaining([{id:rawId,unit_id:countUnit.id},{id:legacyRaw,unit_id:null},{id:configuredRaw,unit_id:existingUnit.id}]));
      const recipe=(await client.query('select r.yield_quantity::float8 yield,i.quantity::float8 quantity from public.recipes r join public.recipe_items i on i.recipe_id=r.id where r.product_id=$1 and i.raw_material_id=$2',[product,rawId])).rows;
      expect(recipe).toEqual([{yield:1,quantity:1}]);
      await client.query("insert into public.product_modifier_groups(id,branch_id,product_id,name) values($1,$2,$3,'CI Group')",[group,branch,product]);
      await client.query("insert into public.product_modifier_options(id,branch_id,group_id,name,price_delta) values($1,$2,$3,'CI Extra',2)",[option,branch,group]);
      const modRaw=(await client.query('select public._ensure_pos_fallback_modifier_raw($1,$2) id',[option,branch])).rows[0].id;
      expect((await client.query('select unit_id from public.raw_materials where id=$1',[modRaw])).rows[0].unit_id).toBe(countUnit.id);
      expect((await client.query('select public._ensure_pos_fallback_modifier_raw($1,$2) id',[option,branch])).rows[0].id).toBeNull();
      expect((await client.query('select quantity_delta::float8 quantity from public.product_modifier_inventory_effects where option_id=$1 and raw_material_id=$2',[option,modRaw])).rows).toEqual([{quantity:1}]);
      const purchase=(await client.query(`select public.process_purchase(
        $1,null,$2,$3,40,0,0,40,40,'cash','completed','CI raw purchase',
        jsonb_build_array(jsonb_build_object('raw_material_id',$4::text,'quantity',20,'unit_cost',2,'unit_name',$5::text,'batch_number',$6::text))
      ) result`,[`PUR-FB-${token}`,branch,warehouse,rawId,countUnit.name,`RB-${token}`])).rows[0].result;
      expect(purchase?.success).toBe(true);
      expect(Number((await client.query('select coalesce(sum(quantity),0) qty from public.raw_material_batches where raw_material_id=$1 and branch_id=$2 and warehouse_id=$3',[rawId,branch,warehouse])).rows[0].qty)).toBe(20);
    } finally { await client.query('ROLLBACK'); }
  });
});
