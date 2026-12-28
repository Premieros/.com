import { useContext, type ReactNode } from 'react';
import { useEmbeddedCenterPage } from '@/components/design/EmbeddedCenterPage';
import { WorkspaceControls, WorkspaceToolbarTarget } from '@/components/WorkspaceToolbar';

/** Direct procurement registers share the page tool row, while embedded and
 * standalone panels keep their existing inline control layout. */
export function ProcurementRegisterTools({ children, testId, inlineClassName, label }: { children: ReactNode; testId: string; inlineClassName: string; label?: string }) {
  const embedded = useEmbeddedCenterPage();
  const target = useContext(WorkspaceToolbarTarget);
  const inline = embedded || target === undefined;
  const controls = <div data-testid={testId} data-procurement-register-tools="" role={label ? 'group' : undefined} aria-label={label} className={inline ? inlineClassName : 'flex flex-nowrap items-center gap-2'}>{children}</div>;
  return inline ? controls : <WorkspaceControls>{controls}</WorkspaceControls>;
}
