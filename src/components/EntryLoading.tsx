export function EntryLoading() {
  const isEnglish = document.documentElement.lang === 'en';
  return (
    <div role="status" className="grid min-h-[100dvh] place-items-center bg-ui-page p-6 text-ui-text">
      <div className="flex items-center gap-3 rounded-xl border border-ui-border bg-ui-surface px-5 py-3">
        <span aria-hidden="true" className="h-4 w-4 rounded-full border-2 border-ui-border border-t-ui-primary motion-safe:animate-spin" />
        {isEnglish ? 'Loading Premier…' : 'جارٍ فتح بريمير…'}
      </div>
    </div>
  );
}
