import { useRef, useState, type FormEvent } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { supportApi, type SupportKind, type SupportMessage } from './supportApi';
import { SupportMessages } from './SupportMessages';

const buttonClass = 'rounded-xl bg-ui-primary px-4 py-3 font-semibold text-white disabled:opacity-50';
const fieldClass = 'mt-1 w-full rounded-xl border border-ui-border bg-ui-page p-3';

export function PublicSupportPage() {
  const { branchId = '' } = useParams();
  const [search] = useSearchParams();
  return <SupportForm key={branchId + ':' + search.get('lang')} branchId={branchId} english={search.get('lang') === 'en'} />;
}

function SupportForm({ branchId, english }: { branchId: string; english: boolean }) {
  const t = (ar: string, en: string) => english ? en : ar;
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const normalizedPhone = phone.trim().replace(/[٠-٩۰-۹]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.includes(digit) ? '٠١٢٣٤٥٦٧٨٩'.indexOf(digit) : '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit))).replace(/[ ()-]/g, '');
  const validContact = name.trim().length >= 2 && name.trim().length <= 100 && /^\+?[0-9]{7,15}$/.test(normalizedPhone);
  const [mode, setMode] = useState<'new' | 'follow'>('new');
  const [kind, setKind] = useState<SupportKind>(english ? 'complaint' : 'inquiry');
  const [code, setCode] = useState('');
  const [activeCode, setActiveCode] = useState('');
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState(false);
  const submitLock = useRef(false);
  const attempt = useRef<{ key: string; code: string } | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitLock.current || busy || (mode === 'new' && !validContact)) return;
    submitLock.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (mode === 'new') {
        const key = JSON.stringify([branchId, kind, body.trim(), name.trim(), normalizedPhone]);
        if (attempt.current?.key !== key) attempt.current = { key, code: crypto.randomUUID().replace(/-/g, '') };
        const result = await supportApi.start(branchId, kind, body.trim(), attempt.current.code, name.trim(), normalizedPhone);
        if (result.error || !result.data) throw new Error();
        setActiveCode(result.data);
        setCode(result.data);
        setSent(true);
        setMode('follow');
        setMessages([{ id: result.data, body: body.trim(), from_staff: false, created_at: new Date().toISOString() }]);
        attempt.current = null;
      } else {
        const number = code.trim().toLowerCase();
        const result = await supportApi.follow(branchId, number, activeCode === number ? body.trim() || undefined : undefined);
        if (result.error || !result.data) throw new Error();
        setActiveCode(number);
        setMessages(result.data);
      }
      setBody('');
    } catch {
      setMessage(mode === 'new' ? t('تعذر إرسال الرسالة. حاول مرة أخرى بعد قليل.','Could not send your message. Please try again shortly.')
        : t('تعذر فتح المحادثة أو إرسال الرسالة. تأكد من رقم المتابعة وحاول مرة أخرى.','Could not open or send the message. Verify your tracking code and try again.'));
    } finally {
      submitLock.current = false;
      setBusy(false);
    }
  };

  const selectMode = (next: typeof mode) => {
    setMode(next); setActiveCode(''); setMessages([]); setMessage(''); setSent(false); setBody('');
  };
  const inConversation = mode === 'follow' && !!activeCode && activeCode === code.trim().toLowerCase();
  if (!/^[0-9a-f-]{36}$/i.test(branchId)) return <p role="alert">{t('افتح الشكاوى والاستفسارات من موقع الفرع.','Open Complaints from the branch website.')}</p>;

  return <main dir={english ? "ltr" : "rtl"} className="min-h-screen bg-ui-page p-4 text-ui-text sm:p-8">
    <section className="mx-auto max-w-xl space-y-4 rounded-2xl border border-ui-border bg-ui-surface p-5">
      <h1 className="text-2xl font-bold">{t('الشكاوى والاستفسارات','Complaints & inquiries')}</h1>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} aria-pressed={mode === 'new'} onClick={() => selectMode('new')} className="rounded-lg border border-ui-border px-3 py-2">{t('رسالة جديدة','New message')}</button>
        <button type="button" disabled={busy} aria-pressed={mode === 'follow'} onClick={() => selectMode('follow')} className="rounded-lg border border-ui-border px-3 py-2">{t('متابعة رسالة','Track a message')}</button>
      </div>
      {sent && <div role="status" className="space-y-1 rounded-xl bg-ui-success-soft p-3">
        <p>{t('تم الإرسال. احتفظ برقم المتابعة لقراءة الرد. الرقم يتيح الوصول للمحادثة.','Message sent. Keep your tracking code to read replies. Anyone with the code can access the conversation.')}</p>
        <input aria-label={t("رقم المتابعة الخاص بك","Your tracking code")} dir="ltr" readOnly value={activeCode} onFocus={(event) => event.target.select()} className={fieldClass} />
      </div>}
      <SupportMessages messages={messages} english={english} />
      <form className="space-y-3" onSubmit={submit}>
        {mode === 'new' ? <>
          <label className="block">{t('اسم العميل','Your name')}
            <input required autoComplete="name" maxLength={100} minLength={2} value={name} disabled={busy} onChange={event => setName(event.target.value)} className={fieldClass} />
          </label>
          <label className="block">{t('رقم الهاتف','Phone number')}
            <input required type="tel" dir="ltr" autoComplete="tel" maxLength={30} value={phone} disabled={busy} onChange={event => setPhone(event.target.value)} className={fieldClass} />
          </label>
          <p className="text-xs text-ui-muted">{t('الاسم ورقم الهاتف للتواصل بشأن طلبك، ويظهران لفريق الفرع المصرح له فقط.','Your name and phone are used to follow up on your message and shown only to authorized branch staff.')}</p>
          {phone.trim() && !/^\+?[0-9]{7,15}$/.test(normalizedPhone) && <p role="status" className="text-ui-muted">{t('أدخل رقم هاتف صحيح.','Enter a valid phone number.')}</p>}
          <label className="block">{t('نوع الرسالة','Message type')}
          <select value={kind} onChange={(event) => setKind(event.target.value as SupportKind)} className={fieldClass}>
            <option value="inquiry">{t('استفسار','Inquiry')}</option><option value="complaint">{t('شكوى','Complaint')}</option>
          </select>
        </label></> : <label className="block">{t('رقم المتابعة','Tracking code')}
          <input dir="ltr" value={code} onChange={(event) => { setCode(event.target.value); setActiveCode(''); setMessages([]); setBody(''); setSent(false); }}
            maxLength={32} autoComplete="off" required className={fieldClass} />
        </label>}
        {(mode === 'new' || inConversation) && <label className="block">{mode === 'new' ? t('رسالتك','Your message') : t('إضافة رد','Add a reply')}
          <textarea rows={3} maxLength={2000} required={mode === 'new'} value={body} onChange={(event) => setBody(event.target.value)} className={fieldClass} />
        </label>}
        {message && <p role="alert" className="text-ui-danger">{message}</p>}
        <button disabled={busy || (mode === 'new' && (!body.trim() || !validContact)) || (mode === 'follow' && !/^[0-9a-f]{32}$/i.test(code.trim()))} className={buttonClass}>
          {busy ? t('جارٍ التنفيذ…','Working…') : mode === 'new' || (inConversation && body.trim()) ? t('إرسال','Send') : t('عرض المحادثة وتحديثها','Open or refresh conversation')}
        </button>
      </form>
    </section>
  </main>;
}
