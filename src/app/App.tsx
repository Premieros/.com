import { AppProviders } from './providers';
import { AppRoutes } from './routes';
import { SessionProfileGuard } from '@/core/security/SessionProfileGuard';
import { CloudPrintAgent } from '@/features/pos/components/settings/CloudPrintAgent';
import { WorkAuthorizationAppBoundary } from '@/features/admin/work-authorization/WorkAuthorizationAppBoundary';
import { PageLoadProgressProvider } from '@/components/PageProgressLoader';
import { CustomerSupportLauncher } from '@/components/CustomerSupportLauncher';

export default function App() {
  return (
    <AppProviders>
      <PageLoadProgressProvider>
      <SessionProfileGuard>
        <WorkAuthorizationAppBoundary>
          <AppRoutes />
        </WorkAuthorizationAppBoundary>
        <CloudPrintAgent />
        <CustomerSupportLauncher />
      </SessionProfileGuard>
      </PageLoadProgressProvider>
    </AppProviders>
  );
}
