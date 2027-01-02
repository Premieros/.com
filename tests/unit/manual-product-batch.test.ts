// @vitest-environment node
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {expect,it} from 'vitest';
import {validateManualRows} from '@/features/catalog/manualProductBatch';
const branch='10000000-0000-0000-0000-000000000001',other='10000000-0000-0000-0000-000000000002',category='10000000-0000-0000-0000-000000000003',category2='10000000-0000-0000-0000-000000000004',foreign='10000000-0000-0000-0000-000000000005';
const row={name:'Water',price:'5.70',categoryId:category,barcode:'000123'};
it('validates explicit price, per-row category, Arabic digits, leading zeroes and duplicate manual barcodes',()=>{
 expect(validateManualRows([row,{...row,barcode:'',categoryId:category2,price:'١٢٫٥٠'}],new Set([category,category2]))).toEqual({rows:[{name:'Water',price:5.7,category_id:category,barcode:'000123'},{name:'Water',price:12.5,category_id:category2,barcode:null}],errors:{}});
 for(const [changed,error] of [[{categoryId:''},'CATEGORY_REQUIRED'],[{categoryId:foreign},'INVALID_CATEGORY'],[{price:''},'INVALID_PRICE'],[{price:'1.234'},'INVALID_PRICE'],[{price:'Infinity'},'INVALID_PRICE'],[{barcode:'abc'},'INVALID_BARCODE']] as const)expect(validateManualRows([{...row,...changed}],new Set([category])).errors[0]).toBe(error);
 expect(validateManualRows([row,{...row,barcode:'٠٠٠١٢٣'}],new Set([category])).errors[1]).toBe('DUPLICATE_BARCODE');
});
it('real isolated SQL validates whole batch, generates only blank, preserves same operation and rolls back on late failure',async()=>{
 const db=new PGlite(),actor='10000000-0000-0000-0000-000000000099',id='10000000-0000-0000-0000-000000000101',id2='10000000-0000-0000-0000-000000000102';
 try{
  await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE SCHEMA auth;CREATE SCHEMA private;GRANT USAGE ON SCHEMA private,auth TO authenticated;
   CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${actor}'::uuid $$;
   CREATE FUNCTION public.can_permission(n text) RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('test.allowed',true)='yes' $$;
   CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='${branch}'::uuid $$;
   CREATE TABLE public.branches(id uuid PRIMARY KEY,is_active boolean);
   CREATE TABLE public.users(id uuid PRIMARY KEY,is_active boolean,role text);
   CREATE TABLE public.categories(id uuid PRIMARY KEY,branch_id uuid);
   CREATE TABLE public.products(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),branch_id uuid,barcode text,sku text,name text,category_id uuid,price numeric,cost numeric);
   CREATE TABLE public.product_units(product_id uuid,barcode text,unit_name text,is_base boolean);
   INSERT INTO public.branches VALUES('${branch}',true),('${other}',true);INSERT INTO public.users VALUES('${actor}',true,'super_admin');
   INSERT INTO public.categories VALUES('${category}','${branch}'),('${category2}','${branch}'),('${foreign}','${other}');
   INSERT INTO public.products(branch_id,barcode,sku,name) VALUES('${branch}','900001','900002','Original'),('${other}','000123',null,'Foreign');
   INSERT INTO public.product_units SELECT id,'900003','piece',true FROM public.products WHERE name='Original';
   CREATE FUNCTION public.create_product(p_name text,p_branch_id uuid,p_barcode text,p_category_id uuid,p_sale_price numeric,p_cost_price numeric,p_wholesale_price numeric,p_units jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$DECLARE v_id uuid;BEGIN IF p_name='Rejected' THEN RETURN '{"success":false}'::jsonb;END IF;
    INSERT INTO public.products(branch_id,barcode,name,category_id,price,cost) VALUES(p_branch_id,p_barcode,p_name,p_category_id,p_sale_price,p_cost_price) RETURNING id INTO v_id;
    INSERT INTO public.product_units VALUES(v_id,NULL,p_units->0->>'unit_name',(p_units->0->>'is_base')::boolean);RETURN jsonb_build_object('success',true,'product_id',v_id);END$$;`);
  await db.exec(readFileSync(new URL('../../supabase/migrations/20261230104459_optional_pos_barcode_guard.sql',import.meta.url),'utf8'));
  await db.exec(readFileSync(new URL('../../supabase/migrations/20261230104500_manual_product_batch.sql',import.meta.url),'utf8'));
  const rows=[{name:'Water',price:5.7,category_id:category,barcode:'000123'},{name:'Milk',price:12.5,category_id:category2,barcode:null}];
  const run=async(items:unknown[]=rows,request=id,target=branch)=>(await db.query<{result: {success:boolean;error?:string;row?:number;rows?: {product_id:string;barcode:string}[]}}>('select public.create_manual_product_batch($1,$2,$3::jsonb) result',[target,request,JSON.stringify(items)])).rows[0].result;
  await db.exec('SET ROLE anon');await expect(run()).rejects.toThrow(/permission denied/);
  await db.exec('SET ROLE authenticated');await expect(run()).rejects.toThrow('MANUAL_BATCH_NOT_AUTHORIZED');await db.exec("SET test.allowed='yes'");await expect(run(rows,id,other)).rejects.toThrow('MANUAL_BATCH_NOT_AUTHORIZED');
  expect(await run()).toMatchObject({success:false,error:'BARCODE_GUARD_REQUIRED'});
  expect((await db.query<{result:{success:boolean;enabled:boolean}}>('SELECT public.enable_pos_barcode_guard($1,$1,\'ENABLE_POS_BARCODE_GUARD\') result',[branch])).rows[0].result).toMatchObject({success:true,enabled:true});
  expect(await run([rows[0],{...rows[1],category_id:''}])).toMatchObject({success:false,error:'CATEGORY_REQUIRED',row:2});
  expect(await run([rows[0],{...rows[1],category_id:foreign}])).toMatchObject({success:false,error:'INVALID_CATEGORY',row:2});
  for(const barcode of ['000123','900001','900002','900003'])expect(await run([rows[0],{...rows[1],barcode}])).toMatchObject({success:false,error:'DUPLICATE_BARCODE',row:2});
  expect(await run([rows[0],{...rows[1],price:1.001}])).toMatchObject({success:false,error:'INVALID_PRICE',row:2});
  expect(await run([rows[0],{...rows[1],name:'Rejected'}])).toMatchObject({success:false,error:'CREATE_FAILED',row:2});
  await db.exec('RESET ROLE');expect((await db.query('select count(*)::int n from public.products')).rows[0]).toEqual({n:2});await db.exec('SET ROLE authenticated');
  const result=await run();expect(result.success).toBe(true);expect(result.rows?.[0].barcode).toBe('000123');expect(result.rows?.[1].barcode).toMatch(/^\d{13}$/);expect(result.rows?.[1].barcode).not.toBe('000123');expect(await run()).toEqual(result);
  expect(await run([{...rows[0],name:'Different'},rows[1]])).toMatchObject({success:false,error:'REQUEST_CHANGED'});
  expect(await run(rows,id2)).toMatchObject({success:false,error:'DUPLICATE_BARCODE',row:1});
  await db.exec('RESET ROLE');expect((await db.query('select name,barcode,price::float8,category_id from public.products where branch_id=$1 and name in (\'Water\',\'Milk\') order by name',[branch])).rows).toEqual([{name:'Milk',barcode:result.rows?.[1].barcode,price:12.5,category_id:category2},{name:'Water',barcode:'000123',price:5.7,category_id:category}]);
  expect((await db.query('select count(*)::int n from private.manual_product_batch_receipts')).rows[0]).toEqual({n:1});
  await db.exec(readFileSync(new URL('../../scripts/db/rollback/20261230104500_manual_product_batch_reverse.sql',import.meta.url),'utf8'));
  expect((await db.query("select to_regprocedure('public.create_manual_product_batch(uuid,uuid,jsonb)') is null removed")).rows[0]).toEqual({removed:true});
  expect((await db.query('select count(*)::int n from public.products')).rows[0]).toEqual({n:4});
 }finally{await db.close();}
},20000);
