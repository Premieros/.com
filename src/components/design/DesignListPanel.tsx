import type { ReactNode } from 'react';
import { DesignPanel } from './DesignPanel';

/** Opt-in list layout for back-office pages; does not restyle existing panels. */
export function DesignListPanel({ children, footer, busy = false, testId, className }: {
  children: ReactNode;
  footer?: ReactNode;
  busy?: boolean;
  testId: string;
  className?: string;
}) {
  return (
    <DesignPanel testId={testId} className={['premier-list-surface', className].filter(Boolean).join(' ')} bodyClassName="min-w-0 premier-list-body">
      <div aria-busy={busy} className="min-w-0 px-3 py-3 sm:px-4">
        {children}
      </div>
      {footer != null && (
        <div className="min-w-0 border-t border-ui-border bg-ui-page-alt/30 px-3 py-2 text-start sm:px-4">
          {footer}
        </div>
      )}
    </DesignPanel>
  );
}
