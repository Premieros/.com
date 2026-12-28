# Premier OS — توثيق تدقيق الواجهات وخطة الثبات
**الحالة:** المرحلة الأولى — فرع تطوير مستقل؛ غير جاهز للدمج أو النشر.
**التاريخ:** 28 ديسمبر 2026 (القاهرة).

## نطاق القراءة
فُتحت 48 وجهة خارج التقارير من جلسة Foodics المصرح بها. ظهرت عناوين قابلة للرصد في 45 منها؛ 3 وجهات لم تظهر تفاصيلها. لم تُجرَ عمليات حفظ أو تعديل أو تنزيل بيانات. فُتحت نافذة إنشاء الدور وخرجنا منها دون حفظ؛ تعذّر التحقق من نافذتي تصفية الطلبات وأصناف المخزون. لا يمثل هذا تدقيقًا لكل تبويب أو كل حالة أو نافذة. لا توجد بيانات عملاء أو صور حساب أو شعار في هذا المستند. التقرير السابق للتقارير مستقل.

## النتائج العامة القابلة للاستلهام
- التنقل: مجموعات وظيفية، عناوين متسقة، وجهات ثانوية. تبقى قائمة بريمير الأصلية مرتبطة بالصلاحيات.
- قوائم البيانات: شريط إجراءات أعلى الجدول، بحث أو فلترة، ترقيم صفحات، حالات مستندات وإجراءات مناسبة لنوع المستند. عند تجاوز الأعمدة العرض يكون التمرير داخل الجدول، لا الصفحة.
- النوافذ: نموذج إدخال، عنوان واضح وأزرار قرار، مجموعات صلاحيات قابلة للتمييز. في قراءة إعداد الدور ظهرت صلاحيات مستقلة للقراءة والإدارة والإنشاء والإرسال والاعتماد. لا نستنتج منها قواعد صلاحيات بريمير.
- الهوية: تصميم أصلي لبريمير، أزرق وخط Cairo وRTL/LTR؛ لا نسخ بصري مطابق أو نقل العلامة التجارية أو أصولها.
- قياس مرجعي: عند عرض 1280px ظهرت بعض الجداول أعرض من حاوياتها الداخلية. نستخدم هذا كمعيار سلوكي فقط، لا ننقل الأبعاد أو تصميم المرجع حرفيًا.

## حصر الشاشات المرصودة (الوظائف وليس الأصول أو البيانات)
الحالة «مرئي» تعني رصد عنوان/أزرار/أعمدة عامة فقط، لا تحقق تفاصيل كل عملية. «غير مؤكد» تعني عدم ظهور العنوان أو عدم اكتمال القراءة. مسار المرجع للاستدلال على المقصد فقط.

