-- OPERATOR ONLY: writes labeled synthetic master data; never a migration or CI deploy input.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
CREATE TEMP TABLE crafty_import_target(org_id uuid NOT NULL,org_slug text NOT NULL,branch_id uuid NOT NULL) ON COMMIT DROP;
INSERT INTO pg_temp.crafty_import_target VALUES ('__CRAFTY_ORG_ID__'::uuid,'__CRAFTY_ORG_SLUG__','__CRAFTY_BRANCH_ID__'::uuid);
CREATE OR REPLACE FUNCTION pg_temp.crafty_target_branch() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT branch_id FROM pg_temp.crafty_import_target';
CREATE OR REPLACE FUNCTION pg_temp.crafty_demo_id(fixture_id text) RETURNS uuid LANGUAGE sql STABLE
AS 'SELECT md5(pg_temp.crafty_target_branch()::text || '':crafty-demo:v1:'' || fixture_id)::uuid';
-- Refuse to operate if ordinary inserts/branch moves would not be serialized by
-- the organization and branch row locks below. Do not substitute global write locks.
DO $crafty_fk$
DECLARE expected record;
BEGIN
 IF current_setting('session_replication_role') <> 'origin' THEN
   RAISE EXCEPTION 'CRAFTY_FK_ENFORCEMENT_DISABLED';
 END IF;
 FOR expected IN SELECT * FROM (VALUES
   ('public.branches'::regclass,'organization_id','public.organizations'::regclass),
   ('public.products'::regclass,'branch_id','public.branches'::regclass),
   ('public.raw_materials'::regclass,'branch_id','public.branches'::regclass),
   ('public.customers'::regclass,'branch_id','public.branches'::regclass),
   ('public.suppliers'::regclass,'branch_id','public.branches'::regclass),
   ('public.categories'::regclass,'branch_id','public.branches'::regclass),
   ('public.recipes'::regclass,'branch_id','public.branches'::regclass),
   ('public.sales'::regclass,'branch_id','public.branches'::regclass),
   ('public.purchases'::regclass,'branch_id','public.branches'::regclass)
 ) AS requirements(child,child_col,parent) LOOP
  IF NOT EXISTS (
   SELECT 1
   FROM pg_catalog.pg_constraint c
   JOIN pg_catalog.pg_attribute child ON child.attrelid=c.conrelid AND child.attnum=c.conkey[1]
   JOIN pg_catalog.pg_attribute parent ON parent.attrelid=c.confrelid AND parent.attnum=c.confkey[1]
   WHERE c.contype='f' AND c.conrelid=expected.child AND child.attname=expected.child_col
    AND c.confrelid=expected.parent AND parent.attname='id'
    AND cardinality(c.conkey)=1 AND cardinality(c.confkey)=1
    AND c.convalidated AND NOT c.condeferrable
    AND (SELECT count(*) FROM pg_catalog.pg_trigger ti WHERE ti.tgconstraint=c.oid
      AND ti.tgrelid=c.conrelid AND ti.tgenabled IN ('O','A'))=2
  ) THEN RAISE EXCEPTION 'CRAFTY_MISSING_IMMEDIATE_SCOPE_FK: %.%',expected.child,expected.child_col; END IF;
 END LOOP;
