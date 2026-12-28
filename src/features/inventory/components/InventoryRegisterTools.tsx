import { useContext, type ReactNode } from 'react';
import { useEmbeddedCenterPage } from '@/components/design/EmbeddedCenterPage';
import { WorkspaceControls, WorkspaceToolbarTarget } from '@/components/WorkspaceToolbar';

type InventoryRegisterToolsProps = {
  search: ReactNode;
  children: ReactNode;
  testId: string;
  filterClassName: string;
  active?: boolean;
  searchInitiallyInFilters?: boolean;
};

/** Expose the existing search once on the direct register toolbar; preserve
 * embedded and standalone search placement and the same advanced filters. */
export function InventoryRegisterTools({ search, children, testId, filterClassName, active, searchInitiallyInFilters = false }: InventoryRegisterToolsProps) {
  const embedded = useEmbeddedCenterPage();
  const target = useContext(WorkspaceToolbarTarget);
  const direct = !embedded && target !== undefined;
  const searchInFilters = !direct && searchInitiallyInFilters;
  return <>
    {!searchInFilters && <WorkspaceControls>{direct ? <div data-inventory-register-search="">{search}</div> : search}</WorkspaceControls>}
    <WorkspaceControls filters active={active}><div data-testid={testId}>
      <div className={filterClassName}>{searchInFilters && search}{children}</div>
    </div></WorkspaceControls>
  </>;
}
