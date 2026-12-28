# Phase 3 — Administration and settings navigation (draft)
Date: 2026-12-28, Cairo. Parent: finance draft #626 at ec3f085e879fd8202ba8a14754c6de35c758167a. Base chain: #625 > 6569879a. Separate stacked review so the shared register presentation is reusable without duplicating CSS. No merge or publication.

## Actual production baseline (read-only)
11/11 routes returned structural measurements in Arabic at 1280×841. No users, roles, settings, credential fields, permissions, data import/export, access, domain, or integration changes were performed. No customer/branch row data or credentials copied. Production is not a preview of the branch.

| Route | Header width px | Tool rail height px | Table client/scroll width px | Scope |
|---|---:|---:|---:|---|
| #/branches | 1250 | 40 | 970/970 | Register |
| #/users | 1260 | 40 | 980/980 | Register |
| #/approvals | 1250 | 40 | not observed | Register |
| #/administration | 1250 | 40 | 970/970 | Navigation only |
| #/super-admin | 1250 | 40 | not observed | Navigation only |
| #/permissions | 1250 | 40 | not observed | Register |
| #/system-health | 1250 | 40 | not observed | Excluded — operational monitoring |
| #/settings | 1250 | 50 | not observed | Navigation only |
| #/settings/integrations | 1250 | 40 | not observed | Register |
| #/ai-connections | 1250 | 40 | not observed | Register |
| #/import-export | 1250 | 40 | not observed | Register |

Source inspection of all 11 components and the CenterGrid/CenterPageContent registry revealed that AdministrationCenter can mount AuditLog, SystemHealth, settings and kitchen-station pages inline. SuperAdmin has receipt/printer defaults and audit data; Settings defaults to branch profile/receipts and exposes a printer launcher. A blanket route-wide treatment could style protected content. Therefore:
- Apply the existing shared reviewed-register UI only to branches, users, approvals, permissions, integrations, AI connections, import/export (7 exact routes). Align known table/filter panel edges and keep existing controls, role and branch checks.
- In administration, super-admin and settings routes style **only existing navigation rails** by their specific test IDs. Never mark these mixed routes as reviewed registers. Add one non-functional test ID to existing super-admin tab bar. No change to settings forms, print pane, receipt layout, integration actions, access grants, or operations.
- SystemHealth and audit log remain outside the new opt-in; kitchen stations, POS, sales, print and report scope untouched. Existing app header remains the established fixed shell on the mixed routes.
- Users, permissions, super-admin, integration and import/export tests must never save/submit/change grants, credentials or data. The scope test checks 82 named routes and explicit exclusions; synthetic actual-entry tests visit seven registers plus three navigation-only routes (AR/EN at 390×844, 844×390, 768×1024, 1440×900), opening and closing only the synthetic branch modal. No actual customer or organization data in tests.

## Approval gates
Added exact-scope and actual-entry tests; full exact-head TypeScript/lint/build/Chromium/WebKit/CI and actual before/after images are pending. No full checkout/dependencies/browser engines in this execution environment. Verify all role/branch matrix, print and sale regression safety, settings forms, long/short content, mobile touch and focus, table scroll, filters, permissions and actual unchanged action behavior with synthetic data. Parent #625 then #626 must pass before approving this separate group diff. No deployment, no database migration, no permission change. Rollback by leaving drafts unmerged or reverting this group.

### سجل الإدارة الهادئ (Unslop)
استخدام المكوّن `DesignPanel` بوضع `register` في المستخدمين والفروع؛ عنوان الصفحة وأدواتها والجدول مباشرة بلا بطاقات متداخلة. البحث في شريط السجل، دون تغيير أي صلاحية أو تصفية أو عملية حساب أو نافذة تعديل أو حفظ. استخدام نفس الألوان المحايدة والأزرق الأصلي والضوابط الفاتحة/الداكنة في المسارات الإدارية المراجعة فقط؛ محتوى الإعدادات التشغيلية والمطبخ والطباعة والصلاحيات الداخلية يبقى كما هو إلى حين فحصه المستقل. وثيقة التوجيه المشتركة `premier-unslop-direction.md` تحمل مصدر المنهج.