| # | المسار | العناوين | إجراءات مرصودة | الحالة |
|---:|---|---|---|---|
| 1 | `/dashboard` | Hourly Sales | غير مؤكد | مرئي جزئيًا |
| 2 | `/orders` | Orders | Export, Filter, Previous, Next | مرئي جزئيًا |
| 3 | `/customers` | Customers | Import / Export, Add Customer | مرئي جزئيًا |
| 4 | `/inventory/Items` | Inventory Items | Import / Export, Create Item, Filter, Previous, Next | مرئي جزئيًا |
| 5 | `/inventory/suppliers` | Suppliers | Import / Export, Add Supplier, Filter | مرئي جزئيًا |
| 6 | `/inventory/purchase-orders` | Purchase Orders | Export, New Purchase Order, Filter, Previous, Next | مرئي جزئيًا |
| 7 | `/inventory/transfer-orders` | Transfer Orders | Export, New Transfer Order, Filter | مرئي جزئيًا |
| 8 | `/inventory/counts` | Inventory Count | Export, New Inventory Count, Filter, Previous, Next | مرئي جزئيًا |
| 9 | `/inventory/purchasing` | Purchasing Transactions | Export, New Purchase, Filter, Previous, Next | مرئي جزئيًا |
| 10 | `/inventory/transfers` | Inventory Transfers | Export, New Transfer, Filter, Previous, Next | مرئي جزئيًا |
| 11 | `/inventory/production` | Inventory Production | Export, New Production, Filter, Previous, Next | مرئي جزئيًا |
| 12 | `/inventory/more` | Inventory | غير مؤكد | مرئي جزئيًا |
| 13 | `/manage/users` | Users | Import / Export, Add User, Filter | مرئي جزئيًا |
| 14 | `/manage/roles` | Roles | Create Role | مرئي جزئيًا |
| 15 | `/manage/branches` | Branches | Create Branch, Filter | مرئي جزئيًا |
| 16 | `/manage/devices` | Devices | Create Device, Filter | مرئي جزئيًا |
| 17 | `/manage/more` | Manage | غير مؤكد | مرئي جزئيًا |
| 18 | `/marketing/gift-cards` | Gift Cards | Create Gift Card, Filter | مرئي جزئيًا |
| 19 | `/marketing/discounts` | Discounts | Create Discount, Filter | مرئي جزئيًا |
| 20 | `/marketing/promotions` | Promotions | غير مؤكد | مرئي جزئيًا |
| 21 | `/marketing/timed-events` | Timed Events | Create Timed Event | مرئي جزئيًا |
| 22 | `/marketing/coupons` | Coupons | Import / Export, Bulk Create, Create Coupon, Filter | مرئي جزئيًا |
| 23 | `/menu/categories` | Categories | Import / Export, Create Category | مرئي جزئيًا |
| 24 | `/menu/products` | Products | Import / Export, Create Product | مرئي جزئيًا |
| 25 | `/menu/modifiers` | Modifiers Groups | Import / Export, Create Modifier, Filter | مرئي جزئيًا |
| 26 | `/menu/combos` | Combos | Create Combo, Filter | مرئي جزئيًا |
| 27 | `/menu/groups` | Groups | Import / Export, Create Group, Filter | مرئي جزئيًا |
| 28 | `/menu/price-tags` | غير مؤكد | غير مؤكد | غير مؤكد |
| 29 | `/menu/allergens` | غير مؤكد | غير مؤكد | غير مؤكد |
| 30 | `/inventory/quantity-adjustments` | Quantity Adjustment | Back, Export, New Quantity Adjustment, Filter | مرئي جزئيًا |
| 31 | `/inventory/cost-adjustments` | Cost Adjustment | Back, Export, New Cost Adjustment, Filter | مرئي جزئيًا |
| 32 | `/inventory/order-transactions` | Order Transactions | Back, Export, Filter, Previous, Next | مرئي جزئيًا |
| 33 | `/inventory/categories` | Inventory Categories | Back, Create Category, Filter | مرئي جزئيًا |
| 34 | `/inventory/warehouses` | Warehouses | Back, Create Warehouse, Filter | مرئي جزئيًا |
| 35 | `/inventory/spot-check` | Inventory Spot Check | Back, New Inventory Spot Check, Filter | مرئي جزئيًا |
| 36 | `/inventory/count-sheet` | Count Sheet | Back, New Inventory Count Sheet | مرئي جزئيًا |
| 37 | `/manage/taxes-and-groups` | Taxes & Groups, Taxes, Tax Groups | Back, Create Tax, Create Tax Group | مرئي جزئيًا |
| 38 | `/manage/payment-methods` | Payment Methods | Back, Sort Payment Methods, Add Payment Method | مرئي جزئيًا |
| 39 | `/manage/charges` | Charges | Back, Create Charge | مرئي جزئيًا |
| 40 | `/manage/delivery-zones` | Delivery Zones | Back, Create Delivery Zone, Filter | مرئي جزئيًا |
| 41 | `/manage/tags` | Tags, Customer Tag, Branch Tag, Inventory Item Tag, Order Tag, Supplier Tag, User Tag, Product Tag, Device Tag | Back, Create Tag | مرئي جزئيًا |
| 42 | `/manage/reasons` | Reasons, Void and Return Reason, Quantity Adjustment Reason, Drawer Operation Reason | Back, Create Reason | مرئي جزئيًا |
| 43 | `/manage/kitchen-flows` | Kitchen Flows | Back, Create Kitchen Flow, Filter | مرئي جزئيًا |
| 44 | `/manage/reservations` | Reservations | Back, Add Branches | مرئي جزئيًا |
| 45 | `/manage/online-ordering` | Online Ordering Settings | Back | مرئي جزئيًا |
| 46 | `/manage/notifications` | Notifications | Back, Create Notification Rule | مرئي جزئيًا |
| 47 | `/manage/settings` | Settings, Receipt Settings | Back, Save Changes | مرئي جزئيًا |
| 48 | `/menu/modifiers/options` | غير مؤكد | غير مؤكد | غير مؤكد |

