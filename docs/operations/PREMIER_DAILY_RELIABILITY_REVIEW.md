# PremierOS daily reliability review

Base: PremierOS production branch `990384e`. This is an isolated-work review and a draft candidate, not a release. The initial pass made no schema changes. Two additive recovery migrations were added later and rehearsed in isolation; no production migration, hosted capacity settings, or production data changed.

| Scenario | Behavior on the base | Candidate and evidence | Status |
| --- | --- | --- | --- |
| Split payment, slow preflight, lost response | Cash/card allocation was a one-shot global that expired while awaited steps ran; it could silently route to ordinary payment. | Explicit allocation from payment panel through saved attempt fingerprint and RPC, with the same operation key on tested retry. Deferred preflight beyond the old expiry; no single-tender or offline fallback. | Passed in component/service tests; cash/card and stock effects also passed in isolated canonical SQL. |
| Online checkout followed by network loss | A second press while offline could allocate a new offline operation after an earlier online outcome was unknown. Network change during reads could also change route. | Explicit online/offline intent, unresolved-marker guard, branch/user-scoped persisted marker, and original cart kept. Test reopened the checkout after unmount with network off; no new dispatch. | Passed for tested browser-storage and connection transitions. No claim for every mobile private storage mode, multiple tabs/devices, or ambiguous offline-to-online replay. |
| Invoice confirmation and receipt | A delayed optional audit blocked confirmed-sale UI. Linked retry could show current tender instead of the frozen attempt. | Confirmation no longer waits for audit; linked receipt uses the amount sent in the frozen payload. | Confirmed-sale UI passed with deferred audit. Physical receipt and complete linked replay UI are not verified. |
| Barcode, saved items and kitchen sends | Coverage was mostly implementation-specific. Optional print exception after successful send could turn it into an apparent failed send. | Keep confirmed send and mark print unconfirmed; no second transport on the thrown-print path. Targeted barcode and retry tests; canonical branch and station print integrations. | Automated test scope only; native iPhone, Android tablet and Windows paper not tested. |
| Purchases | Rapid save could start a second write with a new reference. Late detail response could show the wrong invoice's lines. | Synchronous in-flight guard; ambiguous response holds current form and shows invoice reference; revision-scoped preview. Tested two presses, ambiguous response, and reordered detail reads. | Passed for one page session. Purchases still need durable duplicate-write protection across refreshes and devices. |
| Returns, transfers, stock counts, manufacturing | No new defect claimed from successful fixtures. | Canonical PostgreSQL fixtures for FIFO rollback, warehouse scope, atomic stock and manufacture accounting. | See execution record for coverage. |
| Day close, reporting and permissions | No new defect claimed from successful fixtures. | Cairo 10:00–02:00 cutoff, closed snapshots, role/tenant scope, historical report and Excel tests. | Fixture coverage only; not every route or permission combination. |
| Collections and supplier settlement | Separate code review found an ambiguous network error returned as a value can leave the modal available for repetition. | No change in this candidate. Needs a dedicated post-commit network-failure test and operator recovery workflow. Expense confirmation fixtures are separate. | Not accepted for the ambiguous-payment scenario. |
| Real browser-to-live-staging-readback, hardware, and exhaustive workflows | Not attempted on production. | Synthetic browser UI and canonical SQL were tested separately; isolation does not replace end-to-end staging acceptance. | Not verified: real phone/Windows printer, sustained hosted load, session expiry mid-write, two real cashiers on last stock item, and every tender/return/collection or activated-module combination. |

## Lower-complexity capacity alternative

Tested the Bulkhead pattern with the same 12 PostgreSQL connections: eight for checkout and four for kitchen/report activity, instead of the shared 12. It has no extra per-branch application queue. Four synthetic scenarios of 1,000 operations each; all invariants passed. End-to-end P95 (seconds) for the 550-operation burst:

| Branches | Strategy | Checkout | Kitchen | Reports |
| ---: | --- | ---: | ---: | ---: |
| 1 | Shared 12 | 13.31 | 13.42 | 12.62 |
| 1 | Split 8/4 | 12.08 | 11.85 | 10.68 |
| 4 | Shared 12 | 7.77 | 7.84 | 7.26 |
| 4 | Split 8/4 | 8.19 | 9.23 | 8.56 |

