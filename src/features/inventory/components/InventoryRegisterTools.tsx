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

/** Direct inquiry pages may move existing controls into the workspace row.
 * Embedded or standalone pages keep their inline controls. */
export function useDirectInventoryToolbar() {
  const embedded = useEmbeddedCenterPage();
  const target = useContext(WorkspaceToolbarTarget);
  return !embedded && target !== undefined;
}

/** Expose the existing search once on the direct register toolbar; preserve
 * embedded and standalone search placement and the same advanced filters. */
export function InventoryRegisterTools({ search, children, testId, filterClassName, active, searchInitiallyInFilters = false }: InventoryRegisterToolsProps) {
  const direct = useDirectInventoryToolbar();
  const searchInFilters = !direct && searchInitiallyInFilters;
  return <>
    {!searchInFilters && <WorkspaceControls>{direct ? <div data-inventory-register-search="">{search}</div> : search}</WorkspaceControls>}
    <WorkspaceControls filters active={active}><div data-testid={testId}>
      <div className={filterClassName}>{searchInFilters && search}{children}</div>
    </div></WorkspaceControls>
  </>;
}
