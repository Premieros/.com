import { useContext, type ReactNode } from 'react';
import { useEmbeddedCenterPage } from '@/components/design/EmbeddedCenterPage';
import { WorkspaceControls, WorkspaceToolbarTarget } from '@/components/WorkspaceToolbar';

/** Keep the same controls in embedded centers; direct registers use page tools. */
export function PartyRegisterTools({ children, testId }: { children: ReactNode; testId: string }) {
  const embedded = useEmbeddedCenterPage();
  const target = useContext(WorkspaceToolbarTarget);
  const inline = embedded || target === undefined;
  const controls = <div data-testid={testId} data-party-register-tools="" className={inline ? 'mb-4 flex flex-wrap items-center justify-between gap-3' : 'flex flex-nowrap items-center gap-2'}>{children}</div>;
  return inline ? controls : <WorkspaceControls>{controls}</WorkspaceControls>;
}