## مقارنة الإطار في بريمير (قبل/بعد — من الكود، لا من لقطات تشغيل)

| الجزء | قبل (الكود في main) | بعد (فرع التطوير) |
|---|---|---|
| الإطار | متغيرات مشتركة موجودة: الهيدر 56px، الشريط الجانبي المكتمل 224px والمصغر 64px، الحواف 12px | إعادة استخدام المتغيرات نفسها بدل إنشاء مقاسات موازية |
| حركة الشريط | انتقال العرض وهوامش المحتوى 200ms | إلغاء انتقال العرض/الهامش على سطح المكتب في النطاق المختار فقط |
| شريط الأدوات | موضع نسبي ولف عناصر | موضع sticky أسفل الهيدر مع سطح معتم، 8px بين العناصر، والسماح باللف دون حذف أي فعل |
| الهاتف والتابلت | مناطق الأمان ونمط الجهاز موجودة | حدود الحجم لعناصر الشريط وأدوات الجدول؛ مراعاة الارتفاع القصير للوحة المفاتيح |
| الجداول | DataTable يدير عرض الجدول والبطاقات والفلاتر والفرز والتصدير والإجماليات | تقييد عرض الحاوية والتمرير الأفقي داخلها فقط؛ لا تعديل المكون أو وظائفه |
| الخط | خط النظام الحالي، مع دعم Cairo للعربية | Cairo في نطاق الإطار الجديد باللغتين؛ الاحتفاظ بألوان وتوكنات بريمير |
| النوافذ | Modal وWorkspaceDisclosure الحاليان | لا تغيير في محتويات النماذج أو التركيز أو أحداث الحفظ أو القواعد؛ تحتاج مراجعة مرئية واختبار الخيار داخل الإطار |
| الصلاحيات والفروع | تنقل مبني على صلاحيات المستخدم والنطاق النشط | لم تتغير أي شروط وصول أو تحميل بيانات؛ يحتاج اختبار صريح للمصفوفة |

## مسارات التفعيل والعزل
- الاعتماد على allowlist الموجود مسبقًا للـ back office، بالإضافة إلى مراكز المخزون والمشتريات والأطراف والإدارة. لا يتم تفعيل عام لكل المسارات.
- استثناء reports وreportView وfinancialReports وauditLog وfinanceCenter وorderHours وconsumptionReport وmonthReview وperiodDocuments ومساراتها الفرعية من الإطار الجديد، لحماية حزمة التقارير.
- POS وKDS والطباعة والتهيئة التشغيلية والداشبورد غير مشمولة في هذه المرحلة؛ لا تغيير للمعاملات أو الترحيل أو طباعة الفواتير أو الإيصالات أو جهاز الطباعة. التفعيل الجديد محصور في الشاشة لا وسائط الطباعة.
- المستخدمون والأدوار والفروع: لا تغيير للمصدر أو المصفوفة أو حدود الوصول. لا تغيير على Supabase أو قواعد البيانات.

## التنسيق مع العمل الجاري 
فرع مستقل: `work/premier-stable-workspace-contract`، أساسه `d27721680fe9743219e1f899bbe4a2d8f462ec1b`.
- #622 مسودة أساسها main: `33eaa5bb36d529b514172a2beee3b7ada78a1c28`.
- #623 مسودة أساسها #622: `949cfeb4e8c648824664dc18e4fe7b20643e778a`.
- #624 مسودة أساسها #623: `0479ea66d04351617f3bc9791caabd3a88bf2d19`.
- تفادي ملفات التقارير واختباراتها والتدقيق الموجود فيها. فحص المقارنة الأول أكد اختلاف Layout.tsx وpremierWorkspaceClivo.css فقط. الفحص المركّب مع رأس #624 لا يزال مطلوبًا بعد استقرار سلسلة التقارير؛ عدم التداخل في المسارات ليس إثباتًا نهائيًا للتوافق. لا دمج ولا نشر، ولا تعديل لسلسلة طلبات الدمج.

