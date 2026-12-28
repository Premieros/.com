# Phase 1 — Catalog, inventory and purchasing workspace

**Date:** 2026-12-28 (Cairo)
**Base:** `work/premier-stable-workspace-contract` at `6569879aa31252e7d9240bb51824133a5cff33eb`.
**Review branch:** `work/premier-catalog-supply-workspace`. The PR targets the verified base branch rather than main, so the review contains only this group's changes. No deployment or merge.

## Intent and safeguards
Keep Premier's identity and existing Cairo font, RTL/LTR, fixed shell, route grants, branch scope, data, controls, native table calculations and document workflows. Only opt in the catalog and supply paths already covered by the stable frame. Preserve every existing view mode and data action. No reports, sales/POS/printing, finance, settings, API, migration, permissions or storage changes. No new dependency. A later group needs a separate implementation and review.

## Read-only production baseline
Inspected the actual authenticated Premier application at a 1280 × 841 viewport (Arabic/RLT) from the user's browser. This is the *production baseline*, not a preview of the unmerged branch. No data were created, saved, edited, downloaded or exported. The measurements deliberately contain no row data, customer names, financial quantities, images or private account identifiers. Routes and structural measurements only. Some pages may be loading at the time of an observation. 24 of 25 reads returned geometry; purchasing invoices timed out. Batches displayed a table error; investigation remains separate (no business/data logic touched).

| Visible route | Baseline observation | Header width px | Tool rail height px | Table client/scroll width px |
|---|---|---:|---:|---:|
| #/products | مرئي | 1250 | 98 | لم يظهر عند القياس |
| #/raw-materials | مرئي | 1250 | 42 | 970/970 |
| #/categories | مرئي | 1260 | 40 | 1000/1000 |
| #/pricing | مرئي | 1260 | 40 | لم يظهر عند القياس |
| #/product-modifiers | مرئي | 1260 | 40 | لم يظهر عند القياس |
| #/product-modifier-options | مرئي | 1260 | 40 | لم يظهر عند القياس |
| #/inventory-units | مرئي | 1260 | 40 | 980/980 |
| #/production | مرئي | 1260 | 40 | لم يظهر عند القياس |
| #/stock-balances | مرئي | 1260 | 42 | لم يظهر عند القياس |
| #/transfers | مرئي | 1250 | 42 | 970/970 |
| #/stock-counts | مرئي | 1260 | 40 | 980/980 |
| #/inventory-center | مرئي | 1250 | 40 | 970/970 |
| #/stock-health | مرئي | 1260 | 40 | 980/980 |
| #/inventory | مرئي | 1250 | 40 | لم يظهر عند القياس |
| #/warehouses | مرئي | 1260 | 50 | لم يظهر عند القياس |
| #/inventory-ledger | مرئي | 1250 | 40 | 970/1358 |
| #/inventory-batches | مرئي؛ حالة خطأ الجدول | 1260 | 42 | لم يظهر عند القياس |
| #/stock-valuation | مرئي؛ فارغ | 1260 | 40 | 980/980 |
| #/waste-center | مرئي؛ فارغ | 1260 | 40 | 1000/1210 |
| #/purchases | لم تُحمَّل | — | — | — |
| #/purchases/requests | مرئي؛ فارغ | 1260 | 40 | 980/1015 |
| #/suppliers | مرئي | 1260 | 40 | لم يظهر عند القياس |
| #/procurement-center | مرئي | 1250 | 40 | 990/990 |
| #/purchases/rfqs | مرئي؛ فارغ | 1260 | 40 | 980/980 |
| #/purchases/receiving | مرئي؛ فارغ | 1260 | 40 | 980/1062 |

Findings:
- The header was already 56px high, sidebar 224px wide. Header width alternated between 1250px and 1260px when the classic document scrollbar appeared/disappeared. Sidebar and main width moved by the same amount. Keep a reserved gutter in this group.
- Tool rails were relative on production and measured 40–98px tall (wrapping and custom controls vary). The stable base makes them sticky; this pass preserves necessary wrapping and gives a consistent minimum row and gap. No fixed height that would clip actions.
- Raw materials, transfers, ledger and purchase requests use shared DataTable but panel insets varied by approximately 10px. One wide ledger table measured 970px client width / 1358px scroll width; native tables are separate containers. Align the named register panels while preserving actual local overflow.
- Several table-heavy and native pages were reviewed in source (28 route component files including detail/setup and low-stock), including shared Layout, DataTable, WorkspaceDisclosure, Modal, DesignSurface and DesignListPanel. Centers on deployed baseline may differ from branch source; verify the compiled branch separately.

## Changes and acceptance 
| Area | Prior behavior | This change |
|---|---|---|
| Header / sidebar / content | width changes when vertical scrollbar toggles | route-scoped document gutter, reuse existing fixed layout and motion tokens |
| Toolbar | varied minimum and narrow controls | minimum row is shared control height plus 8px, wrapping and gaps stay flexible |
| Filters | mobile hard-coded top and absolute/anchored desktop | mobile fixed rails follow header and control tokens, have viewport-bounded height and local scrolling; desktop existing anchors remain |
| Tables | default panel insets; native and shared tables use different markup | align selected table panel edges and ensure local horizontal ownership; wrap toolbar when necessary; keep table/cards, sorting, rows, totals, pagination, export |
| Modal | separate portaled shell; header truncates long titles | scope presentation through active route, preserve focus/lock/escape/handlers; bounded height, wrap full title and 44px close target |
| Route grants | existing | unchanged; 26 explicit visual routes and product detail/setup only |