END;
$crafty_fk$;
DO $crafty_start$
DECLARE t record;
BEGIN
 SELECT * INTO STRICT t FROM pg_temp.crafty_import_target;
 IF length(t.org_slug)<1 THEN RAISE EXCEPTION 'CRAFTY_TARGET_SLUG_REQUIRED'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('crafty-demo-v1:' || t.branch_id::text, 0));
 PERFORM 1 FROM public.organizations o WHERE o.id=t.org_id AND o.slug=t.org_slug AND o.name='CRAFTY' AND o.is_active
  AND o.business_profile->>'preset_key'='carton_manufacturing' FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION 'CRAFTY_ORGANIZATION_IDENTITY_MISMATCH'; END IF;
 PERFORM 1 FROM public.branches b WHERE b.id=t.branch_id AND b.organization_id=t.org_id AND b.name='CRAFTY' AND b.is_active FOR UPDATE NOWAIT;
 IF NOT FOUND OR (SELECT count(*) FROM public.branches b WHERE b.organization_id=t.org_id)<>1
 THEN RAISE EXCEPTION 'CRAFTY_BRANCH_IDENTITY_MISMATCH'; END IF;
 IF EXISTS(SELECT FROM public.products WHERE branch_id=t.branch_id)
  OR EXISTS(SELECT FROM public.raw_materials WHERE branch_id=t.branch_id)
  OR EXISTS(SELECT FROM public.customers WHERE branch_id=t.branch_id)
  OR EXISTS(SELECT FROM public.suppliers WHERE branch_id=t.branch_id)
  OR EXISTS(SELECT FROM public.recipes WHERE branch_id=t.branch_id)
  OR EXISTS(SELECT FROM public.sales WHERE branch_id=t.branch_id)
  OR EXISTS(SELECT FROM public.purchases WHERE branch_id=t.branch_id)
 THEN RAISE EXCEPTION 'CRAFTY_TARGET_NOT_EMPTY'; END IF;
 IF EXISTS(SELECT FROM public.products WHERE barcode ~ '^CRAFTYDEMO[0-9]{4}$' OR sku LIKE 'CRAFTY-DEMO-%')
  OR EXISTS(SELECT FROM public.raw_materials WHERE code LIKE 'CRAFTY-DEMO-%')
  OR EXISTS(SELECT FROM public.customers WHERE email LIKE '%@crafty.example.invalid')
  OR EXISTS(SELECT FROM public.suppliers WHERE email LIKE '%@crafty.example.invalid')
  OR EXISTS(SELECT FROM public.categories WHERE branch_id=t.branch_id AND name IN ('كراتين شحن','عبوات غذائية مطبوعة','تغليف صناعي'))
 THEN RAISE EXCEPTION 'CRAFTY_DEMO_NATURAL_KEY_COLLISION'; END IF;
 IF (SELECT count(*) FROM public.units WHERE code='KG')<>1 THEN RAISE EXCEPTION 'CRAFTY_KG_UNIT_AMBIGUOUS_OR_MISSING'; END IF;
 -- This is the unit directory RawMaterialsPage uses (not just the legacy FK table).
 IF NOT EXISTS(SELECT FROM public.units u JOIN public.measurement_units m ON m.id=u.id
   WHERE u.code='KG' AND m.is_active AND nullif(btrim(m.symbol),'') IS NOT NULL)
 THEN RAISE EXCEPTION 'CRAFTY_KG_UI_UNIT_OR_SYMBOL_MISSING'; END IF;
END;
$crafty_start$;

INSERT INTO public.categories (id, branch_id, name, name_en, description, is_demo)
VALUES
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000006'),pg_temp.crafty_target_branch(),'كراتين شحن','Shipping cartons','بيانات تجريبية لمصنع CRAFTY',true),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000007'),pg_temp.crafty_target_branch(),'عبوات غذائية مطبوعة','Printed food packaging','بيانات تجريبية لمصنع CRAFTY',true),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000008'),pg_temp.crafty_target_branch(),'تغليف صناعي','Industrial packaging','بيانات تجريبية لمصنع CRAFTY',true)
;

INSERT INTO public.customers (
  id, branch_id, name, name_en, email, tax_number, notes, business_attributes, is_demo
)
VALUES
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000021'),pg_temp.crafty_target_branch(),'عميل تغليف CRAFTY 001 - تجريبي','CRAFTY packaging customer 001 - Demo','buyer1@crafty.example.invalid','DEMO-TAX-001','شركة عميلة تجريبية فقط','{"packaging_spec_reference":"NFI-BOX-SPEC-01"}'::jsonb,true),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000022'),pg_temp.crafty_target_branch(),'عميل تغليف CRAFTY 002 - تجريبي','CRAFTY packaging customer 002 - Demo','buyer2@crafty.example.invalid','DEMO-TAX-002','شركة عميلة تجريبية فقط','{"packaging_spec_reference":"DLP-PRINT-SPEC-02"}'::jsonb,true),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000023'),pg_temp.crafty_target_branch(),'عميل تغليف CRAFTY 003 - تجريبي','CRAFTY packaging customer 003 - Demo','buyer3@crafty.example.invalid','DEMO-TAX-003','شركة عميلة تجريبية فقط','{"packaging_spec_reference":"UNI-SHIP-SPEC-03"}'::jsonb,true)
;

