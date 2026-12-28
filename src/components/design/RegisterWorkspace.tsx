import { useId, type ReactNode } from 'react';
import { WorkspaceScrollRow } from '@/components/WorkspaceToolbar';

/** Ledger-first layout for reviewed back-office registers. No Card wrapper,
 * duplicate filter frame or data behavior. Callers retain every permission,
 * filter, record action and loading/empty/error state. */
export function RegisterWorkspace({ title, label, toolbar, toolbarTestId, children, testId, className = '' }: {
  title?: ReactNode;
  label?: string;
  toolbar?: ReactNode;
  toolbarTestId?: string;
  children: ReactNode;
  testId: string;
  className?: string;
}) {
  const headingId = useId();
  const hasTitle = title !== undefined && title !== null;
  return (
    <section aria-labelledby={hasTitle ? headingId : undefined} aria-label={hasTitle ? undefined : label} data-testid={testId} className={`premier-register-workspace min-w-0 ${className}`}>
      {hasTitle && <h2 id={headingId} className="premier-register-heading text-base font-semibold leading-[1.4] text-ui-text">{title}</h2>}
      {toolbar !== undefined && toolbar !== null && <div data-testid={toolbarTestId} className="premier-register-tools min-w-0 border-b border-ui-border pb-2">
        <WorkspaceScrollRow className="premier-register-toolbar" activePath={testId}>{toolbar}</WorkspaceScrollRow>
      </div>}
      <div className="premier-register-content min-w-0 space-y-2">{children}</div>
    </section>
  );
}
