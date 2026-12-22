import { lazy, type ComponentType } from 'react';
import type { DesktopTablePresentation } from '@/components/DataTable';

// Opt-in only: always defer the desktop library. DataTable retains its
// native loading/error/mobile presentation and every existing data operation.
const LazyPremierTable = lazy(() => import('./PremierAntTable')
  .then(({ PremierAntTable }) => ({ default: PremierAntTable })));

export function renderPremierDesktopTable<T extends { id?: string }>(presentation: DesktopTablePresentation<T>) {
  // The underlying table is generic for every row type. React.lazy erases its
  // generic signature; restore that signature at this render-only boundary.
  const Table = LazyPremierTable as unknown as ComponentType<DesktopTablePresentation<T>>;
  return <Table {...presentation} />;
}
