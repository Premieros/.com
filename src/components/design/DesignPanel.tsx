import type { ReactNode } from 'react';
import clsx from 'clsx';
import { Card } from '@/components/PageHeader';
import { RegisterWorkspace } from './RegisterWorkspace';

/**
 * Panel surface (6F): a Card with an optional consistent header row
 * (icon + title + description + actions) and a body area with stable test
 * identity. Used wherever repeated card headers used to be hand-rolled.
 */
export function DesignPanel({
  title,
  description,
  icon,
  actions,
  children,
  className,
  bodyClassName,
  testId,
  presentation = 'card',
  registerLabel,
  registerToolbar,
  registerToolbarTestId,
}: {
  title?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  testId?: string;
  presentation?: 'card' | 'register' | 'inline';
  registerLabel?: string;
  registerToolbar?: ReactNode;
  registerToolbarTestId?: string;
}) {
  const hasHeader = title !== undefined || description !== undefined || icon !== undefined || actions !== undefined;
  // Explicit reviewed surface migration. Preserve the existing test identity,
  // title and caller-owned data/actions; never silently discard a rich header.
  if (presentation === 'register' && testId && description === undefined && icon === undefined && actions === undefined && bodyClassName === undefined) {
    return <RegisterWorkspace title={title} label={registerLabel} toolbar={registerToolbar} toolbarTestId={registerToolbarTestId} testId={testId} className={className}>{children}</RegisterWorkspace>;
  }
  if (presentation === 'inline' && !hasHeader && registerToolbar === undefined && bodyClassName === undefined) {
    return <div data-testid={testId} className={clsx('min-w-0', className)}>{children}</div>;
  }
  return (
    <Card className={clsx('premier-panel-surface',className)}>
      {hasHeader ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ui-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            {icon ? <span className="shrink-0">{icon}</span> : null}
            <div className="min-w-0">
              {title ? <h2 className="text-base font-extrabold leading-6 text-ui-text">{title}</h2> : null}
              {description ? <p className="mt-1 text-xs font-medium leading-5 text-ui-muted">{description}</p> : null}
            </div>
          </div>
          {actions ? <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">{actions}</div> : null}
        </div>
      ) : null}
      <div data-testid={testId} className={clsx('premier-panel-body',bodyClassName ?? 'p-4')}>
        {children}
      </div>
    </Card>
  );
}
