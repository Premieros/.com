import { useId, type ReactNode } from 'react';

export type DesignDetailField = { key: string; label: ReactNode; value: ReactNode };

export function DesignDetailSection({
  title, description, actions, fields, children,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  fields?: readonly DesignDetailField[];
  children?: ReactNode;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="min-w-0 rounded-[22px] border border-ui-border bg-ui-surface shadow-ui-sm">
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-ui-border px-4 py-3 sm:px-5">
        <div className="min-w-0 text-start">
          <h2 id={titleId} className="break-words text-base font-bold text-ui-text">{title}</h2>
          {description != null && <p className="mt-0.5 break-words text-sm leading-5 text-ui-muted">{description}</p>}
        </div>
        {actions != null && <div className="flex min-w-0 flex-wrap gap-2">{actions}</div>}
      </header>
      {fields?.length ? (
        <dl className="grid min-w-0 gap-x-5 gap-y-3 px-4 py-3 text-start sm:grid-cols-2 sm:px-5 xl:grid-cols-3">
          {fields.map(({ key, label, value }) => (
            <div key={key} className="min-w-0 [overflow-wrap:anywhere]">
              <dt className="text-xs font-medium leading-5 text-ui-muted">{label}</dt>
              <dd className="text-sm font-semibold leading-6 text-ui-text">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {children != null && <div className="min-w-0 px-4 py-3 sm:px-5">{children}</div>}
    </section>
  );
}
