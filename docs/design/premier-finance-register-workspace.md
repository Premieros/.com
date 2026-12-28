# Phase 2 — Finance registers (draft)
Date: 2026-12-28, Cairo. Parent: #625 at 8722cd13354b8a245d5c33e6f55cf74f390e59c9, with the owner's tested foundation 6569879a. Stacked PR isolates this group diff and reuses rather than duplicating the common register CSS. No merge or deployment.

## Read-only actual baseline
11/11 finance routes returned measurements in the user's authenticated Premier production browser at 1280×841; no data values copied, no export, no entry/save/approval/closing action. Production is not this branch's new build.

| Route | Header width px | Rail height px | Table client/scroll width px | Scope |
|---|---:|---:|---:|---|
| #/treasury | 1250 | 40 | 970/970 | Visual opt-in |
| #/expenses | 1250 | 40 | 970/1577 | Visual opt-in |
| #/payments | 1250 | 40 | 970/970 | Visual opt-in |
| #/shifts | 1250 | 40 | 970/970 | Excluded |
| #/finance | 1250 | 40 | 970/970 | Excluded |
| #/opening-balances | 1260 | 40 | not observed | Visual opt-in |
| #/accounts | 1250 | 40 | 970/970 | Visual opt-in |
| #/journal | 1250 | 42 | 970/970 | Visual opt-in |
| #/reconciliation | 1260 | 40 | 980/980 | Visual opt-in |
| #/employee-receivables | 1260 | 70 | 980/980 | Visual opt-in |
| #/costing | 1250 | 50 | not observed | Visual opt-in |

The header shifted 10px between long and short lists. Expenses table measured 970/1577px; keep horizontal scrolling local; employee receivables and cost rail wrapped. Costing was loading at observation. Source review: nine feature pages plus FinanceCenterPage and ShiftsPage. FinanceCenter contains sales, shifts and report destinations; shifts are operational, so neither receives this group's visual opt-in. No report file, amount, posting, account rule, receipt, data source, role or branch logic is changed.

## Changes
- Exact finance route scope; extend `data-premier-reviewed-register` shared presentation to treasury, expenses, payments, opening balances, accounts, normal journal, bank reconciliation, employee receivables, costing. Catalog scope remains intact.
- Reserve gutter, align selected finance table panels, wrap tools, bound mobile filters, modal header and body geometry. Keep expanded journal table/toolbar untouched by the new sizing rules and keep the prior focus mode.
- Keep original actions, permission checks, saved records, groups, totals, currencies, row order and exports. No change to API, migrations or print.
- Added nine-route classifier tests and synthetic actual-entry responsive Playwright test matrix (AR/EN at 390×844, 844×390, 768×1024, 1440×900). Opens/closes an account dialog without data entry or save.
- **Static checks only in this environment**; the exact-head TypeScript/build/lint/WebKit/Chromium/CI and post-change before/after screenshots remain pending. The environment lacks full checkout/dependencies and runnable engines. No proof of real financial or permission outcomes is claimed. Ensure journal expanded mode, branch isolation, cash/ledger totals, filters and exports match existing behavior with isolated fixture data before approving. No financial mutations are run against production.
- Rollback by leaving the draft unmerged or reverting this group diff. Keep #622–624 protected. Parent #625 must be verified first; separate review only, not independent deployment.

### إعادة البناء البنيوي بعد توجيه المستخدم 15:31–15:39
تستخدم المصروفات والخزنة مكوّن السجل المركزي `RegisterWorkspace` بواسطة وضع `DesignPanel` المراجع `register`/`inline` (تبقى بصمات الواجهات المحمية ومعرّفاتها ووظائفها بلا تغيير). فرع الخزنة ونوع الخزنة في صف واحد قابل للتمرير، والأرصدة الأربعة في شريط واحد بدلاً من بطاقات كبيرة. أرصدة الخزنة وملخصها اليومي والحركات تبقى ثلاثة سجلات واضحة كاملة دون بطاقات متداخلة؛ لا تغيير لأي مصدر مالي أو معادلة أو ترحيل أو قيد أو صلاحية. المصروفات تحتفظ بالبحث والتوضيح وجميع الأعمدة والإجماليات؛ لا فقد للبيانات. الاختبار الحقيقي بالبيانات المزيفة يشمل 700=250+450 ومراجعة 12 إغلاقاً و20 حركة والتبديل بين نوعي الخزنة، إضافة إلى 735 إجمالي المصروفات الثلاثين، بالعربي والإنجليزي وعلى مقاسات 1280/390/320.
- مراجعة Unslop الميدانية في بيانات اختبار: الشبكة القديمة على الهاتف كانت تغلب شريط أرصدة الخزنة وتسبب التراكب؛ تم تحديد سطح الشريط صراحةً، مع إبقاء المقاسات وقراءة الأرقام كما هي. أزيلت زخرفة غلاف الجدول وصندوق فلتر العمود المزدوج داخل السجلات الجديدة فقط. التباين المحسوب للنصوص في النسق الفاتح/الداكن 5.08:1 على الأقل، والأزرق الأصلي 7.54:1 في الفاتح و8.31:1 مع نص الزر الداكن. تمت معاينة لقطة فعلية للخزنة بالعربية بعد الإصلاح؛ لسه توحيد صف أدوات الصفحة الخارجية لكل الشاشات يحتاج مرحلة منفصلة لضمان عدم قص القوائم المنبثقة.
- لقطة الوضع الليلي الفعلية كشفت قائمة اختيار عمود بخلفية نظامية فاتحة وخط فاتح؛ ضبط `color-scheme` والألوان الصريحة عالج المشكلة. نجحت اختبارات الخزنة الثلاثة بعد التصحيح (عربي فاتح، إنجليزي فاتح، عربي داكن؛ 1280/390/320)، وفُحصت لقطة الهاتف الداكنة. بقيت كل قيم الخزنة ومصادرها ظاهرة عبر التمرير.
