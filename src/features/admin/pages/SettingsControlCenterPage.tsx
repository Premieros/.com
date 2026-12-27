import { useBranchScope } from '@/lib/branchScope';
import { useBranchWebsitePublication } from '@/features/qr/useBranchWebsitePublication';
import { WebsitePhotosSettings } from '@/features/qr/WebsitePhotosSettings';
import { WebsiteTextSettings } from '@/features/qr/WebsiteTextSettings';
import { WebsiteSocialSettings } from '@/features/qr/WebsiteSocialSettings';
import { CustomerOrderSettings } from '@/features/qr/CustomerOrderSettings';
import { useEffect, useState, useMemo, useRef } from 'react';
import {
  Palette,
  Languages,
  Store,
  Users,
  ShieldAlert,
  Save,
  Loader2,
  CalendarClock,
  Percent,
  LockKeyhole,
  Unlock,
  Boxes,
  CheckCircle2,
  AlertTriangle,
  Landmark,
  Smartphone,
  X,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase } from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useTheme } from '@/context/ThemeContext';
import { useAuth } from '@/context/AuthContext';
import { useSettings } from '@/context/SettingsContext';
import { useBranches } from '@/hooks/useBranches';
import { useToast } from '@/components/Toast';
import { Card, PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/Button';
import { Input, Select, Textarea } from '@/components/Input';
import { logAudit } from '@/lib/audit';
import { findUiTheme, UI_THEMES } from '@/lib/themes';
import type { BranchSettings } from '@/lib/types';
import { useCan } from '@/lib/permissions';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { APP_ROUTES } from '@/core/navigation/routes';
import { MAX_THERMAL_LOGO_LENGTH, normalizeKitchenHeading, safeThermalLogoSrc } from '@/features/pos/services/localPrintAgent';
import { ThermalPrintDesignPreview } from '@/features/pos/components/settings/ThermalPrintDesignPreview';
import { PrinterSettingsLauncher } from '@/features/pos/components/settings/PrinterSettingsLauncher';

type SettingsTab = 'website_social' | 'customer_orders' | 'branch_profile' | 'tax' | 'business_day' | 'inventory' | 'payments' | 'branch_staff' | 'appearance' | 'language';

// Match section labels only. Search is navigation, never a permission check,
// data query, or automatic selection of a settings workspace.
function normalizeSectionSearch(value: string): string {
  return value.normalize('NFKC').toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

async function encodeReceiptLogo(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
    throw new Error('RECEIPT_LOGO_UNSUPPORTED');
  }
  const bitmap = await createImageBitmap(file, { resizeWidth: 320, resizeQuality: 'high' });
  try {
    if (!bitmap.width || !bitmap.height) throw new Error('RECEIPT_LOGO_INVALID');
    const scale = Math.min(1, 320 / bitmap.width, 160 / bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('RECEIPT_LOGO_CONVERSION_FAILED');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const src = canvas.toDataURL('image/jpeg', 0.86);
    if (src.length > MAX_THERMAL_LOGO_LENGTH || !safeThermalLogoSrc(src)) {
      throw new Error('RECEIPT_LOGO_TOO_LARGE');
    }
    return src;
  } finally {
    bitmap.close();
  }
}

type StaffScope = { userId: string; branchId: string };
type StaffState = { scope: StaffScope; status: 'loading' | 'ready' | 'error'; rows: UserRow[] };

interface UserRow {
  id: string;
  full_name: string;
  email: string;
  role: string;
  is_active: boolean;
}

export function SettingsControlCenterPage() {
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const { t, lang, setLang, languageLocked, lockLanguagePreference, unlockLanguagePreference } = useLanguage();
  const { theme, setTheme, uiTheme, setUiTheme, accent, setAccent } = useTheme();
  const { settings, branchSettingsMap, saveBranchSettings } = useSettings();
  const { branches } = useBranches();
  const { show } = useToast();
  const can = useCan();
  const { canAccessPath } = useOrganizationModules();
  const isAr = lang === 'ar';

  const isSuperAdmin = user?.role === 'super_admin';
  const canViewBranchStaff = can('users.view');
  const canOpenIntegrations = can('settings.manage') && canAccessPath(APP_ROUTES.integrations);

  const [active, setActive] = useState<SettingsTab>('branch_profile');
  const [sectionSearch, setSectionSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const branchSaveLock = useRef(false);
  const [convertingLogo, setConvertingLogo] = useState(false);
  const [customerTheme, setCustomerTheme] = useState<'light' | 'dark'>('dark');
  const [themeSaving, setThemeSaving] = useState(false);
  const [themeMessage, setThemeMessage] = useState('');


  // Branches are supplied by the explicit-assignment RLS policy. Never
  // select a branch just because the locally signed-in role is owner.
  const { actionBranchId } = useBranchScope();
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [branchForm, setBranchForm] = useState<Partial<BranchSettings>>({});

  const [staffState, setStaffState] = useState<StaffState | null>(null);
  const [staffReload, setStaffReload] = useState(0);

  const targetBranchId = branches.find(branch => branch.id === selectedBranchId)?.id
    || branches.find(branch => branch.id === actionBranchId)?.id
    || branches.find(branch => branch.id === user?.branch_id)?.id
    || '';
  const websiteBranchId = targetBranchId;
  const { origin: websiteOrigin } = useBranchWebsitePublication(can('website.edit') ? websiteBranchId : null);
  // Staff data is scoped to the selected authorized branch, current actor,
  // and explicit view permission; an obsolete request cannot reopen the tab.
  const staffScope = useMemo<StaffScope | null>(() => active === 'branch_staff' && canViewBranchStaff && user?.id && targetBranchId
    ? { userId: user.id, branchId: targetBranchId } : null,
  [active, canViewBranchStaff, user?.id, targetBranchId]);
  const section = (active === 'website_social' && !websiteOrigin) || (active === 'branch_staff' && !staffScope) ? 'branch_profile' : active;
  const currentStaff = staffScope && staffState?.scope === staffScope ? staffState : null;
  const branchStaff = currentStaff?.status === 'ready' ? currentStaff.rows : [];
  const loadingStaff = !!staffScope && (!currentStaff || currentStaff.status === 'loading');
  useEffect(() => {
    if (searchParams.get('section') !== 'website_social') return;
    const requestedBranch = searchParams.get('website_branch');
    if (requestedBranch) {
      if (!branches.some(branch => branch.id === requestedBranch)) return;
      setSelectedBranchId(requestedBranch);
    }
    setActive('website_social');
  }, [searchParams, branches]);
  useEffect(() => {
    let alive = true;
    setThemeMessage('');
    if (!websiteBranchId || !websiteOrigin) return;
    void supabase.rpc('branch_website_theme_settings', { p_branch: websiteBranchId })
      .then(({ data, error }) => {
        if (!alive) return;
        if (error) setThemeMessage(isAr ? 'تعذر تحميل مظهر موقع الفرع' : 'Could not load branch website theme');
        else if (data === 'dark' || data === 'light') setCustomerTheme(data);
      });
    return () => { alive = false; };
  }, [websiteBranchId, websiteOrigin, isAr]);

  const publishBranchTheme = async (mode: 'light' | 'dark') => {
    if (!websiteBranchId || !websiteOrigin) return;
    setThemeSaving(true); setThemeMessage('');
    const { error } = await supabase.rpc('branch_website_theme_save', { p_branch: websiteBranchId, p_mode: mode });
    setThemeSaving(false);
    if (error) {
      setThemeMessage(isAr ? 'تعذر نشر المظهر لموقع الفرع: ' + error.message : 'Customer theme could not be published: ' + error.message);
    } else {
      setCustomerTheme(mode);
      setThemeMessage(isAr ? 'تم نشر المظهر على موقع الفرع وصفحة الطلبات.' : 'Branch customer theme published.');
    }
  };

  const changeThemeMode = (mode: 'light' | 'dark') => {
    setTheme(mode);
    void publishBranchTheme(mode);
  };

  useEffect(() => {
    if (targetBranchId) {
      const row = branchSettingsMap[targetBranchId] || null;
      setBranchForm({
        branch_id: targetBranchId,
        receipt_header: row?.receipt_header ?? '',
        receipt_footer: row?.receipt_footer ?? '',
        logo_url: row?.logo_url ?? '',
        customer_receipt_width_mm: row?.customer_receipt_width_mm ?? null,
        customer_receipt_layout: row?.customer_receipt_layout ?? null,
        kitchen_receipt_print_enabled: row?.kitchen_receipt_print_enabled ?? true,
        kitchen_receipt_width_mm: row?.kitchen_receipt_width_mm ?? null,
        kitchen_receipt_heading: row?.kitchen_receipt_heading ?? null,
        tax_rate: row?.tax_rate ?? null,
        tax_enabled: row?.tax_enabled ?? null,
        currency: row?.currency ?? '',
        low_stock_threshold: row?.low_stock_threshold ?? null,
        allow_negative_stock: row?.allow_negative_stock ?? undefined,
        business_day_mode: row?.business_day_mode ?? 'fixed_time',
        business_day_start: row?.business_day_start ?? '10:00',
        business_day_end: row?.business_day_end ?? '02:00',
        auto_close_shift_at_day_end: row?.auto_close_shift_at_day_end ?? true,
        manual_transfer_enabled: row?.manual_transfer_enabled ?? false,
        instapay_handle: row?.instapay_handle ?? '',
        bank_transfer_details: row?.bank_transfer_details ?? '',
      });
    }
  }, [targetBranchId, branchSettingsMap]);

  useEffect(() => {
    if (!staffScope) {
      setStaffState(null);
      return;
    }
    let alive = true;
    const scope = staffScope;
    setStaffState({ scope, status: 'loading', rows: [] });
    void (async () => {
      try {
        const { data, error } = await supabase
          .from('users')
          .select('id, full_name, email, role, is_active')
          .eq('branch_id', scope.branchId)
          .order('full_name');
        if (!alive) return;
        setStaffState(error || !Array.isArray(data)
          ? { scope, status: 'error', rows: [] }
          : { scope, status: 'ready', rows: data as UserRow[] });
      } catch {
        if (alive) setStaffState({ scope, status: 'error', rows: [] });
      }
    })();
    return () => { alive = false; };
  }, [staffScope, staffReload]);

  const pickTheme = (key: string) => {
    const p = findUiTheme(key);
    if (!p) return;
    setUiTheme(key);
    void publishBranchTheme(p.mode);
  };

  const selectReceiptLogo = async (file: File | undefined) => {
    if (!file || !targetBranchId) return;
    const branchId = targetBranchId;
    setConvertingLogo(true);
    try {
      const src = await encodeReceiptLogo(file);
      setBranchForm((previous) => previous.branch_id === branchId
        ? { ...previous, logo_url: src }
        : previous);
    } catch {
      show(isAr ? 'تعذرت قراءة الصورة. اختَر PNG أو JPG أو WebP حتى ٥ ميجابايت.' : 'Could not open the image. Choose a PNG, JPG, or WebP up to 5 MB.', 'error');
    } finally {
      setConvertingLogo(false);
    }
  };

  const saveBranchSpecific = async () => {
    if (!can('settings.manage') || branchSaveLock.current ||
        !targetBranchId || branchForm.branch_id !== targetBranchId || convertingLogo) return;
    // Each Save button owns only the settings shown in its section. Never
    // overwrite another section using an old or inherited form snapshot.
    let patch: Partial<BranchSettings>;
    switch (section) {
      case 'branch_profile':
        patch = {
          customer_receipt_width_mm: branchForm.customer_receipt_width_mm ?? null,
          customer_receipt_layout: branchForm.customer_receipt_layout || null,
          kitchen_receipt_print_enabled: branchForm.kitchen_receipt_print_enabled ?? true,
          kitchen_receipt_width_mm: branchForm.kitchen_receipt_width_mm ?? null,
          kitchen_receipt_heading: normalizeKitchenHeading(branchForm.kitchen_receipt_heading) || null,
          receipt_header: branchForm.receipt_header || null,
          receipt_footer: branchForm.receipt_footer || null,
          logo_url: branchForm.logo_url || null,
        };
        break;
      case 'tax':
        patch = {
          tax_rate: branchForm.tax_rate != null && !Number.isNaN(branchForm.tax_rate) ? branchForm.tax_rate : null,
          tax_enabled: branchForm.tax_enabled ?? null,
        };
        break;
      case 'business_day':
        patch = {
          business_day_mode: branchForm.business_day_mode || 'fixed_time',
          business_day_start: branchForm.business_day_start || '00:00',
          business_day_end: branchForm.business_day_end || '00:00',
          auto_close_shift_at_day_end: branchForm.auto_close_shift_at_day_end ?? false,
        };
        break;
      case 'inventory':
        patch = {
          low_stock_threshold: branchForm.low_stock_threshold != null && !Number.isNaN(branchForm.low_stock_threshold)
            ? branchForm.low_stock_threshold : null,
          allow_negative_stock: branchForm.allow_negative_stock ?? null,
        };
        break;
      case 'payments':
        patch = {
          manual_transfer_enabled: branchForm.manual_transfer_enabled ?? false,
          instapay_handle: branchForm.instapay_handle?.trim() || null,
          bank_transfer_details: branchForm.bank_transfer_details?.trim() || null,
        };
        break;
      default:
        return;
    }
    branchSaveLock.current = true;
    setSaving(true);
    try {
      const ok = await saveBranchSettings(targetBranchId, patch);
      if (ok) {
        await logAudit('update', 'branch_settings', targetBranchId);
        show(isAr ? 'تم حفظ إعدادات الفرع بنجاح' : 'Branch settings saved successfully', 'success');
      } else {
        show(isAr ? 'فشل حفظ إعدادات الفرع' : 'Failed to save branch settings', 'error');
      }
    } catch {
      show(isAr ? 'تعذر تأكيد حفظ الإعدادات. تحقق من القيم المحفوظة قبل إعادة المحاولة.' : 'Could not confirm the settings save. Check the saved values before retrying.', 'error');
    } finally {
      branchSaveLock.current = false;
      setSaving(false);
    }
  };

  const SECTIONS: { key: SettingsTab; label: string; icon: React.ReactNode }[] = [
    { key: 'website_social', label: isAr ? 'الموقع وروابط التواصل' : 'Website & Social Links', icon: <Smartphone className="w-4 h-4" /> },
    { key: 'customer_orders', label: isAr ? 'طلبات العملاء والمنيو' : 'Customer Orders & Menu', icon: <Smartphone className="w-4 h-4" /> },
    { key: 'branch_profile', label: isAr ? 'بيانات الفرع والطباعة' : 'Branch Profile & Receipts', icon: <Store className="w-4 h-4" /> },
    { key: 'tax', label: isAr ? 'الضريبة' : 'Tax', icon: <Percent className="w-4 h-4" /> },
    { key: 'business_day', label: isAr ? 'اليوم المالي والشفتات' : 'Business Day & Shifts', icon: <CalendarClock className="w-4 h-4" /> },
    { key: 'inventory', label: isAr ? 'المخزون والبيع بالسالب' : 'Inventory & Negative Stock', icon: <Boxes className="w-4 h-4" /> },
    { key: 'payments', label: isAr ? 'InstaPay والتحويل البنكي' : 'InstaPay & Bank Transfer', icon: <Landmark className="w-4 h-4" /> },
    ...(canViewBranchStaff ? [{ key: 'branch_staff' as const, label: isAr ? 'طاقم عمل الفرع' : 'Branch Staff', icon: <Users className="w-4 h-4" /> }] : []),
    { key: 'appearance', label: isAr ? 'المظهر والثيم' : 'Appearance & Theme', icon: <Palette className="w-4 h-4" /> },
    { key: 'language', label: isAr ? 'اللغة والتوطين' : 'Language', icon: <Languages className="w-4 h-4" /> },
  ];
  const searchWords = normalizeSectionSearch(sectionSearch).split(/\s+/).filter(Boolean);
  const visibleSections = SECTIONS
    .filter(sec => sec.key !== 'website_social' || websiteOrigin)
    .filter(sec => searchWords.every(word => normalizeSectionSearch(sec.label).includes(word)));

  return (
    <div className="space-y-6">
      {isSuperAdmin && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-ui-surface border border-ui-border">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-600 text-white shadow-sm">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div>
              <p className="font-bold text-sm text-ui-text">
                {isAr ? 'أنت مسجل بصلاحية المدير العام (Super Admin)' : 'You are logged in as Super Admin'}
              </p>
              <p className="text-xs text-ui-subtle">
                {isAr
                  ? 'لإدارة إعدادات المنشأة المركزية، المنظمات، والصلاحيات الكاملة، تفضل بزيارة لوحة المدير العام'
                  : 'Manage master enterprise settings, tenant organizations, and the full RBAC matrix in the Super Admin hub'}
              </p>
            </div>
          </div>
          <Link to={APP_ROUTES.superAdmin}
            className="inline-flex min-h-10 items-center justify-center rounded-lg border border-ui-border px-3 text-sm font-semibold text-ui-primary hover:bg-ui-page-alt">
            {isAr ? 'لوحة تحكم المدير العام' : 'Super Admin Hub'}
          </Link>
        </div>
      )}

      <PageHeader
        title={t('settings')}
        subtitle={isAr ? 'إدارة وتخصيص إعدادات الفرع، الإيصالات، والمظهر' : 'Manage branch configurations, receipts, and appearance'}
        primaryAction={<PrinterSettingsLauncher inline />}
        actions={branches.length > 1 ? (
          <div className="w-52 shrink-0">
            <Select
              value={targetBranchId}
              onChange={(e) => setSelectedBranchId(e.target.value)}
              aria-label={isAr ? 'الفرع النشط للإعدادات' : 'Settings branch'}
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {isAr ? b.name : b.name_en || b.name}
                </option>
              ))}
            </Select>
          </div>
        ) : undefined}
      />

      <Link to={APP_ROUTES.aiConnections} data-testid="settings-ai-link"
        className="flex min-h-14 items-center justify-between gap-3 rounded-2xl border border-brand-500/30 bg-brand-600/5 p-4 text-sm font-bold text-ui-text hover:bg-brand-600/10">
        <span>{isAr ? 'ربط الذكاء الاصطناعي (MCP)' : 'Connect AI (MCP)'}</span>
        <span className="text-brand-600">{isAr ? 'فتح الشاشة' : 'Open'}</span>
      </Link>
      {canOpenIntegrations && (
        <Link
          to={APP_ROUTES.integrations}
          data-testid="settings-integrations-link"
          className="flex min-h-14 items-center justify-between gap-3 rounded-2xl border border-brand-500/30 bg-brand-600/5 p-4 text-sm font-bold text-ui-text hover:bg-brand-600/10"
        >
          <span className="flex items-center gap-2"><Smartphone className="h-5 w-5 text-brand-600" />
            {isAr ? 'التكاملات والربط — الضرائب المصرية والسعودية وتطبيقات التوصيل' : 'Integrations Hub — Egypt, Saudi Arabia and delivery apps'}
          </span>
          <span className="text-brand-600">{isAr ? 'فتح الشاشة' : 'Open'}</span>
        </Link>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-4 md:gap-6">
        <div className="min-w-0 space-y-3 md:col-span-1">
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Input type="search" label={isAr ? 'البحث في أقسام الإعدادات' : 'Search settings sections'}
                placeholder={isAr ? 'اسم القسم' : 'Section name'}
                value={sectionSearch} onChange={event => setSectionSearch(event.target.value)}
                className="[&::-webkit-search-cancel-button]:appearance-none" />
            </div>
            {sectionSearch && <Button variant="outline" size="sm" className="shrink-0 min-h-11 px-3"
              aria-label={isAr ? 'مسح بحث الإعدادات' : 'Clear settings search'}
              onClick={() => setSectionSearch('')}><X className="h-4 w-4" aria-hidden="true" /></Button>}
          </div>
          <div data-testid="settings-section-rail" className="flex gap-2 overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:block md:space-y-1 md:overflow-visible md:pb-0">
            {visibleSections.map((sec) => (
              <button
                key={sec.key}
                onClick={() => setActive(sec.key)}
                className={`flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-3.5 py-2.5 text-sm font-semibold transition text-start md:w-full md:gap-3 md:py-3 ${
                  section === sec.key
                    ? 'bg-brand-600 text-white shadow-sm shadow-brand-500/20'
                    : 'bg-ui-surface hover:bg-ui-page-alt text-ui-muted hover:text-ui-text border border-ui-border/50'
                }`}
              >
                {sec.icon}
                <span>{sec.label}</span>
              </button>
            ))}
            {visibleSections.length === 0 && <p role="status" className="text-xs text-ui-subtle py-2">{isAr ? 'لا توجد أقسام إعدادات مطابقة' : 'No matching settings sections'}</p>}
          </div>
        </div>

        <div className="md:col-span-3 space-y-6">
          {section === 'website_social' && websiteOrigin && websiteBranchId && <><WebsiteTextSettings key={`text-${websiteBranchId}`} branchId={websiteBranchId} /><WebsitePhotosSettings key={`photos-${websiteBranchId}`} branchId={websiteBranchId} /><WebsiteSocialSettings key={websiteBranchId} branchId={websiteBranchId} /></>}
          {section === 'customer_orders' && <CustomerOrderSettings key={targetBranchId} branchId={targetBranchId}
            publishedTheme={websiteOrigin && websiteBranchId === targetBranchId && can('website.edit') ? { mode: customerTheme, saving: themeSaving, message: themeMessage, publish: publishBranchTheme } : undefined} />}
          {section === 'branch_profile' && (
            <Card className="space-y-6 p-4 sm:p-6">
              <div>
                <h2 className="text-lg font-bold text-ui-text">{isAr ? 'تصميم إيصال العميل وتذكرة المطبخ' : 'Customer Receipt & Kitchen Ticket Design'}</h2>
                <p className="text-xs text-ui-subtle">{isAr ? 'التغييرات تخص الفرع المحدد. المعاينة عينة لا تطبع ولا تسجّل طلبًا.' : 'Changes apply to the selected branch. The sample does not print or create an order.'}</p>
              </div>

              <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <section className="space-y-4 rounded-xl border border-ui-border p-3">
                  <h3 className="font-bold text-ui-text">{isAr ? 'إيصال العميل' : 'Customer Receipt'}</h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Select
                      label={isAr ? 'عرض ورق الإيصال' : 'Receipt Paper Width'}
                      disabled={branchForm.customer_receipt_layout === 'a4_invoice'}
                      value={branchForm.customer_receipt_width_mm ?? ''}
                      onChange={(e) => setBranchForm((previous) => ({ ...previous, customer_receipt_width_mm: e.target.value === '58' ? 58 : e.target.value === '80' ? 80 : null }))}
                    >
                      <option value="">{isAr ? 'إعداد النظام' : 'System default'}</option>
                      <option value="58">58 mm</option><option value="80">80 mm</option>
                    </Select>
                    <Select
                      label={isAr ? 'المستند للعميل' : 'Customer document'}
                      value={branchForm.customer_receipt_layout ?? 'standard'}
                      onChange={(e) => setBranchForm((previous) => ({ ...previous, customer_receipt_layout: e.target.value === 'a4_invoice' ? 'a4_invoice' : e.target.value === 'compact' ? 'compact' : null }))}
                    >
                      <option value="standard">{isAr ? 'قياسي' : 'Standard'}</option>
                      <option value="a4_invoice">{isAr ? 'فاتورة بيع A4 باسم العميل' : 'A4 sales invoice'}</option>
                      <option value="compact">{isAr ? 'مختصر المسافات' : 'Compact spacing'}</option>
                    </Select>
                  </div>
                  {branchForm.customer_receipt_layout === 'a4_invoice' && <p className="text-xs text-ui-subtle">{isAr ? 'تُحفظ الفاتورة باسم العميل، وتفتح طباعة A4 فقط عند اختيار الطباعة. لا تُرسل إلى طابعة الإيصالات الحرارية.' : 'Save the invoice with the customer name. A4 printing opens only on explicit print; it is not sent to the thermal receipt printer.'}</p>}
                <div className="space-y-2">
                  <Input
                    key={targetBranchId}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    label={isAr ? 'رفع صورة شعار الإيصال' : 'Upload receipt logo'}
                    disabled={saving || convertingLogo}
                    onChange={(e) => {
                      const file = e.currentTarget.files?.[0];
                      e.currentTarget.value = '';
                      void selectReceiptLogo(file);
                    }}
                  />
                  {!safeThermalLogoSrc(branchForm.logo_url) && (
                    <Input
                      label={isAr ? 'رابط شعار الفرع (إعداد سابق)' : 'Branch logo URL (legacy setting)'}
                      value={branchForm.logo_url || ''}
                      onChange={(e) => setBranchForm((previous) => ({ ...previous, logo_url: e.target.value }))}
                      placeholder="https://..."
                    />
                  )}
                  <p className="text-xs text-ui-subtle">{isAr ? 'ارفع صورة لاستخدامها على الإيصال الحراري لهذا الفرع. من غير صورة مرفوعة، يظهر اسم الفرع.' : 'Upload an image for this branch’s thermal receipts. Without an uploaded image, the receipt shows the branch name.'}</p>
                  {safeThermalLogoSrc(branchForm.logo_url) && (
                    <img className="h-16 max-w-full rounded bg-white object-contain p-1"
                      src={safeThermalLogoSrc(branchForm.logo_url)} alt={isAr ? 'معاينة شعار الإيصال' : 'Receipt logo preview'} />
                  )}
                  {branchForm.logo_url && (
                    <Button type="button" variant="ghost" disabled={saving || convertingLogo}
                      onClick={() => setBranchForm((previous) => ({ ...previous, logo_url: '' }))}>
                      {isAr ? 'إزالة الشعار' : 'Remove logo'}
                    </Button>
                  )}
                </div>
                <div className="sm:col-span-2">
                  <Textarea
                    label={isAr ? 'ترويسة إيصال الفرع (Header)' : 'Branch Receipt Header'}
                    rows={2}
                    value={branchForm.receipt_header || ''}
                    onChange={(e) => setBranchForm({ ...branchForm, receipt_header: e.target.value })}
                  />
                </div>
                <div className="sm:col-span-2">
                  <Textarea
                    label={isAr ? 'تذييل إيصال الفرع (Footer)' : 'Branch Receipt Footer'}
                    rows={2}
                    value={branchForm.receipt_footer || ''}
                    onChange={(e) => setBranchForm({ ...branchForm, receipt_footer: e.target.value })}
                  />
                </div>
                  <Button type="button" variant="ghost" disabled={saving || convertingLogo} onClick={() => setBranchForm((previous) => ({
                    ...previous, customer_receipt_width_mm: null, customer_receipt_layout: null,
                    receipt_header: '', receipt_footer: '', logo_url: '',
                  }))}>{isAr ? 'استعادة تصميم الإيصال الافتراضي' : 'Reset customer receipt design'}</Button>
                  {settings && targetBranchId && branchForm.branch_id === targetBranchId && <ThermalPrintDesignPreview
                    kind="customer" settings={settings} branchForm={branchForm}
                    branchName={branches.find((branch) => branch.id === targetBranchId)?.name || ''}
                  />}
                </section>
                <section className="space-y-4 rounded-xl border border-ui-border p-3">
                  <h3 className="font-bold text-ui-text">{isAr ? 'تذكرة المطبخ' : 'Kitchen Ticket'}</h3>
                  <label className="flex items-center gap-3 rounded-xl border border-ui-border p-3">
                    <input type="checkbox" role="switch" checked={branchForm.kitchen_receipt_print_enabled !== false}
                      disabled={saving || !can('settings.manage')} onChange={(e) => setBranchForm(previous => ({...previous,kitchen_receipt_print_enabled:e.target.checked}))} />
                    <span className="font-semibold">{isAr ? 'طباعة إيصال المطبخ تلقائيًا' : 'Automatically print kitchen tickets'}</span>
                  </label>
                  <p className="text-xs text-ui-subtle">{isAr
                    ? 'عند الإيقاف تستمر شاشة المطبخ والمخزون بدون طباعة تذاكر جديدة. لا يغير إعداد الطابعات أو التذاكر السابقة.'
                    : 'When off, kitchen display and stock recording continue without creating new print tickets. Saved printer routes and prior jobs are unchanged.'}</p>
                  {branchForm.kitchen_receipt_print_enabled !== false && <p className="text-xs text-ui-subtle">{branchSettingsMap[targetBranchId]?.remote_kitchen_print_enabled
                    ? (isAr ? 'طباعة أجهزة الفرع مفعّلة. تأكد من اتصال برنامج ويندوز والطابعة المحددة.' : 'Branch device printing is enabled. Check the Windows app and mapped printer.')
                    : (isAr ? 'طباعة الهاتف والتابلت غير مفعّلة بعد: احفظ الطابعة لكل محطة من برنامج Premier Print على ويندوز أولًا.' : 'Phone and tablet printing is not yet enabled: save each station printer in Premier Print on Windows first.')}</p>}
                  <Select
                    label={isAr ? 'عرض ورق المطبخ' : 'Kitchen Paper Width'}
                    value={branchForm.kitchen_receipt_width_mm ?? ''}
                    onChange={(e) => setBranchForm((previous) => ({ ...previous, kitchen_receipt_width_mm: e.target.value === '58' ? 58 : e.target.value === '80' ? 80 : null }))}
                  >
                    <option value="">{isAr ? 'إعداد النظام' : 'System default'}</option>
                    <option value="58">58 mm</option><option value="80">80 mm</option>
                  </Select>
                  <Input
                    label={isAr ? 'عنوان تذكرة المطبخ' : 'Kitchen Ticket Heading'}
                    value={branchForm.kitchen_receipt_heading ?? ''} maxLength={80}
                    placeholder={isAr ? 'تذكرة المطبخ' : 'KITCHEN TICKET'}
                    onChange={(e) => setBranchForm((previous) => ({ ...previous, kitchen_receipt_heading: e.target.value }))}
                  />
                  <p className="text-xs text-ui-subtle">{isAr ? 'رقم الطلب والمحطة والكميات والإضافات والملاحظات تظهر دائمًا، بدون أسعار.' : 'Order, station, quantities, modifiers and notes stay visible, without prices.'}</p>
                  <Button type="button" variant="ghost" disabled={saving} onClick={() => setBranchForm((previous) => ({
                    ...previous, kitchen_receipt_width_mm: null, kitchen_receipt_heading: null,
                  }))}>{isAr ? 'استعادة تصميم المطبخ الافتراضي' : 'Reset kitchen ticket design'}</Button>
                  {settings && targetBranchId && branchForm.branch_id === targetBranchId && <ThermalPrintDesignPreview
                    kind="kitchen" settings={settings} branchForm={branchForm}
                    branchName={branches.find((branch) => branch.id === targetBranchId)?.name || ''}
                  />}
                </section>
              </div>

              <div className="pt-4 border-t border-ui-border flex justify-end">
                <Button onClick={saveBranchSpecific} disabled={saving || convertingLogo || !targetBranchId || branchForm.branch_id !== targetBranchId}>
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{isAr ? 'حفظ إعدادات الفرع' : 'Save Branch Profile'}</span>
                </Button>
              </div>
            </Card>
          )}

          {section === 'tax' && (
            <Card className="space-y-6 p-4 sm:p-6">
              <div>
                <h2 className="text-lg font-bold text-ui-text">{isAr ? 'إعدادات ضريبة الفرع' : 'Branch Tax Settings'}</h2>
                <p className="text-xs text-ui-subtle">
                  {isAr
                    ? 'حدد بوضوح هل الفرع يرث إعداد المنشأة أم يملك حالة ونسبة ضريبة مستقلة.'
                    : 'Choose whether this branch inherits the enterprise tax defaults or uses its own tax status and rate.'}
                </p>
              </div>

              <div className="rounded-xl border border-ui-border bg-ui-page-alt p-3 text-xs text-ui-muted">
                {isAr ? 'الإعداد الافتراضي للمنشأة: ' : 'Enterprise default: '}
                <span className="font-black text-ui-text">
                  {settings?.tax_enabled ? (isAr ? 'مفعلة' : 'Enabled') : (isAr ? 'معطلة' : 'Disabled')}
                  {' · '}
                  {Number(settings?.tax_rate || 0)}%
                </span>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <Select
                  label={isAr ? 'حالة ضريبة الفرع' : 'Branch Tax Status'}
                  value={branchForm.tax_enabled == null ? 'inherit' : branchForm.tax_enabled ? 'enabled' : 'disabled'}
                  onChange={(e) => setBranchForm({
                    ...branchForm,
                    tax_enabled: e.target.value === 'inherit' ? null : e.target.value === 'enabled',
                  })}
                >
                  <option value="inherit">{isAr ? 'استخدام الإعداد الافتراضي للمنشأة' : 'Inherit enterprise default'}</option>
                  <option value="enabled">{isAr ? 'مفعلة لهذا الفرع' : 'Enabled for this branch'}</option>
                  <option value="disabled">{isAr ? 'معطلة لهذا الفرع' : 'Disabled for this branch'}</option>
                </Select>
                <Input
                  label={isAr ? 'نسبة ضريبة الفرع (%)' : 'Branch Tax Rate (%)'}
                  type="number"
                  min="0"
                  step="0.1"
                  value={branchForm.tax_rate ?? ''}
                  onChange={(e) => setBranchForm({
                    ...branchForm,
                    tax_rate: e.target.value === '' ? null : Number(e.target.value),
                  })}
                  placeholder={isAr ? 'فارغ = استخدام النسبة الافتراضية' : 'Blank = inherit default rate'}
                />
              </div>

              <p className="text-xs font-semibold text-ui-subtle">
                {isAr
                  ? 'عند اختيار «استخدام الإعداد الافتراضي» للحالة وترك النسبة فارغة، يتبع الفرع إعداد المنشأة بالكامل.'
                  : 'To fully inherit enterprise tax behavior, select “Inherit enterprise default” and leave the branch tax rate blank.'}
              </p>

              <div className="pt-4 border-t border-ui-border flex justify-end">
                <Button onClick={saveBranchSpecific} disabled={saving}>
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{isAr ? 'حفظ إعدادات الضريبة' : 'Save Tax Settings'}</span>
                </Button>
              </div>
            </Card>
          )}

          {section === 'business_day' && (
            <Card className="space-y-6 p-4 sm:p-6">
              <div>
                <h2 className="text-lg font-bold text-ui-text">{isAr ? 'تعريف بداية ونهاية اليوم المالي' : 'Business Day Boundaries'}</h2>
                <p className="text-xs text-ui-subtle">
                  {isAr
                    ? 'اختر هل اليومية تعتمد على أوقات ثابتة، أم تبدأ من أول شفت بعد وقت بداية محدد وتنتهي عند إغلاق آخر شفت لذلك اليوم.'
                    : 'Choose fixed business hours, or span the day from the first opened shift through the last closed shift.'}
                </p>
              </div>

              <div className="space-y-4">
                <Select
                  label={isAr ? 'طريقة تحديد اليوم المالي' : 'Business Day Mode'}
                  value={branchForm.business_day_mode || 'fixed_time'}
                  onChange={(e) => setBranchForm({
                    ...branchForm,
                    business_day_mode: e.target.value as BranchSettings['business_day_mode'],
                  })}
                >
                  <option value="fixed_time">{isAr ? 'وقت بداية ونهاية ثابت' : 'Fixed start / end time'}</option>
                  <option value="shift_span">{isAr ? 'من أول شفت بعد وقت البداية إلى آخر شفت مغلق' : 'First shift after cutoff → last closed shift'}</option>
                </Select>

                {(branchForm.business_day_mode || 'fixed_time') === 'fixed_time' ? (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Input
                      type="time"
                      label={isAr ? 'وقت بداية اليوم' : 'Day Start Time'}
                      value={branchForm.business_day_start || '00:00'}
                      onChange={(e) => setBranchForm({ ...branchForm, business_day_start: e.target.value })}
                    />
                    <Input
                      type="time"
                      label={isAr ? 'وقت نهاية اليوم' : 'Day End Time'}
                      value={branchForm.business_day_end || '00:00'}
                      onChange={(e) => setBranchForm({ ...branchForm, business_day_end: e.target.value })}
                    />
                  </div>
                ) : (
                  <div className="space-y-3">
                    <Input
                      type="time"
                      label={isAr ? 'وقت بداية احتساب اليوم' : 'Business Day Cutoff'}
                      value={branchForm.business_day_start || '09:00'}
                      onChange={(e) => setBranchForm({ ...branchForm, business_day_start: e.target.value })}
                    />
                    <div className="rounded-xl border border-ui-border bg-ui-page-alt p-4 text-sm text-ui-muted">
                      {isAr
                        ? 'مثال: إذا كان وقت البداية 09:00، يبدأ اليوم من أول شفت يُفتح بعد 09:00، وينتهي عند إغلاق آخر شفت بدأ قبل 09:00 من اليوم التالي—even لو أغلق 04:00 فجرًا. أي مشتريات أو مصروفات قبل أول شفت لا تدخل في اليومية.'
                        : 'Example: with a 09:00 cutoff, the business day starts at the first shift opened after 09:00 and ends when the last shift that started before the next 09:00 closes, even at 04:00. Purchases and expenses before the first shift are excluded.'}
                    </div>
                  </div>
                )}

                <label className="flex items-start gap-3 rounded-xl border border-ui-border p-4">
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4"
                    checked={Boolean(branchForm.auto_close_shift_at_day_end)}
                    onChange={(e) => setBranchForm({ ...branchForm, auto_close_shift_at_day_end: e.target.checked })}
                  />
                  <span>
                    <span className="block font-semibold text-ui-text">
                      {isAr ? 'إغلاق الشفت تلقائيًا عند نهاية اليوم المالي' : 'Auto-close shift at business-day end'}
                    </span>
                    <span className="mt-1 block text-sm text-ui-muted">
                      {isAr
                        ? 'عند نهاية اليوم حسب توقيت الفرع تُغلق الوردية مع بقاء الطلبات المفتوحة والمعلقة كما هي. عند تحصيلها لاحقًا يجب فتح وردية جديدة؛ لا يتم تسجيل إيراد تلقائي.'
                        : 'At the configured branch cutoff, the shift closes while open/held orders remain unchanged. A new shift must be opened before later payment; no sale is posted automatically.'}
                    </span>
                  </span>
                </label>

                <div className="rounded-xl border border-ui-border p-4 text-sm">
                  <p className="font-semibold text-ui-text">
                    {isAr ? 'قاعدة الشفت المفتوح' : 'Open Shift Rule'}
                  </p>
                  <p className="mt-1 text-ui-muted">
                    {isAr
                      ? 'مسموح بشفت واحد مفتوح فقط لكل فرع. جميع مستخدمي نقطة البيع يعملون داخل نفس شفت الفرع، ويظهر كل مستخدم بتفاصيل عملياته في تقرير الإغلاق.'
                      : 'Only one open shift is allowed per branch. POS users share that branch shift, while closing reports keep per-user activity details.'}
                  </p>
                </div>
              </div>

              <div className="pt-4 border-t border-ui-border flex justify-end">
                <Button onClick={saveBranchSpecific} disabled={saving}>
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{isAr ? 'حفظ إعدادات اليوم المالي' : 'Save Business Day Settings'}</span>
                </Button>
              </div>
            </Card>
          )}

          {section === 'inventory' && (
            <Card className="space-y-6 p-4 sm:p-6">
              <div>
                <h2 className="text-lg font-bold text-ui-text">
                  {isAr ? 'إعدادات المخزون وسياسة البيع بالسالب' : 'Inventory & Negative Stock Policy'}
                </h2>
                <p className="text-xs text-ui-subtle">
                  {isAr
                    ? 'التحكم في السماح أو منع بيع المنتجات عند وصول الرصيد المتاح إلى الصفر أو أقل'
                    : 'Control whether products can be sold when available stock reaches zero or less'}
                </p>
              </div>

              {/* Effective Status Badge */}
              {(() => {
                const globalSetting = settings?.allow_negative_stock ?? false;
                const branchOverride = branchForm.allow_negative_stock;
                const isEffectiveAllowed = branchOverride !== undefined ? branchOverride : globalSetting;
                const isInherited = branchOverride === undefined;

                return (
                  <div
                    className={`p-4 rounded-xl border flex items-start gap-3 ${
                      isEffectiveAllowed
                        ? 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-400'
                        : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {isEffectiveAllowed ? (
                      <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                    ) : (
                      <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
                    )}
                    <div className="text-xs leading-relaxed">
                      <p className="font-bold text-sm mb-1">
                        {isAr
                          ? isEffectiveAllowed
                            ? 'البيع بالسالب: مسموح حالياً لهذا الفرع'
                            : 'البيع بالسالب: غير مسموح (محظور) لهذا الفرع'
                          : isEffectiveAllowed
                            ? 'Negative Stock: Currently ALLOWED for this branch'
                            : 'Negative Stock: Currently DISALLOWED (Strictly Blocked)'}
                      </p>
                      <p className="opacity-90">
                        {isAr
                          ? isInherited
                            ? `(موروث من سياسة المنشأة المركزية: ${globalSetting ? 'مسموح' : 'غير مسموح'})`
                            : '(مخصص بشكل صريح لهذا الفرع)'
                          : isInherited
                            ? `(Inherited from company default policy: ${globalSetting ? 'Allowed' : 'Disallowed'})`
                            : '(Explicitly overridden for this branch)'}
                      </p>
                    </div>
                  </div>
                );
              })()}

              <div className="space-y-4">
                <label className="text-sm font-bold text-ui-text block">
                  {isAr ? 'سياسة البيع بالسالب لهذا الفرع:' : 'Negative Stock Policy for this Branch:'}
                </label>

                <div className="grid gap-3 sm:grid-cols-3">
                  <button
                    type="button"
                    onClick={() => setBranchForm({ ...branchForm, allow_negative_stock: undefined })}
                    className={`p-4 rounded-xl border text-start transition flex flex-col justify-between gap-2 ${
                      branchForm.allow_negative_stock === undefined
                        ? 'border-brand-500 bg-brand-500/10 text-ui-text'
                        : 'border-ui-border bg-ui-page hover:bg-ui-page-alt text-ui-muted'
                    }`}
                  >
                    <div>
                      <p className="text-xs font-bold text-ui-text">
                        {isAr ? 'وراثة إعداد المنشأة' : 'Inherit Company Default'}
                      </p>
                      <p className="text-[11px] text-ui-subtle mt-1">
                        {isAr
                          ? `استخدام سياسة المنشأة المركزية (${settings?.allow_negative_stock ? 'مسموح' : 'غير مسموح'})`
                          : `Follow enterprise master setting (${settings?.allow_negative_stock ? 'Allowed' : 'Disallowed'})`}
                      </p>
                    </div>
                    <span className="text-[10px] font-semibold text-brand-600">
                      {branchForm.allow_negative_stock === undefined ? (isAr ? '✓ الإعداد الحالي' : '✓ Selected') : ''}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setBranchForm({ ...branchForm, allow_negative_stock: false })}
                    className={`p-4 rounded-xl border text-start transition flex flex-col justify-between gap-2 ${
                      branchForm.allow_negative_stock === false
                        ? 'border-emerald-500 bg-emerald-500/10 text-ui-text'
                        : 'border-ui-border bg-ui-page hover:bg-ui-page-alt text-ui-muted'
                    }`}
                  >
                    <div>
                      <p className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                        {isAr ? 'منع البيع بالسالب (موصى به)' : 'Disallow Negative Stock'}
                      </p>
                      <p className="text-[11px] text-ui-subtle mt-1">
                        {isAr
                          ? 'يمنع إتمام البيع نهائياً إذا كانت الكمية المتاحة محلياً ستصبح أقل من صفر'
                          : 'Block sales if available stock will drop below zero'}
                      </p>
                    </div>
                    <span className="text-[10px] font-semibold text-emerald-600">
                      {branchForm.allow_negative_stock === false ? (isAr ? '✓ الإعداد الحالي' : '✓ Selected') : ''}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setBranchForm({ ...branchForm, allow_negative_stock: true })}
                    className={`p-4 rounded-xl border text-start transition flex flex-col justify-between gap-2 ${
                      branchForm.allow_negative_stock === true
                        ? 'border-amber-500 bg-amber-500/10 text-ui-text'
                        : 'border-ui-border bg-ui-page hover:bg-ui-page-alt text-ui-muted'
                    }`}
                  >
                    <div>
                      <p className="text-xs font-bold text-amber-600 dark:text-amber-400">
                        {isAr ? 'السماح بالبيع بالسالب' : 'Allow Negative Stock'}
                      </p>
                      <p className="text-[11px] text-ui-subtle mt-1">
                        {isAr
                          ? 'يسمح بالبيع وتسجيل الرصيد السالب وحركة المخزون بدقة أونلاين وأوفلاين'
                          : 'Permit selling with negative balance and audit movement'}
                      </p>
                    </div>
                    <span className="text-[10px] font-semibold text-amber-600">
                      {branchForm.allow_negative_stock === true ? (isAr ? '✓ الإعداد الحالي' : '✓ Selected') : ''}
                    </span>
                  </button>
                </div>
              </div>

              {(branchForm.allow_negative_stock ?? undefined) !== (branchSettingsMap[targetBranchId]?.allow_negative_stock ?? undefined) && (
                <p role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm font-semibold text-ui-text">
                  {isAr
                    ? '⚠️ تغيير سياسة البيع بالسالب لم يُحفظ بعد. اضغط «حفظ إعدادات المخزون» بالأسفل ليطبّق على الفرع.'
                    : '⚠️ The stock policy change is not saved yet. Press “Save Inventory Settings” below to apply it to this branch.'}
                </p>
              )}

              <div className="pt-4 border-t border-ui-border grid gap-4 sm:grid-cols-2">
                <Input
                  label={isAr ? 'حد تنبيه انخفاض المخزون للفرع' : 'Branch Low Stock Alert Threshold'}
                  type="number"
                  value={branchForm.low_stock_threshold ?? ''}
                  onChange={(e) =>
                    setBranchForm({
                      ...branchForm,
                      low_stock_threshold: e.target.value === '' ? null : Number(e.target.value),
                    })
                  }
                  placeholder={String(settings?.low_stock_threshold ?? 5)}
                />
              </div>

              <div className="rounded-xl border border-ui-border bg-ui-page-alt p-4 space-y-2">
                <p className="text-xs font-bold text-ui-text">
                  {isAr ? 'كيف يتم التحقق واحتساب المخزون المتاح؟' : 'How available stock is validated:'}
                </p>
                <ul className="text-[11px] text-ui-subtle list-disc list-inside space-y-1">
                  <li>
                    {isAr
                      ? 'الرصيد المتاح = آخر رصيد معروف للمخزون − الحركات المحلية غير المتزامنة − المبيعات المحلية غير المتزامنة في صندوق الانتظار (Sales Outbox).'
                      : 'Available Stock = Last known snapshot − Unsynced local movements − Pending outbox sales in queue.'}
                  </li>
                  <li>
                    {isAr
                      ? 'يعمل الفحص على مستوى الواجهة (UI) وعلى مستوى منطق الأعمال (Business Logic) في نفس الوقت.'
                      : 'Enforcement runs in both the user interface and business logic simultaneously.'}
                  </li>
                  <li>
                    {isAr
                      ? 'يعمل بكامل الكفاءة سواء كانت نقطة البيع متصلة بالإنترنت (Online) أو غير متصلة (Offline).'
                      : 'Works identically in both Online and Offline cashier modes.'}
                  </li>
                </ul>
              </div>

              <div className="pt-4 border-t border-ui-border flex justify-end">
                <Button onClick={saveBranchSpecific} disabled={saving}>
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{isAr ? 'حفظ إعدادات المخزون' : 'Save Inventory Settings'}</span>
                </Button>
              </div>
            </Card>
          )}

          {section === 'payments' && (
            <Card className="space-y-6 p-4 sm:p-6">
              <div>
                <h2 className="text-lg font-bold text-ui-text">
                  {isAr ? 'التحويلات اليدوية وInstaPay' : 'Manual Transfers & InstaPay'}
                </h2>
                <p className="text-xs text-ui-subtle">
                  {isAr
                    ? 'اعرض بيانات التحويل للكاشير، ولا يُعتمد الدفع إلا بعد موافقة مدير من مركز الموافقات.'
                    : 'Show transfer details to the cashier and require manager approval before the sale is treated as paid.'}
                </p>
              </div>

              <label className="flex items-start gap-3 rounded-2xl border border-ui-border bg-ui-page-alt p-4">
                <input
                  type="checkbox"
                  checked={Boolean(branchForm.manual_transfer_enabled)}
                  onChange={(e) => setBranchForm({ ...branchForm, manual_transfer_enabled: e.target.checked })}
                  className="mt-1 h-4 w-4"
                />
                <div>
                  <p className="text-sm font-black text-ui-text">
                    {isAr ? 'تفعيل InstaPay والتحويل البنكي في نقطة البيع' : 'Enable InstaPay and bank transfer in POS'}
                  </p>
                  <p className="mt-1 text-xs font-medium text-ui-muted">
                    {isAr
                      ? 'كل عملية تتطلب مرجع تحويل وموافقة مدير قبل إتمام البيع.'
                      : 'Every transaction requires a transfer reference and manager approval before checkout.'}
                  </p>
                </div>
              </label>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="space-y-2 rounded-2xl border border-ui-border bg-ui-surface-raised p-4">
                  <div className="flex items-center gap-2">
                    <Smartphone className="h-5 w-5 text-ui-accent" />
                    <p className="text-sm font-black text-ui-text">InstaPay</p>
                  </div>
                  <Input
                    label={isAr ? 'عنوان InstaPay / رقم التحويل' : 'InstaPay address / transfer number'}
                    value={branchForm.instapay_handle || ''}
                    onChange={(e) => setBranchForm({ ...branchForm, instapay_handle: e.target.value })}
                    placeholder="name@instapay"
                  />
                  <p className="text-[11px] font-medium text-ui-subtle">
                    {isAr ? 'سيظهر هذا النص للكاشير والعميل عند اختيار InstaPay.' : 'Shown to the cashier/customer when InstaPay is selected.'}
                  </p>
                </div>

                <div className="space-y-2 rounded-2xl border border-ui-border bg-ui-surface-raised p-4">
                  <div className="flex items-center gap-2">
                    <Landmark className="h-5 w-5 text-ui-accent" />
                    <p className="text-sm font-black text-ui-text">
                      {isAr ? 'التحويل البنكي' : 'Bank transfer'}
                    </p>
                  </div>
                  <Textarea
                    label={isAr ? 'بيانات الحساب البنكي' : 'Bank account details'}
                    value={branchForm.bank_transfer_details || ''}
                    onChange={(e) => setBranchForm({ ...branchForm, bank_transfer_details: e.target.value })}
                    placeholder={isAr ? 'اسم البنك، اسم المستفيد، رقم الحساب أو IBAN' : 'Bank, beneficiary, account number or IBAN'}
                    rows={4}
                  />
                </div>
              </div>

              <div className="rounded-2xl border border-ui-warning/30 bg-ui-warning/10 p-4 text-xs font-bold text-ui-warning">
                {isAr
                  ? 'لا يسجل النظام التحويل كدفعة مؤكدة بمجرد إدخال الرقم المرجعي. يجب أن يوافق مدير مخول من مركز الموافقات، وبعدها فقط يتم ترحيل المبلغ إلى حساب البنك محاسبيًا.'
                  : 'Entering a reference never marks the payment as confirmed. An authorized manager must approve it first; only then is the bank collection posted.'}
              </div>

              <div className="flex justify-end border-t border-ui-border pt-4">
                <Button onClick={saveBranchSpecific} disabled={saving}>
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{isAr ? 'حفظ إعدادات الدفع' : 'Save Payment Settings'}</span>
                </Button>
              </div>
            </Card>
          )}

          {section === 'branch_staff' && staffScope && (
            <Card className="space-y-4 p-4 sm:p-6">
              <div>
                <h2 className="text-lg font-bold text-ui-text">{isAr ? 'طاقم عمل الفرع' : 'Branch Staff'}</h2>
                <p className="text-xs text-ui-subtle">{isAr ? 'الموظفون المعينون للعمل في هذا الفرع' : 'Team members assigned to this branch location'}</p>
              </div>

              {loadingStaff ? (
                <div className="flex justify-center p-8">
                  <Loader2 className="w-6 h-6 animate-spin text-brand-500" />
                </div>
              ) : currentStaff?.status === 'error' ? (
                <div role="alert" className="space-y-2 p-4 text-sm text-ui-danger">
                  <p>{isAr ? 'تعذر تحميل طاقم الفرع. راجع صلاحياتك أو الاتصال ثم حاول مرة أخرى.' : 'Could not load branch staff. Check access or connection and retry.'}</p>
                  <Button size="sm" variant="secondary" onClick={() => setStaffReload(value => value + 1)}>{isAr ? 'إعادة المحاولة' : 'Retry'}</Button>
                </div>
              ) : branchStaff.length === 0 ? (
                <p className="text-sm text-ui-subtle italic py-4">{isAr ? 'لا يوجد موظفون مسجلون على هذا الفرع حالياً' : 'No staff assigned'}</p>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-ui-border">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-ui-border bg-ui-page-alt text-start">
                        <th className="p-3 font-semibold text-ui-subtle">{isAr ? 'الاسم' : 'Name'}</th>
                        <th className="p-3 font-semibold text-ui-subtle">{isAr ? 'البريد الإلكتروني' : 'Email'}</th>
                        <th className="p-3 font-semibold text-ui-subtle">{isAr ? 'الدور الوظيفي' : 'Role'}</th>
                        <th className="p-3 font-semibold text-ui-subtle">{isAr ? 'الحالة' : 'Status'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {branchStaff.map((s) => (
                        <tr key={s.id} className="border-b border-ui-border/50 hover:bg-ui-page-alt/50">
                          <td className="p-3 font-bold text-ui-text">{s.full_name || '-'}</td>
                          <td className="p-3 text-xs text-ui-subtle font-mono">{s.email}</td>
                          <td className="p-3">
                            <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-brand-500/10 text-brand-600">
                              {s.role}
                            </span>
                          </td>
                          <td className="p-3">
                            <span
                              className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                                s.is_active ? 'bg-ui-success-soft text-ui-success' : 'bg-ui-danger-soft text-ui-danger'
                              }`}
                            >
                              {s.is_active ? (isAr ? 'نشط' : 'Active') : (isAr ? 'معطل' : 'Disabled')}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}

          {section === 'appearance' && (
            <Card className="space-y-6 p-5 sm:p-6">
              <div>
                <h2 className="text-lg font-bold text-ui-text">{isAr ? 'المظهر وسمات الواجهة' : 'Appearance & Themes'}</h2>
                <p className="text-xs text-ui-subtle">{isAr ? 'اللون الأزرق ثابت، ويمكنك اختيار الوضع النهاري أو الليلي' : 'Premier blue is fixed; choose light or dark mode'}</p>
              </div>

              <div>
                <p className="text-xs font-bold text-ui-text mb-2">{isAr ? 'وضع الإضاءة:' : 'Theme Mode:'}</p>
                <p className="mb-3 text-xs text-ui-muted">{websiteOrigin
                  ? (isAr ? 'اختيارك يغيّر واجهة Premier على هذا الجهاز وينشر نفس الوضع لموقع الفرع.' : 'Changing mode updates Premier on this device and publishes the theme for the branch website.')
                  : (isAr ? 'اختيارك يغيّر واجهة Premier على هذا الجهاز فقط.' : 'Changing mode updates Premier on this device only.')}</p>
                <div className="grid max-w-md grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => changeThemeMode('light')}
                    className={`group rounded-[20px] border p-3 text-start transition-all ${theme === 'light' ? 'border-ui-primary ring-2 ring-ui-primary/25 bg-ui-page-alt' : 'border-ui-border bg-ui-surface hover:border-ui-border-strong'}`}
                  >
                    <div className="mb-2.5 h-16 rounded-[12px] border border-[#dfe3dd] bg-[#eef0ec] p-2">
                      <div className="mb-1.5 h-2.5 w-14 rounded-full bg-[#fcfdfc]" />
                      <div className="grid grid-cols-3 gap-1.5">
                        <div className="h-7 rounded-md bg-[#fcfdfc]" />
                        <div className="h-7 rounded-md bg-[#fcfdfc]" />
                        <div className="h-7 rounded-md bg-[#2747c4]/20" />
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-xs font-bold text-ui-text">
                      <span>{isAr ? 'الوضع النهاري (Light)' : 'Light'}</span>
                      {theme === 'light' && <span className="h-2 w-2 rounded-full bg-ui-primary" />}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => changeThemeMode('dark')}
                    className={`group rounded-[20px] border p-3 text-start transition-all ${theme === 'dark' ? 'border-ui-primary ring-2 ring-ui-primary/25 bg-ui-page-alt' : 'border-ui-border bg-ui-surface hover:border-ui-border-strong'}`}
                  >
                    <div className="mb-2.5 h-16 rounded-[12px] border border-[#28302c] bg-[#0f1412] p-2">
                      <div className="mb-1.5 h-2.5 w-14 rounded-full bg-[#171d1a]" />
                      <div className="grid grid-cols-3 gap-1.5">
                        <div className="h-7 rounded-md bg-[#171d1a]" />
                        <div className="h-7 rounded-md bg-[#171d1a]" />
                        <div className="h-7 rounded-md bg-[#9bb1ff]/30" />
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-xs font-bold text-ui-text">
                      <span>{isAr ? 'الوضع الليلي (Dark)' : 'Dark'}</span>
                      {theme === 'dark' && <span className="h-2 w-2 rounded-full bg-ui-primary" />}
                    </div>
                  </button>
                </div>
                {websiteOrigin && <><p role="status" className="mt-3 text-xs text-ui-muted">
                  {isAr ? 'مظهر عملاء الفرع المحفوظ: ' : 'Published customer theme: '}
                  <strong className="text-ui-text">{customerTheme === 'dark' ? 'Dark' : 'Light'}</strong>
                  {themeSaving ? (isAr ? ' · جارٍ النشر…' : ' · Publishing…') : ''}
                </p>
                {themeMessage && <p role="status" className="mt-2 text-xs text-ui-muted">{themeMessage}</p>}</>}
              </div>

              <div>
                <p className="text-xs font-bold text-ui-text mb-2">{isAr ? 'لون بريمير الموحد:' : 'Premier brand colour:'}</p>
                <div className="mb-5 flex flex-wrap items-center gap-3">
                  {([
                    { accent: 'cobalt', color: '#2747c4', ar: 'أزرق بريمير (ثابت)', en: 'Premier Blue (fixed)' },
                  ] as const).map((swatch) => {
                    const isActive = accent === swatch.accent;
                    return (
                      <button
                        key={swatch.accent}
                        type="button"
                        onClick={() => setAccent(swatch.accent)}
                        className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                          isActive ? 'border-ui-text bg-ui-text text-ui-surface shadow-ui-sm' : 'border-ui-border bg-ui-page-alt text-ui-text hover:border-ui-border-strong'
                        }`}
                      >
                        <span className="h-3.5 w-3.5 rounded-full border border-white/30" style={{ backgroundColor: swatch.color }} aria-hidden="true" />
                        <span>{isAr ? swatch.ar : swatch.en}</span>
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs font-bold text-ui-text mb-2">{isAr ? 'سمات الإضاءة:' : 'Theme modes:'}</p>
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {UI_THEMES.map((th) => (
                    <button
                      key={th.key}
                      type="button"
                      onClick={() => pickTheme(th.key)}
                      className={`flex items-center justify-between gap-2 rounded-[16px] border px-3.5 py-3 text-start transition hover:border-ui-primary/50 hover:bg-ui-surface ${uiTheme === th.key ? 'border-ui-primary bg-ui-surface ring-1 ring-ui-primary/30' : 'border-ui-border bg-ui-page-alt'}`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span
                          className="h-4 w-4 shrink-0 rounded-full border border-black/10"
                          style={{ backgroundColor: th.swatch || '#2747c4' }}
                          aria-hidden="true"
                        />
                        <span className="truncate text-xs font-bold text-ui-text">{isAr ? th.ar : th.en}</span>
                      </span>
                      <span className="shrink-0 rounded-full bg-ui-surface px-2 py-0.5 text-[10px] font-semibold text-ui-subtle">
                        {th.mode}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </Card>
          )}

          {section === 'language' && (
            <Card className="space-y-4 p-4 sm:p-6">
              <div>
                <h2 className="text-lg font-bold text-ui-text">{isAr ? 'لغة واجهة الاستخدام' : 'Language & Localization'}</h2>
                <p className="text-xs text-ui-subtle">{isAr ? 'اختر اللغة المفضلة للنظام' : 'Select interface language'}</p>
              </div>

              <div className="flex flex-wrap gap-3 pt-2">
                <Button
                  variant={lang === 'ar' ? 'primary' : 'outline'}
                  onClick={() => setLang('ar')}
                  className="w-32"
                >
                  العربية
                </Button>
                <Button
                  variant={lang === 'en' ? 'primary' : 'outline'}
                  onClick={() => setLang('en')}
                  className="w-32"
                >
                  English
                </Button>
              </div>

              <div data-testid="language-preference-lock" className="flex flex-col gap-3 rounded-xl border border-ui-border bg-ui-page-alt p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-black text-ui-text">
                    {languageLocked ? (isAr ? 'اللغة مثبتة على هذا الجهاز' : 'Language is locked on this device') : (isAr ? 'اللغة غير مثبتة' : 'Language is not locked')}
                  </p>
                  <p className="mt-1 text-xs font-semibold text-ui-subtle">
                    {isAr
                      ? 'عند التثبيت لن تغيّر إعدادات النظام العامة اللغة التي اخترتها على هذا الجهاز.'
                      : 'When locked, system defaults will not override the language you selected on this device.'}
                  </p>
                </div>
                <Button
                  type="button"
                  variant={languageLocked ? 'outline' : 'primary'}
                  onClick={() => {
                    if (languageLocked) {
                      unlockLanguagePreference();
                      show(isAr ? 'تم إلغاء تثبيت اللغة' : 'Language lock removed', 'success');
                    } else {
                      lockLanguagePreference();
                      show(isAr ? 'تم تثبيت اللغة الحالية' : 'Current language locked', 'success');
                    }
                  }}
                  data-testid="language-lock-button"
                  className="shrink-0"
                >
                  {languageLocked ? <Unlock className="h-4 w-4" /> : <LockKeyhole className="h-4 w-4" />}
                  {languageLocked ? (isAr ? 'إلغاء التثبيت' : 'Unlock language') : (isAr ? 'تثبيت اللغة' : 'Lock language')}
                </Button>
              </div>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
