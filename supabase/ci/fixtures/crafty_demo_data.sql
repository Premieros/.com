-- Local/disposable-database fixture only. Never apply to hosted or production Supabase.
-- Creates a standalone CRAFTY carton-factory tenant and master data only.
-- No users/passwords, invoices, payments, opening stock, or completed production are created.

BEGIN;

INSERT INTO public.organizations (id, name, slug, is_active, business_type, business_profile)
VALUES (
  'caaf7000-0000-4000-8000-000000000001',
  'CRAFTY',
  'demo-crafty-carton-factory',
  true,
  'food_manufacturing',
  jsonb_build_object(
    'preset_key', 'carton_manufacturing',
    'terminology', jsonb_build_object(
      'item', 'كرتونة / منتج مصنع',
      'customer', 'شركة / عميل',
      'supplier', 'مورد خامات',
      'branch', 'مصنع / موقع'
    ),
    'capabilities', jsonb_build_array(
      'raw_materials','component_groups','recipes','batches','costing',
      'wholesale_sales','purchase_receiving','stock_counts'
    )
  )
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.branches (id, organization_id, name, name_en, is_active)
VALUES (
  'caaf7000-0000-4000-8000-000000000002',
  'caaf7000-0000-4000-8000-000000000001',
  'مصنع CRAFTY الرئيسي',
  'CRAFTY Main Factory',
  true
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.branch_settings (branch_id, tax_rate, tax_enabled, currency, low_stock_threshold)
VALUES ('caaf7000-0000-4000-8000-000000000002',14,true,'EGP',10)
ON CONFLICT (branch_id) DO NOTHING;

INSERT INTO public.warehouses (id, branch_id, name, is_active)
VALUES
  ('caaf7000-0000-4000-8000-000000000003','caaf7000-0000-4000-8000-000000000002','خامات الورق والأحبار',true),
  ('caaf7000-0000-4000-8000-000000000004','caaf7000-0000-4000-8000-000000000002','الإنتاج تحت التشغيل',true),
  ('caaf7000-0000-4000-8000-000000000005','caaf7000-0000-4000-8000-000000000002','المنتج التام',true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.organization_feature_overrides (organization_id, feature_id, enabled, reason)
SELECT
  'caaf7000-0000-4000-8000-000000000001',
  f.id,
  f.key = ANY(ARRAY[
    'pos',
    'catalog','inventory','purchases','customers','suppliers','expenses',
    'accounting','costing','reports','advanced_reports','branch_management',
    'employees','advanced_permissions','approvals','audit_logs','data_exchange'
  ]::text[]),
  'local_demo_profile:carton_manufacturing'
FROM public.features f
WHERE f.is_active
  AND f.key = ANY(ARRAY[
    'pos','catalog','inventory','purchases','customers','suppliers','expenses',
    'shift_management','accounting','costing','reports','advanced_reports',
    'branch_management','employees','advanced_permissions','approvals',
    'audit_logs','data_exchange','kds'
  ]::text[])
ON CONFLICT (organization_id, feature_id) DO NOTHING;

INSERT INTO public.categories (id, branch_id, name, name_en, description, is_demo)
VALUES
  ('caaf7000-0000-4000-8000-000000000006','caaf7000-0000-4000-8000-000000000002','كراتين شحن','Shipping cartons','بيانات تجريبية لمصنع CRAFTY',true),
  ('caaf7000-0000-4000-8000-000000000007','caaf7000-0000-4000-8000-000000000002','عبوات غذائية مطبوعة','Printed food packaging','بيانات تجريبية لمصنع CRAFTY',true),
  ('caaf7000-0000-4000-8000-000000000008','caaf7000-0000-4000-8000-000000000002','تغليف صناعي','Industrial packaging','بيانات تجريبية لمصنع CRAFTY',true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.customers (
  id, branch_id, name, name_en, email, tax_number, notes, business_attributes, is_demo
)
VALUES
  ('caaf7000-0000-4000-8000-000000000021','caaf7000-0000-4000-8000-000000000002','النيل للصناعات الغذائية - تجريبي','Nile Food Industries - Demo','buyer1@crafty.example.invalid','DEMO-TAX-001','شركة عميلة تجريبية فقط','{"packaging_spec_reference":"NFI-BOX-SPEC-01"}'::jsonb,true),
  ('caaf7000-0000-4000-8000-000000000022','caaf7000-0000-4000-8000-000000000002','دلتا للتعبئة - تجريبي','Delta Packaging - Demo','buyer2@crafty.example.invalid','DEMO-TAX-002','شركة عميلة تجريبية فقط','{"packaging_spec_reference":"DLP-PRINT-SPEC-02"}'::jsonb,true),
  ('caaf7000-0000-4000-8000-000000000023','caaf7000-0000-4000-8000-000000000002','المتحدة للصناعات - تجريبي','United Industries - Demo','buyer3@crafty.example.invalid','DEMO-TAX-003','شركة عميلة تجريبية فقط','{"packaging_spec_reference":"UNI-SHIP-SPEC-03"}'::jsonb,true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.suppliers (
  id, branch_id, name, name_en, email, tax_number, notes, business_attributes
)
VALUES
  ('caaf7000-0000-4000-8000-000000000031','caaf7000-0000-4000-8000-000000000002','مورد ورق كرافت - تجريبي','Kraft Paper Supplier - Demo','paper@crafty.example.invalid','DEMO-SUP-001','مورد تجريبي؛ لا توجد مشتريات مسجلة','{"material_grade":"Kraftliner 180 GSM"}'::jsonb),
  ('caaf7000-0000-4000-8000-000000000032','caaf7000-0000-4000-8000-000000000002','مورد أحبار مائية - تجريبي','Water-based Ink Supplier - Demo','ink@crafty.example.invalid','DEMO-SUP-002','مورد تجريبي؛ لا توجد مشتريات مسجلة','{"material_grade":"Water-based flexographic ink"}'::jsonb),
  ('caaf7000-0000-4000-8000-000000000033','caaf7000-0000-4000-8000-000000000002','مورد لاصق نشا - تجريبي','Starch Adhesive Supplier - Demo','adhesive@crafty.example.invalid','DEMO-SUP-003','مورد تجريبي؛ لا توجد مشتريات مسجلة','{"material_grade":"Industrial starch adhesive"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.raw_materials (
  id, branch_id, code, name, unit_id, category, min_stock, default_cost, description, is_active
)
VALUES
  ('caaf7000-0000-4000-8000-000000000041','caaf7000-0000-4000-8000-000000000002','CRAFTY-DEMO-PAPER-KRAFT','ورق كرافت خارجي - تجريبي',(SELECT id FROM public.units WHERE code='KG'),'ورق',100,42,'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر',true),
  ('caaf7000-0000-4000-8000-000000000042','caaf7000-0000-4000-8000-000000000002','CRAFTY-DEMO-PAPER-FLUTE','ورق تمويج - تجريبي',(SELECT id FROM public.units WHERE code='KG'),'ورق',100,35,'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر',true),
  ('caaf7000-0000-4000-8000-000000000043','caaf7000-0000-4000-8000-000000000002','CRAFTY-DEMO-PAPER-TEST','ورق تست لاينر - تجريبي',(SELECT id FROM public.units WHERE code='KG'),'ورق',100,31,'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر',true),
  ('caaf7000-0000-4000-8000-000000000044','caaf7000-0000-4000-8000-000000000002','CRAFTY-DEMO-INK','حبر فلكسو مائي - تجريبي',(SELECT id FROM public.units WHERE code='KG'),'أحبار',10,180,'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر',true),
  ('caaf7000-0000-4000-8000-000000000045','caaf7000-0000-4000-8000-000000000002','CRAFTY-DEMO-ADHESIVE','لاصق نشا صناعي - تجريبي',(SELECT id FROM public.units WHERE code='KG'),'مواد لاصقة',20,28,'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر',true),
  ('caaf7000-0000-4000-8000-000000000046','caaf7000-0000-4000-8000-000000000002','CRAFTY-DEMO-BOARD','ورق مقوى غذائي - تجريبي',(SELECT id FROM public.units WHERE code='KG'),'ورق غذائي',50,75,'سعر تكلفة افتراضي تجريبي؛ الرصيد صفر',true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.products (
  id, branch_id, category_id, name, name_en, sku, barcode, description,
  cost_price, sale_price, wholesale_price, product_type, business_attributes, is_demo, is_active
)
VALUES
  (
    'caaf7000-0000-4000-8000-000000000011','caaf7000-0000-4000-8000-000000000002','caaf7000-0000-4000-8000-000000000006',
    'كرتونة شحن 3 طبقات - تجريبي','3-ply shipping carton - Demo','CRAFTY-DEMO-BOX-001','CRAFTYDEMO0001',
    'صنف تجريبي فقط؛ لا يوجد مخزون فعلي',32,48,42,'manufactured',
    '{"carton_style":"corrugated_carton","inner_length_mm":300,"inner_width_mm":200,"inner_height_mm":150,"board_grade":"Kraft/Testliner 180 GSM","flute_profile":"B","customer_spec_code":"NFI-BOX-SPEC-01","artwork_reference":"DEMO-ART-001","artwork_revision":"A","die_cut_reference":"DEMO-DIE-001","print_colors":1,"print_process":"Flexographic","finish_spec":"Standard","quality_tolerance":"±2 mm","minimum_order_quantity":500}'::jsonb,
    true,true
  ),
  (
    'caaf7000-0000-4000-8000-000000000012','caaf7000-0000-4000-8000-000000000002','caaf7000-0000-4000-8000-000000000007',
    'عبوة غذائية مطبوعة - تجريبي','Printed food carton - Demo','CRAFTY-DEMO-FOOD-002','CRAFTYDEMO0002',
    'صنف تجريبي فقط؛ لا يوجد مخزون فعلي',25,40,35,'manufactured',
    '{"carton_style":"folding_carton","inner_length_mm":250,"inner_width_mm":180,"inner_height_mm":80,"board_grade":"Food-grade paperboard 300 GSM","flute_profile":"بدون تمويج","customer_spec_code":"DLP-PRINT-SPEC-02","artwork_reference":"DEMO-ART-002","artwork_revision":"B","die_cut_reference":"DEMO-DIE-002","print_colors":4,"print_process":"Offset","finish_spec":"Matte coating","quality_tolerance":"±1 mm","minimum_order_quantity":1000}'::jsonb,
    true,true
  ),
  (
    'caaf7000-0000-4000-8000-000000000013','caaf7000-0000-4000-8000-000000000002','caaf7000-0000-4000-8000-000000000008',
    'صندوق صناعي 5 طبقات - تجريبي','5-ply industrial box - Demo','CRAFTY-DEMO-IND-003','CRAFTYDEMO0003',
    'صنف تجريبي فقط؛ لا يوجد مخزون فعلي',58,82,74,'manufactured',
    '{"carton_style":"shipping_box","inner_length_mm":400,"inner_width_mm":300,"inner_height_mm":250,"board_grade":"Double-wall Kraft/Testliner","flute_profile":"BC","customer_spec_code":"UNI-SHIP-SPEC-03","artwork_reference":"DEMO-ART-003","artwork_revision":"A","die_cut_reference":"DEMO-DIE-003","print_colors":2,"print_process":"Flexographic","finish_spec":"Water-resistant coating","quality_tolerance":"±3 mm","minimum_order_quantity":300}'::jsonb,
    true,true
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.recipes (id, product_id, branch_id, name, yield_quantity, notes, is_active)
VALUES
  ('caaf7000-0000-4000-8000-000000000051','caaf7000-0000-4000-8000-000000000011','caaf7000-0000-4000-8000-000000000002','وصفة كرتونة الشحن التجريبية',100,'استهلاك افتراضي لكل 100 قطعة؛ لا يوجد مخزون افتتاحي',true),
  ('caaf7000-0000-4000-8000-000000000052','caaf7000-0000-4000-8000-000000000012','caaf7000-0000-4000-8000-000000000002','وصفة العبوة الغذائية التجريبية',100,'استهلاك افتراضي لكل 100 قطعة؛ لا يوجد مخزون افتتاحي',true),
  ('caaf7000-0000-4000-8000-000000000053','caaf7000-0000-4000-8000-000000000013','caaf7000-0000-4000-8000-000000000002','وصفة الصندوق الصناعي التجريبية',100,'استهلاك افتراضي لكل 100 قطعة؛ لا يوجد مخزون افتتاحي',true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.recipe_items (id, recipe_id, raw_material_id, quantity, wastage_percent, note)
VALUES
  ('caaf7000-0000-4000-8000-000000000061','caaf7000-0000-4000-8000-000000000051','caaf7000-0000-4000-8000-000000000041',12,4,'ورق كرافت - تقدير تجريبي'),
  ('caaf7000-0000-4000-8000-000000000062','caaf7000-0000-4000-8000-000000000051','caaf7000-0000-4000-8000-000000000042',8,5,'ورق تمويج - تقدير تجريبي'),
  ('caaf7000-0000-4000-8000-000000000063','caaf7000-0000-4000-8000-000000000051','caaf7000-0000-4000-8000-000000000043',6,4,'تست لاينر - تقدير تجريبي'),
  ('caaf7000-0000-4000-8000-000000000064','caaf7000-0000-4000-8000-000000000051','caaf7000-0000-4000-8000-000000000045',0.8,2,'لاصق - تقدير تجريبي'),
  ('caaf7000-0000-4000-8000-000000000065','caaf7000-0000-4000-8000-000000000052','caaf7000-0000-4000-8000-000000000046',10,3,'ورق مقوى غذائي - تقدير تجريبي'),
  ('caaf7000-0000-4000-8000-000000000066','caaf7000-0000-4000-8000-000000000052','caaf7000-0000-4000-8000-000000000044',0.35,2,'حبر - تقدير تجريبي'),
  ('caaf7000-0000-4000-8000-000000000067','caaf7000-0000-4000-8000-000000000052','caaf7000-0000-4000-8000-000000000045',0.5,2,'لاصق - تقدير تجريبي'),
  ('caaf7000-0000-4000-8000-000000000068','caaf7000-0000-4000-8000-000000000053','caaf7000-0000-4000-8000-000000000041',20,4,'ورق كرافت - تقدير تجريبي'),
  ('caaf7000-0000-4000-8000-000000000069','caaf7000-0000-4000-8000-000000000053','caaf7000-0000-4000-8000-000000000042',18,5,'ورق تمويج - تقدير تجريبي'),
  ('caaf7000-0000-4000-8000-000000000070','caaf7000-0000-4000-8000-000000000053','caaf7000-0000-4000-8000-000000000043',15,4,'تست لاينر - تقدير تجريبي'),
  ('caaf7000-0000-4000-8000-000000000071','caaf7000-0000-4000-8000-000000000053','caaf7000-0000-4000-8000-000000000044',0.5,2,'حبر - تقدير تجريبي'),
  ('caaf7000-0000-4000-8000-000000000072','caaf7000-0000-4000-8000-000000000053','caaf7000-0000-4000-8000-000000000045',1.5,2,'لاصق - تقدير تجريبي')
ON CONFLICT (id) DO NOTHING;

COMMIT;