## خطة العمل المتبقية (شاشة بشاشة)
| مجموعة | ما يُراجع داخل التطبيق قبل الإطلاق | الحالة |
|---|---|---|
| المخزون والمشتريات والإنتاج | قائمة، إنشاء/تعديل/تفاصيل، حالات المستند، الفلاتر، أعمدة، تنقل، تجميع، تصدير؛ الفروع المصرح بها | إطار أولي فقط |
| المنتجات والفئات والإضافات | قوائم، معاينة، صفحة التفاصيل، بحث، فلاتر، نموذج إضافة وتعديل، التصدير | إطار أولي فقط |
| العملاء والموردون | القائمة، التفاصيل، عمليات الاستيراد، البحث، بيانات الأطراف، صلاحيات الفرع | إطار أولي فقط |
| المبيعات والمالية | كل الحالات والإجماليات والتفاصيل، مطابقة الحسابات والمستندات؛ لا تغيير للمعادلات | إطار أولي لبعض المسارات |
| الإدارة | الفروع والأدوار والمستخدمون والإعدادات والنوافذ؛ الاختبار كمالك ومدير وموظف معزول | إطار أولي لبعض المسارات |
| التقارير | تنسيق #622–#624، البحث والتجميع والفلاتر والتصدير، تطابق الإجماليات | معزولة؛ لم تُعدّل |
| التسويق والعملاء وإعدادات إضافية | مطابقة كل وظيفة قائمة ببريمير؛ إذا لم توجد تُسجل كمطلوب مستقل ولا تُنشأ ادعاءات جاهزية | لم يُستكمل الحصر المطابق |
| POS/KDS والطباعة | ثبات التفاعل باللمس، الباركود، الدفع المختلط، المرتجع، إغلاق الوردية، التوجيه إلى الطابعة، شاشة المطبخ؛ بدون تعديل المنطق | غير مفعلة / مرحلة مستقلة |

## بوابات الجودة (لا تُدمج قبل إغلاقها)
1. تشغيل فحص TypeScript/build/lint، وتطبيق e2e حقيقي ضد بيانات تجريبية معزولة (لا بيانات العملاء).
2. تجربة Chromium وWebKit في 320×640، 390×844، 844×390، 768×1024، 1024×768، 1440×900 باللغتين، وضع طولي وعرضي؛ فحص منطقة الأمان، اللمس، التمرير، التوسيع/التصغير، انعدام التمرير الأفقي للصفحة ووجوده فقط في الجدول، بقاء الفلاتر واضحة، وعدم إخفاء أزرار أو نوافذ.
3. اختبار صلاحيات المالك/المدير/الموظف وعزل فرعين ببيانات تجريبية، وعدم تغيير النتائج أو مسارات البيع والطباعة.
4. تأكيد مطابقة نتائج الجداول وExcel والإجماليات والترقيم والبحث قبل/بعد، والتحقق من كل زر ونموذج.
5. التقاط صور قبل/بعد من التطبيق الفعلي على كل مقاس لصفحات المكونات؛ لا صور مرجعية أو صور قبل/بعد مُختلَقة. تمت معاينة Foodics في المتصفح الفعلي لكن لم تحفظ لقطات جديدة في هذه المرحلة.
6. عمل فحص تكامل مع رؤوس سلسلة التقارير، ثم مراجعة صاحب المشروع قبل أي دمج أو نشر.

### ما تم اختباره فعليًا
- تدقيق المصدر ومراجعة فرق التغيير فقط.
- تم إعداد اختبار Playwright تعاقدي مع بيانات وهمية وبنية مصغرة وCSS الفعلي من الملفات الثلاثة؛ **لم يكتمل تشغيله**. محاولة Chromium المحلية فشلت قبل فتح الصفحة بسبب عدم وجود الملف التنفيذي الفعلي (`/usr/lib/chromium/chromium`). لا توجد نتيجة اختبار مرئي أو لقطات مثبتة. لم تتوفر نسخة WebKit الخاصة بـPlaywright أو checkout كامل لتشغيل التطبيق.
- لا يُعامل الاختبار الاصطناعي على أنه إثبات تشغيل شاشات التطبيق أو سلامة الصلاحيات أو العمليات التجارية.
- الرجوع عن المرحلة: revert commits الفرع، أو إزالة وسم opt-in دون لمس منطق الأعمال. لم يتم الدمج أو النشر.