Do not adopt the fixed split: the four-branch workload regressed and smaller bursts were mixed. Isolation is an established pattern, not a universal configuration. See [Microsoft's Bulkhead pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/bulkhead), [Google SRE handling overload](https://sre.google/sre-book/handling-overload/), and [Stripe's idempotency model](https://docs.stripe.com/api/idempotent_requests). No third-party service was added. First protect correctness and trim unnecessary read/poll traffic; re-profile realistic branch/stock contention before changing pool admission.

## Merge gates and rollback

Keep the draft open until authenticated staging confirms whole-screen -> RPC -> persisted state on normal and disrupted checkout, outstanding purchase and supplier-payment recovery is agreed, and device tests verify real paper, station routing and preview exit. Reject a speed change that regresses checkout. The two additive recovery migrations are listed below. If a release is explicitly approved later, monitor failed/pending sales, the same-key replay rate, audit lag and print dispatch. Roll back by reverting the application commit and redeploying the last verified Cloudflare build only after authorization. Do not attempt to reverse posted business records by reverting application code.

## Execution record (2026-12-19)

- Eight targeted regression cases failed on the unchanged base: tender routing, connection mode changes, persisted checkout recovery, optional audit latency, post-send print exception, and purchase save/detail races.
- Candidate: 107 selected unit/component tests, 19 native PostgreSQL integration tests, and 8 Chromium tests passed. Chromium used intercepted synthetic services and mobile-width views; no native browser/device acceptance is claimed.
- App build and TypeScript passed; no lint errors (two existing hook-dependency warnings). Capacity run completed all 4,000 diagnostic operations with expected per-branch payment counts, stock and print queue invariants.

### متابعة: سندات التحصيل والصرف بعد فقدان رد الحفظ

| السيناريو | قبل الإصلاح | التعديل | دليل الاختبار | النتيجة |
|---|---|---|---|---|
| التحصيل ثم فقدان الرد | الاستدعاء الثاني للطريقة القديمة أنشأ سندًا ثانيًا: 20 ← 40 | معرّف ثابت للمحاولة، ويُثبّت الخادم نتيجتها في نفس معاملة القيد | PostgreSQL مع دوال المشروع الفعلية: سند واحد بقيمة 20 وإجمالي مقبوض مطابق وقيد متزن؛ نتيجة الفحص تحمل نفس رقم السند | نجح في العزل |
| سداد المورد ثم فقدان الرد | الطريقة القديمة قبلت نفس الصرف مرتين: 14 ← 28 | التحقق من سجل المحاولة، لا طلب دفع جديد | PostgreSQL: سند واحد بقيمة 14 وحركة خزينة مرتبطة وقيد متزن؛ خطأ رد فعلي الشكل في اختبار الشاشة بعد إعادة تركيبها | نجح في العزل |
| الشبكة انقطعت قبل الوصول | لا يوجد سند يمكن الاستدلال منه على نتيجة الطلب القديم | زر صريح يتحقق، ويغلق المعرف القديم إذا لم يُسجل، تحت نفس القفل الذي يستخدمه الحفظ | PostgreSQL: وصول الحفظ بعد الإغلاق لا ينشئ حركة، وإعادة الفحص لا تغيّر النتيجة | نجح في العزل |
| تغيير البيانات أو الهوية في محاولة موجودة | لا تتبع للمعرّف | ربط المعرف بالخادم بالمستخدم والفرع والجهة والطلب؛ السجل غير متاح للقراءة المباشرة | PostgreSQL: رفض معرّف قديم بمبلغ آخر أو فرع/هوية مختلفة؛ الصلاحيات الأصلية للحركة لا تزال مطبقة | نجح في العزل |
| جلستان مستقلتان أو تخزين متصفح ممسوح | لا توجد هوية مشتركة تميّز دفعًا مشروعًا جديدًا من تكرار مستقل | الحماية لنفس معرّف العملية على شاشة السندات، لا تمنع إدخال نفس المبلغ عمدًا كعمليتين مختلفتين | لم تُنفّذ تجربة أجهزة فعلية أو فقدان تخزين الجهاز | لم يُختبر |
| المشتريات بعد تحديث الصفحة، معاملة متكاملة كاملة، وطباعة فعلية | عوائق قبول ما زالت قائمة | لا تغيير إضافي لهذه المسارات في هذا التحديث | لا توجد نتائج جديدة | لم يُختبر |

**بوابة القبول:** تحقق من التطبيق والترحيل في بيئة منفصلة فيها واجهة وPostgREST ومستخدم حقيقي الاختبار؛ افصل الشبكة قبل/بعد حفظ السند ثم قارن الفاتورة وسجل الدفعات والخزينة والقيد. لا تدمج أو تنشر أو ترحّل الإنتاج بلا موافقة صريحة. يجب إتاحة الدالة الجديدة قبل تفعيل الواجهة، من دون مسار رجوع صامت للدالة القديمة. إذا لزم الرجوع بعد نشر مستقبلي، سوِّ المحاولات غير المؤكدة أولًا وأبقِ سجل المحاولات والقيود مثبتًا؛ لا تحذف الجدول أو تعكس حركة مالية عبر عملية نشر.

### متابعة: إنشاء فاتورة المشتريات بعد تحديث الصفحة

| السيناريو | المشكلة قبل الإصلاح | التعديل | دليل الاختبار | النتيجة |
|---|---|---|---|---|
| فقدان ردّ إنشاء الفاتورة | الرقم التالي بعد التحديث كان ينشئ فاتورة ومخزونًا جديدين | حفظ معرف المحاولة قبل الإرسال وربطه بالمستخدم والفرع؛ نتيجة الإنشاء تُسجّل في نفس معاملة الفاتورة | أُعيد إنتاج 10 وحدات بدل 5 بالطريق القديم؛ بالمسار الجديد بقيت فاتورة وبند وتحريك مخزون واحد بقيمة 25، وقيد متزن بصرف 25 فقط على PostgreSQL | نجح في العزل |
| تحقق بعد التحديث | يضيع تحذير المحاولة السابق | تحقق صريح من نفس المحاولة دون حمولة شراء جديدة؛ إغلاق المعرف لو لم يتسجل | اختبار الشاشة بعد إعادة التركيب واختبار PostgreSQL للطلب المتأخر؛ رفض المعرف عند تغيير الحمولة أو الفرع أو المستخدم | نجح في العزل |
| تعديل فاتورة موجودة، مرتجع، إنشاء مستقل من جهاز آخر | المسارات تختلف عن حفظ فاتورة جديدة | لا تغيير لعقود هذه المسارات؛ قاعدة منع التكرار تخص نفس معرّف المحاولة فقط | لم يُجر اختبار قبول جديد لهذه الحالات | لم يُختبر |
| الدمج والنشر | فشلت نسخة المسودة السابقة في فحص TypeScript للاختبارات | إزالة خيار Testing Library غير المدعوم مع بقاء اختبار الاسترجاع فعّالًا | اختبار TypeScript محليًا وفحص جديد على GitHub للنسخة المحدّثة | يلزم نتيجة GitHub |

الترحيل الجديد يُختبر على PostgreSQL معزول فقط، ولا يغيّر عمليات سابقة في الإنتاج. لا ترجع لواجهة تسمح بإعادة تسجيل فاتورة دون تسوية المحاولات غير المؤكدة؛ احتفظ بسجلها والقيود ولا تحذف آثارًا مالية مع النشر أو الرجوع. ما زال مطلوبًا اختبار المسار المتكامل بواجهة متصلة ببيئة اختبار، والطباعة الفعلية.

### منع المعاينة التلقائية عند الإرسال والدفع
- أكد الاختبار أن المسار القديم كان يحاول فتح نافذة بعد إرسال المطبخ من المتصفح، أو عند غياب مسار صامت لإيصال مدفوع، أو عند إتاحة بديل يدوي من برنامج ويندوز.
- بعد الإصلاح، لا يفتح الإرسال أو الدفع نافذة معاينة، ولا يحجز البديل اليدوي تلقائيًا. الطباعة الصامتة المكوّنة تستمر، والطباعة اليدوية تحتاج ضغط زرها صراحة. عدم تأكيد الطباعة لا يعيد البيع أو الإرسال أو الطباعة.
- نجحت 39 حالة مستهدفة، منها عدم فتح النافذة عند عدم ضبط طابعة أو تعذّر خدمة الطباعة، واستمرار المسار الصامت وزر الطباعة اليدوي. تجربة الآيفون وطابعة فعلية ما زالت مطلوبة.

متابعة: شمل التحقق أيضًا الإرسال من متصفح بلا طباعة صامتة، والوكيل المحمول عند غياب الطابعة، والتذاكر المستلمة من الهاتف. إذا كانت نتيجة طابور المطبخ غير مؤكدة، لا تُرسل نسخة محلية ثانية.