INSERT INTO public.suppliers (
  id, branch_id, name, name_en, email, tax_number, notes, business_attributes
)
VALUES
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000031'),pg_temp.crafty_target_branch(),'مورد ورق كرافت - تجريبي','Kraft Paper Supplier - Demo','paper@crafty.example.invalid','DEMO-SUP-001','مورد تجريبي؛ لا توجد مشتريات مسجلة','{"material_grade":"Kraftliner 180 GSM"}'::jsonb),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000032'),pg_temp.crafty_target_branch(),'مورد أحبار مائية - تجريبي','Water-based Ink Supplier - Demo','ink@crafty.example.invalid','DEMO-SUP-002','مورد تجريبي؛ لا توجد مشتريات مسجلة','{"material_grade":"Water-based flexographic ink"}'::jsonb),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000033'),pg_temp.crafty_target_branch(),'مورد لاصق نشا - تجريبي','Starch Adhesive Supplier - Demo','adhesive@crafty.example.invalid','DEMO-SUP-003','مورد تجريبي؛ لا توجد مشتريات مسجلة','{"material_grade":"Industrial starch adhesive"}'::jsonb)
;

INSERT INTO public.raw_materials (
  id, branch_id, code, name, unit_id, category, min_stock, default_cost, description, is_active
)
VALUES
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000041'),pg_temp.crafty_target_branch(),'CRAFTY-DEMO-PAPER-KRAFT','ورق كرافت خارجي - تجريبي',(SELECT id FROM public.units WHERE code='KG'),'ورق',100,42,'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر',true),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000042'),pg_temp.crafty_target_branch(),'CRAFTY-DEMO-PAPER-FLUTE','ورق تمويج - تجريبي',(SELECT id FROM public.units WHERE code='KG'),'ورق',100,35,'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر',true),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000043'),pg_temp.crafty_target_branch(),'CRAFTY-DEMO-PAPER-TEST','ورق تست لاينر - تجريبي',(SELECT id FROM public.units WHERE code='KG'),'ورق',100,31,'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر',true),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000044'),pg_temp.crafty_target_branch(),'CRAFTY-DEMO-INK','حبر فلكسو مائي - تجريبي',(SELECT id FROM public.units WHERE code='KG'),'أحبار',10,180,'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر',true),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000045'),pg_temp.crafty_target_branch(),'CRAFTY-DEMO-ADHESIVE','لاصق نشا صناعي - تجريبي',(SELECT id FROM public.units WHERE code='KG'),'مواد لاصقة',20,28,'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر',true),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000046'),pg_temp.crafty_target_branch(),'CRAFTY-DEMO-BOARD','ورق مقوى غذائي - تجريبي',(SELECT id FROM public.units WHERE code='KG'),'ورق غذائي',50,75,'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر',true)
;

