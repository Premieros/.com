import { useState } from 'react';
import { Copy, ExternalLink, Share2 } from 'lucide-react';
import { customerOrderShareLinks } from './customerOrderShareLinks';

/** Only a public order link is shared, never staff data or a session token.
 * External apps are opened only by an explicit user click. */
export function CustomerOrderShareActions({ link }: { link: string }) {
  const [feedback, setFeedback] = useState('');
  const links = customerOrderShareLinks(link);
  async function copyLink() {
    setFeedback('');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(link);
      setFeedback('تم نسخ رابط طلب العملاء.');
    } catch {
      setFeedback('تعذر النسخ تلقائيًا. حدد الرابط وانسخه يدويًا.');
    }
  }
  const action = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-ui-border px-3 py-2 text-sm font-semibold hover:bg-ui-page-alt';
  return <div className="min-w-0 space-y-2">
    <label className="block text-sm font-bold" htmlFor="customer-public-order-link">رابط طلب العملاء</label>
    <input id="customer-public-order-link" dir="ltr" value={link} readOnly onFocus={event => event.currentTarget.select()}
      className="w-full min-w-0 rounded-lg border border-ui-border bg-ui-surface px-3 py-3 text-sm text-ui-text" />
    <div className="flex flex-wrap gap-2">
      <button type="button" className={action} onClick={() => void copyLink()}><Copy size={16} aria-hidden /> نسخ الرابط</button>
      <a className={action} href={link} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} aria-hidden /> فتح المتجر</a>
      <a className={action} href={links.whatsapp} target="_blank" rel="noopener noreferrer"><Share2 size={16} aria-hidden /> مشاركة واتساب</a>
      <a className={action} href={links.facebook} target="_blank" rel="noopener noreferrer"><Share2 size={16} aria-hidden /> مشاركة فيسبوك</a>
    </div>
    {feedback && <p role="status" className="text-sm text-ui-subtle">{feedback}</p>}
  </div>;
}
