// @vitest-environment node
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {expect,it} from 'vitest';
import {makeImageReviewRows,isReviewRowValid} from '@/lib/ocr/imageReviewModel';
import {parseImageReviewRows} from '@/lib/ocr/imageReviewRows';
import {appendCatalogImageRows} from '@/features/catalog/catalogImageDraft';

it('reads leading codes and unit before/after selling price; incomplete or duplicate rows stay uncommittable',()=>{
 const rows=makeImageReviewRows(parseImageReviewRows('001234 Sugar kg 12.50\nSKU B7 Pasta 30 pack\nMilk 9','catalog').rows,[]);
 expect(rows[0]).toMatchObject({code:'001234',name:'sugar',unit:'kg',price:'12.50'});
 expect(rows[1]).toMatchObject({code:'b7',name:'pasta',unit:'pack',price:'30'});
 expect(isReviewRowValid(rows[2],[],'catalog')).toBe(false);
 expect(appendCatalogImageRows([],rows)).toBeNull();
 const corrected={...rows[2],code:'MILK',unit:'liter'};
 const draft=appendCatalogImageRows([], [rows[0],rows[1],corrected]);
 expect(draft).toEqual([{code:'001234',name:'sugar',unit:'kg',price:12.5},{code:'b7',name:'pasta',unit:'pack',price:30},{code:'MILK',name:'milk',unit:'liter',price:9}]);
 expect(appendCatalogImageRows(draft!,[{...corrected,code:'milk'}])).toBeNull();
 expect(appendCatalogImageRows([], [{...corrected,unit:'unknown'}])).toBeNull();
});
it('native candidate enforces actor and branch, validates all rows, keeps existing codes, preserves reviewed unit, and rolls back failed new batch',async()=>{
 const db=new PGlite();
 const branch='10000000-0000-0000-0000-000000000001',other='10000000-0000-0000-0000-000000000002',category='10000000-0000-0000-0000-000000000003',otherCategory='10000000-0000-0000-0000-000000000004';
 try{
  await db.exec(`
   CREATE ROLE anon;
   CREATE ROLE authenticated;
   CREATE SCHEMA auth;
   GRANT USAGE ON SCHEMA auth TO authenticated;
   CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '10000000-0000-0000-0000-000000000099'::uuid $$;
   CREATE FUNCTION public.can_permission(n text) RETURNS boolean LANGUAGE sql AS $$ SELECT CASE WHEN n='products.view' THEN current_setting('test.view_allowed',true)='yes' WHEN n='products.create' THEN current_setting('test.create_allowed',true)='yes' WHEN n='products.import' THEN current_setting('test.import_allowed',true)='yes' ELSE false END $$;
   CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='${branch}'::uuid $$;
   CREATE TABLE public.categories(id uuid,branch_id uuid);
   CREATE TABLE public.products(id uuid DEFAULT gen_random_uuid(),branch_id uuid,barcode text,sku text,name text,price numeric,cost numeric,units jsonb);
   GRANT SELECT ON public.categories,public.products TO authenticated;
   INSERT INTO public.categories VALUES ('${category}','${branch}'),('${otherCategory}','${other}');
   INSERT INTO public.products(branch_id,barcode,sku,name) VALUES ('${branch}',null,'Keep','Original'),('${other}','001234',null,'Foreign');
   CREATE FUNCTION public.create_product(p_name text,p_branch_id uuid,p_sku text,p_category_id uuid,p_sale_price numeric,p_cost_price numeric,p_wholesale_price numeric,p_units jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
    DECLARE new_id uuid;
    BEGIN
     IF p_name='Rejected' THEN RETURN '{"success":false}'::jsonb; END IF;
     INSERT INTO public.products(branch_id,sku,name,price,cost,units) VALUES(p_branch_id,p_sku,p_name,p_sale_price,p_cost_price,p_units) RETURNING id INTO new_id;
     RETURN jsonb_build_object('success',true,'product_id',new_id);
    END $$;
  `);
  const candidate=readFileSync(new URL('../../scripts/db/candidates/premier_catalog_image_batch_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8');
  const canonical=readFileSync(new URL('../../supabase/migrations/20261227211605_premier_catalog_image_product_batch.sql',import.meta.url),'utf8');
  expect(canonical).toBe(candidate);await db.exec(canonical);
  const rows=[{name:'Sugar',code:'001234',unit:'kg',price:12.5},{name:'Rename',code:'keep',unit:'carton',price:9}];
  const run=async(target=branch,cat:string|null=category,items=rows)=>(await db.query<{r:{status:string;code:string}[]}>('SELECT public.create_catalog_image_product_batch($1,$2,$3) AS r',[target,cat,JSON.stringify(items)])).rows[0].r;
  await db.exec('SET ROLE anon');await expect(run()).rejects.toThrow(/permission denied/);
  await db.exec('SET ROLE authenticated');await expect(run()).rejects.toThrow('CATALOG_IMAGE_NOT_AUTHORIZED');
  await db.exec("SET test.create_allowed='yes'");await expect(run()).rejects.toThrow('CATALOG_IMAGE_NOT_AUTHORIZED');
  await db.exec("SET test.import_allowed='yes'");await expect(run()).rejects.toThrow('CATALOG_IMAGE_NOT_AUTHORIZED');await db.exec("SET test.view_allowed='yes'");await expect(run(other)).rejects.toThrow('CATALOG_IMAGE_NOT_AUTHORIZED');
  await expect(run(branch,otherCategory)).rejects.toThrow('CATALOG_IMAGE_INVALID_CATEGORY');
  await expect(run(branch,category,[rows[0],{...rows[0],code:'001234'}])).rejects.toThrow('CATALOG_IMAGE_INVALID_PRICE_OR_DUPLICATE');
  await expect(run(branch,category,[rows[0],{code:'REJECT',name:'Rejected',unit:'piece',price:1}])).rejects.toThrow('CATALOG_IMAGE_CREATE_FAILED');
  expect((await db.query('SELECT name FROM public.products WHERE sku=\'001234\'')).rows).toEqual([]);
  expect((await run()).map(r=>r.status)).toEqual(['added','existing']);expect((await run()).map(r=>r.status)).toEqual(['existing','existing']);
  expect((await db.query('SELECT name,units->0->>\'unit_name\' AS unit,price::text,cost::text FROM public.products WHERE branch_id=$1 AND sku=\'001234\'',[branch])).rows).toEqual([{name:'Sugar',unit:'kg',price:'12.5',cost:'0'}]);
  expect((await db.query('SELECT name FROM public.products WHERE sku=\'Keep\'')).rows).toEqual([{name:'Original'}]);
  await db.exec('RESET ROLE');
  await db.exec(readFileSync(new URL('../../scripts/db/rollback/20261227211605_premier_catalog_image_product_batch_reverse.sql',import.meta.url),'utf8'));
  expect((await db.query("SELECT to_regprocedure('public.create_catalog_image_product_batch(uuid,uuid,jsonb)') IS NULL AS removed")).rows).toEqual([{removed:true}]);
  expect((await db.query("SELECT name FROM public.products WHERE sku='001234'")).rows).toEqual([{name:'Sugar'}]);
 }finally{await db.close();}
},20000);