INSERT INTO public.products (
  id, branch_id, category_id, name, name_en, sku, barcode, description,
  cost_price, sale_price, wholesale_price, product_type, business_attributes, is_demo, is_active
)
VALUES
  (
    pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000011'),pg_temp.crafty_target_branch(),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000006'),
    'كرتونة شحن 3 طبقات - تجريبي','3-ply shipping carton - Demo','CRAFTY-DEMO-BOX-001','CRAFTYDEMO0001',
    'صنف تجريبي فقط؛ لا يوجد مخزون فعلي',32,48,42,'manufactured',
    '{"carton_style":"corrugated_carton","inner_length_mm":300,"inner_width_mm":200,"inner_height_mm":150,"board_grade":"Kraft/Testliner 180 GSM","flute_profile":"B","customer_spec_code":"NFI-BOX-SPEC-01","artwork_reference":"DEMO-ART-001","artwork_revision":"A","die_cut_reference":"DEMO-DIE-001","print_colors":1,"print_process":"Flexographic","finish_spec":"Standard","quality_tolerance":"±2 mm","minimum_order_quantity":500}'::jsonb,
    true,true
  ),
  (
    pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000012'),pg_temp.crafty_target_branch(),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000007'),
    'عبوة غذائية مطبوعة - تجريبي','Printed food carton - Demo','CRAFTY-DEMO-FOOD-002','CRAFTYDEMO0002',
    'صنف تجريبي فقط؛ لا يوجد مخزون فعلي',25,40,35,'manufactured',
    '{"carton_style":"folding_carton","inner_length_mm":250,"inner_width_mm":180,"inner_height_mm":80,"board_grade":"Food-grade paperboard 300 GSM","flute_profile":"بدون تمويج","customer_spec_code":"DLP-PRINT-SPEC-02","artwork_reference":"DEMO-ART-002","artwork_revision":"B","die_cut_reference":"DEMO-DIE-002","print_colors":4,"print_process":"Offset","finish_spec":"Matte coating","quality_tolerance":"±1 mm","minimum_order_quantity":1000}'::jsonb,
    true,true
  ),
  (
    pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000013'),pg_temp.crafty_target_branch(),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000008'),
    'صندوق صناعي 5 طبقات - تجريبي','5-ply industrial box - Demo','CRAFTY-DEMO-IND-003','CRAFTYDEMO0003',
    'صنف تجريبي فقط؛ لا يوجد مخزون فعلي',58,82,74,'manufactured',
    '{"carton_style":"shipping_box","inner_length_mm":400,"inner_width_mm":300,"inner_height_mm":250,"board_grade":"Double-wall Kraft/Testliner","flute_profile":"BC","customer_spec_code":"UNI-SHIP-SPEC-03","artwork_reference":"DEMO-ART-003","artwork_revision":"A","die_cut_reference":"DEMO-DIE-003","print_colors":2,"print_process":"Flexographic","finish_spec":"Water-resistant coating","quality_tolerance":"±3 mm","minimum_order_quantity":300}'::jsonb,
    true,true
  )
;

INSERT INTO public.recipes (id, product_id, branch_id, name, yield_quantity, notes, is_active)
VALUES
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000051'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000011'),pg_temp.crafty_target_branch(),'وصفة كرتونة الشحن التجريبية',100,'استهلاك افتراضي لكل 100 قطعة؛ لا يوجد مخزون افتتاحي',true),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000052'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000012'),pg_temp.crafty_target_branch(),'وصفة العبوة الغذائية التجريبية',100,'استهلاك افتراضي لكل 100 قطعة؛ لا يوجد مخزون افتتاحي',true),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000053'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000013'),pg_temp.crafty_target_branch(),'وصفة الصندوق الصناعي التجريبية',100,'استهلاك افتراضي لكل 100 قطعة؛ لا يوجد مخزون افتتاحي',true)
;

INSERT INTO public.recipe_items (id, recipe_id, raw_material_id, quantity, wastage_percent, note)
VALUES
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000061'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000051'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000041'),12,4,'ورق كرافت - تقدير تجريبي'),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000062'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000051'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000042'),8,5,'ورق تمويج - تقدير تجريبي'),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000063'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000051'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000043'),6,4,'تست لاينر - تقدير تجريبي'),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000064'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000051'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000045'),0.8,2,'لاصق - تقدير تجريبي'),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000065'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000052'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000046'),10,3,'ورق مقوى غذائي - تقدير تجريبي'),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000066'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000052'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000044'),0.35,2,'حبر - تقدير تجريبي'),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000067'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000052'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000045'),0.5,2,'لاصق - تقدير تجريبي'),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000068'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000053'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000041'),20,4,'ورق كرافت - تقدير تجريبي'),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000069'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000053'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000042'),18,5,'ورق تمويج - تقدير تجريبي'),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000070'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000053'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000043'),15,4,'تست لاينر - تقدير تجريبي'),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000071'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000053'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000044'),0.5,2,'حبر - تقدير تجريبي'),
  (pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000072'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000053'),pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000045'),1.5,2,'لاصق - تقدير تجريبي')
;