### Evidence / release gates
- **Passed — static executable route check:** Node 24 type stripping executed the exact classifier (local import alias changed only for execution); 26 unique opt-ins, 82 named destinations, and 10 dynamic/protected examples checked. This is not the full application build.
- **Passed — source audit:** direct inspection of route, component and stylesheet source; no business handler or permission changes.
- **Passed — file overlap check:** #622 (8 paths; current head 6e6f356098294fad4424688e81426a1f0aaed323), #623 (6 paths; 949cfeb4e8c648824664dc18e4fe7b20643e778a), #624 (14 paths; 0479ea66d04351617f3bc9791caabd3a88bf2d19); zero common changed paths with this group's initial comparison. Recheck upon rebasing/approval.
- **Owner-reported prior result, not re-run here:** 14/14 WebKit tests, 85-screen audit, TypeScript and build were reported successful at the base SHA. Do not attribute them to this branch.
- **Added, not yet executed:** Vitest route scope checks and 8 Playwright actual-entry scenarios (2 languages × 4 sizes: 390×844, 844×390, 768×1024, 1440×900). Each runs seven real application routes with network-mocked synthetic data; checks header width/position, no document horizontal scroll, scoped sticky rail, local table overflow, and opens/closes a real category modal and ledger filters without saving. CI config includes these tests in Chromium and WebKit. 
- **Not tested on new head:** exact-head TypeScript (app/test), lint, build, Playwright engines and full CI. This environment does not contain the repository checkout, application dependencies, or runnable local Chromium/WebKit binaries. Do not treat screenshots from production baseline as evidence of changed build. No actual post-change screenshots or production preview were made. The group is **draft, awaiting verification**.
- **Pending before approval:** real build and all 26 routes and detail/setup at desktop/tablet/phone including 320px; before/after screenshots using only synthetic data; denied/limited-role navigation, actual permission/branch checks; confirm long and short lists and all forms (not just category modal), filter menus, sorting, export, local scroll and return from details. Investigate baseline batch failure and purchase invoice timeout. 
- Financial, administration and settings groups are separate pending iterations, not claimed complete. Reports #622–624 are excluded. Keep finance center embedded report and printing/device settings isolated.
- **Rollback:** revert this group's opt-in/style/test/doc commits (no DB or data reversal required), or leave draft unmerged. No merge or publish.

### معيار المستخدم الإضافي (28 ديسمبر، 15:17–15:19 القاهرة)
- في المقاس نفسه: الهيدر والحواف والشريط الجانبي ومقاس أدوات التحكم ومساحة المحتوى متطابقة بين الشاشات، دون اهتزاز عند الانتقال. يسمح بالتكيف فقط عند نقاط تقاطع الهاتف والتابلت والكمبيوتر.
- الصف الأول للشاشة يبدأ بالحالة «الكل» عند وجود حالات، ثم أدوات البحث والتصفية والعمل في صف واحد. على المساحات الصغيرة يتم تمرير الصف داخلياً، دون قص الأسماء/الحقول أو نقل الأدوات إلى صفوف متراكمة. لا تُحذف أداة متاحة بالصلاحية.
- مثال المستخدم الفعلي: المخزون داخل مركز العمليات؛ جمع حالات الخامات والبحث والفرع (إن كان متاحاً) والمخزن في `WorkspaceScrollRow` المشترك، دون تغيير أي شرط تصفية أو استعلام أو صلاحية. الأعمدة لها عرض طبيعي وتمرَّر داخل الجدول. لا يُعمّم `overflow` على النوافذ المنبثقة؛ اختبر الفلاتر والنوافذ خارج حدود شريط التمرير في كل مجموعة.
- اختبار مرجعي: التطبيق الفعلي ببيانات اصطناعية معزولة، المباشر والمضمن داخل المركز، العربية والإنجليزية، 1280/390/320px، تطابق ارتفاع كل أداة (40px سطح المكتب / 44px الهاتف)، التصفية والبحث، عدم توسع الصفحة أو الكتابة الحقيقية.

### وضوح الشاشة قبل كثافة العرض (توجيه 15:31 القاهرة)
إعادة ترتيب المحتوى لا تصغير الخط: شاشة السجل تعرض جدولاً واحداً بعرض طبيعي أولاً، وتبقى بطاقات الأصناف اختياراً صريحاً. ملخصات الأصناف الأربعة تبقى بقيمها نفسها في شريط خفيف واحد قابل للتمرير، لا أربعة صناديق كبيرة. في شاشة خامات المخزون المباشرة والمضمنة داخل مركز العمليات، يزال الإطار والزخرفة المتكرران دون إخفاء عنوان أو أداة أو معلومة، ويبقى سطح الجدول هو السطح الأساسي. يطبق النمط على المجموعات الأخرى بعد اختبار حقيقي لكل شاشة؛ لا تنسخ أصول Foodics أو علامتها، ولا تغيّر البيانات أو الصلاحيات أو العمليات.
- تنفيذ بنيوي لا طلاء CSS: `RegisterWorkspace` مكوّن مركزي جديد لسجل العمل، عنوان دلالي، شريط أدوات أفقي واحد مشترك مع تمرير داخلي، ثم المحتوى/الجدول مباشرة. تم تركيب خامات المخزون عليه بدلاً من بطاقة `DesignPanel` المتداخلة. لا يعاد استعماله عشوائياً في النوافذ أو البيع قبل فحص المسار؛ لكل سجل مراجعة البيانات والأفعال والفلترة والمقاس الحقيقي. المنتج يبدأ بجدول؛ الشبكة خيار صريح محفوظ وظيفياً. هذه بداية إعادة البناء وليست ادعاء اكتمال كل 85 شاشة أو مطابقته البصرية لموقع خارجي.
