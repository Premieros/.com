import { useCustomerSupport } from '@/context/CustomerSupportContext';
import { useParams } from 'react-router-dom';
import { WebsiteTextSettings } from '@/features/qr/WebsiteTextSettings';
import { WebsitePhotosSettings } from '@/features/qr/WebsitePhotosSettings';
import { WebsiteSocialSettings } from '@/features/qr/WebsiteSocialSettings';
import { useBranchWebsitePublication } from '@/features/qr/useBranchWebsitePublication';

export function BranchWebsiteContactEditor() {
  const customerSupport = useCustomerSupport();
  const { branchId = '' } = useParams();
  const { origin, pending } = useBranchWebsitePublication(branchId);
  return <main dir="rtl" className="mx-auto max-w-3xl space-y-4 bg-ui-page p-4 text-ui-text">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-xl font-bold">تعديل موقع الفرع</h1>
      {customerSupport.available && <button type="button" onClick={customerSupport.show} className="min-h-11 rounded-xl border border-ui-border px-3 text-sm font-semibold">خدمة العملاء</button>}
    </header>
    {pending ? <p role="status">جارٍ التحقق من صلاحية تعديل الموقع…</p> : !origin
      ? <p role="alert">لا يوجد موقع مسجّل متاح للتعديل لهذا الفرع.</p>
      : <>
        <WebsiteTextSettings key={`text-${branchId}`} branchId={branchId} />
        <WebsitePhotosSettings key={`photos-${branchId}`} branchId={branchId} />
        <WebsiteSocialSettings key={`social-${branchId}`} branchId={branchId} />
      </>}
  </main>;
}