-- Extend the three starter families with nine dimension variants each.
WITH variants AS (
 SELECT family, variant, family * 9 + variant AS line
 FROM generate_series(0, 2) AS f(family)
 CROSS JOIN generate_series(1, 9) AS v(variant)
)
INSERT INTO public.products (
  id, branch_id, category_id, name, name_en, sku, barcode, description,
  cost_price, sale_price, wholesale_price, product_type, business_attributes, is_demo, is_active
)
SELECT pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-' || lpad((100 + line)::text, 12, '0')),
  pg_temp.crafty_target_branch(),
  pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-' || lpad((6 + family)::text, 12, '0')),
  (ARRAY['كرتونة شحن ٣ طبقات','عبوة غذائية مطبوعة','صندوق صناعي ٥ طبقات'])[family+1] || ' - مقاس ' || variant || ' - تجريبي',
  (ARRAY['3-ply shipping carton','Printed food carton','5-ply industrial box'])[family+1] || ' - size ' || variant || ' - Demo',
  'CRAFTY-DEMO-SKU-' || lpad((3 + line)::text, 3, '0'),
  'CRAFTYDEMO' || lpad((3 + line)::text, 4, '0'),
  'صنف تجريبي فقط؛ لا يوجد مخزون فعلي',
  18 + family * 11 + variant, 29 + family * 15 + variant, 25 + family * 13 + variant,
  'manufactured',
  jsonb_build_object(
    'carton_style', (ARRAY['corrugated_carton','folding_carton','shipping_box'])[family+1],
    'inner_length_mm', 200 + family*55 + variant*15, 'inner_width_mm', 120 + family*35 + variant*10,
    'inner_height_mm', 55 + family*40 + variant*5,
    'board_grade', (ARRAY['Kraft/Testliner','Food-grade paperboard 300 GSM','Double-wall Kraft/Testliner'])[family+1],
    'flute_profile', (ARRAY['B','بدون تمويج','BC'])[family+1],
    'customer_spec_code', 'CRAFTY-DEMO-SPEC-' || lpad((3 + line)::text, 3, '0'),
    'artwork_reference', 'DEMO-ART-' || lpad((3 + line)::text, 3, '0'),
    'artwork_revision', 'A', 'die_cut_reference', 'DEMO-DIE-' || lpad((3 + line)::text, 3, '0'),
    'print_colors', (ARRAY[1,4,2])[family+1], 'print_process', (ARRAY['Flexographic','Offset','Flexographic'])[family+1],
    'finish_spec', (ARRAY['Standard','Matte coating','Water-resistant coating'])[family+1],
    'quality_tolerance', (ARRAY['±2 mm','±1 mm','±3 mm'])[family+1],
    'minimum_order_quantity', (ARRAY[500,1000,300])[family+1]
  ), true, true
FROM variants
;

-- Add prototype recipes for the dimension variants without posting any inventory.
INSERT INTO public.recipes (id, product_id, branch_id, name, yield_quantity, notes, is_active)
SELECT pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-' || lpad((200+n)::text,12,'0')),
       pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-' || lpad((100+n)::text,12,'0')),
       pg_temp.crafty_target_branch(),
       'وصفة كرتون - تجريبي ' || lpad((3+n)::text,3,'0'), 100,
       'استهلاك افتراضي لكل 100 قطعة؛ لا يوجد مخزون افتتاحي', true
FROM generate_series(1,27) AS g(n)
;

INSERT INTO public.recipe_items (id, recipe_id, raw_material_id, quantity, wastage_percent, note)
SELECT pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-' || lpad((300+n*2+material)::text,12,'0')),
       pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-' || lpad((200+n)::text,12,'0')),
       CASE WHEN material=0 AND n BETWEEN 10 AND 18 THEN pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000046')::uuid
            WHEN material=0 THEN pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000041')::uuid
            ELSE pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-000000000045')::uuid END,
       CASE WHEN material=0 THEN 8 + n*0.3 ELSE 0.5 + n*0.025 END,
       CASE WHEN material=0 THEN 4 ELSE 2 END, 'تقدير تجريبي فقط'
FROM generate_series(1,27) AS g(n) CROSS JOIN generate_series(0,1) AS line(material)
;

INSERT INTO public.raw_materials (
  id, branch_id, code, name, unit_id, category, min_stock, default_cost, description, is_active
)
SELECT pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-' || lpad((400+n)::text,12,'0')),
       pg_temp.crafty_target_branch(), 'CRAFTY-DEMO-MATERIAL-' || (6+n),
       item_name || ' - تجريبي', (SELECT id FROM public.units WHERE code='KG'), category,
       min_qty, unit_cost, 'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر', true
FROM (VALUES
  (1,'كرافت بني 220 جم','ورق',100,48), (2,'ورق أبيض 250 جم','ورق',100,56),
  (3,'ورق تمويج خفيف','ورق',100,36), (4,'حبر أسود مائي','أحبار',10,165),
  (5,'حبر أزرق مائي','أحبار',10,175), (6,'ورنيش مائي مطفي','تشطيب',15,92)
) AS extras(n,item_name,category,min_qty,unit_cost)
;

INSERT INTO public.customers (id, branch_id, name, name_en, email, tax_number, notes, business_attributes, is_demo)
SELECT pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-' || lpad((500+n)::text,12,'0')),
       pg_temp.crafty_target_branch(),
       'عميل تغليف ' || segment || ' - تجريبي ' || (3+n), 'Packaging customer - Demo ' || (3+n),
       'buyer' || (3+n) || '@crafty.example.invalid', 'DEMO-TAX-' || lpad((3+n)::text,3,'0'),
       'شركة عميلة تجريبية فقط', jsonb_build_object('packaging_spec_reference','CRAFTY-DEMO-SPEC-' || lpad((3+n)::text,3,'0')), true
FROM (VALUES (1,'مخبوزات'),(2,'منظفات'),(3,'مشروبات'),(4,'قطع غيار'),(5,'تجارة إلكترونية')) AS extras(n,segment)
;

INSERT INTO public.suppliers (id, branch_id, name, name_en, email, tax_number, notes, business_attributes)
SELECT pg_temp.crafty_demo_id('caaf7000-0000-4000-8000-' || lpad((600+n)::text,12,'0')),
       pg_temp.crafty_target_branch(),
       item_name || ' - تجريبي', 'Packaging material supplier - Demo ' || (3+n),
       'supplier' || (3+n) || '@crafty.example.invalid', 'DEMO-SUP-' || lpad((3+n)::text,3,'0'),
       'مورد تجريبي؛ لا توجد مشتريات مسجلة', jsonb_build_object('material_grade',grade)
FROM (VALUES (1,'مورد ورق مقوى غذائي','Food-grade paperboard 300 GSM'),
             (2,'مورد ورنيش الطباعة','Water-based matte coating')) AS extras(n,item_name,grade)
;

DO $crafty_end$
DECLARE b uuid:=pg_temp.crafty_target_branch();
BEGIN
 IF (SELECT count(*) FROM public.products WHERE branch_id=b AND is_demo AND barcode LIKE 'CRAFTYDEMO%')<>30
  OR (SELECT count(*) FROM public.raw_materials WHERE branch_id=b AND code LIKE 'CRAFTY-DEMO-%')<>12
  OR (SELECT count(*) FROM public.customers WHERE branch_id=b AND is_demo AND email LIKE '%@crafty.example.invalid')<>8
  OR (SELECT count(*) FROM public.suppliers WHERE branch_id=b AND email LIKE '%@crafty.example.invalid')<>5
  OR (SELECT count(*) FROM public.recipes WHERE branch_id=b)<>30
  OR (SELECT count(*) FROM public.recipe_items i JOIN public.recipes r ON r.id=i.recipe_id WHERE r.branch_id=b)<>66
  OR EXISTS(SELECT FROM public.products WHERE branch_id=b AND (is_demo IS NOT TRUE OR NOT coalesce(business_attributes ?& ARRAY['inner_length_mm','inner_width_mm','inner_height_mm','board_grade'],false)))
  OR EXISTS(SELECT FROM public.sales WHERE branch_id=b)
  OR EXISTS(SELECT FROM public.purchases WHERE branch_id=b)
 THEN RAISE EXCEPTION 'CRAFTY_IMPORT_POSTCONDITION_FAILED'; END IF;
END;
$crafty_end$;
SELECT 30 AS labeled_cartons,12 AS raw_materials,8 AS fictional_customers,5 AS fictional_suppliers,
       3 AS categories,30 AS recipes,66 AS recipe_lines,'CRAFTY-DEMO-v1' AS cohort;
COMMIT;
