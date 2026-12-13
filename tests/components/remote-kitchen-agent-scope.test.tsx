// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  branch: 'A',
  can: () => true,
  claim: vi.fn(),
  start: vi.fn(),
  complete: vi.fn(),
  spool: vi.fn(),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({user:{id:'operator'}}) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => mocks.can }));
vi.mock('@/features/pos/services/cloudPrint', () => ({
  claimCloudPrintJobs: mocks.claim, startCloudPrintJob: mocks.start, completeCloudPrintJob: mocks.complete,
  getCloudPrintAgentBranchId: () => mocks.branch, getCloudPrintAgentId: () => 'agent',
  isCloudPrintAgentEnabled: () => true,
}));
vi.mock('@/features/pos/services/localPrintAgent', () => ({
  getAvailablePrinters: async () => [{name:'Station printer'}],
  getLocalPrinterRoutes: () => ({main:'printer-' + mocks.branch}),
  isSilentPrintEnabled: () => true, executeSilentPrintDetailed: mocks.spool,
}));
vi.mock('@/features/pos/services/remoteKitchenPrinter', () => ({ tryNativeKitchenPrint: vi.fn() }));
import { CloudPrintAgent } from '@/features/pos/components/settings/CloudPrintAgent';

const job = { id:'job-A', branch_id:'A', kind:'kitchen', station_code:'main', payload:{text:'Kitchen'} };
function deferred<T>() {
  let resolve!: (value:T) => void;
  const promise = new Promise<T>((finish) => { resolve=finish; });
  return {promise,resolve};
}

describe('branch station changes while jobs are in flight', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.branch='A'; });
  afterEach(cleanup);

  it('never starts a claimed A job after the device is configured for B', async () => {
    const claim = deferred<typeof job[]>();
    mocks.claim.mockReturnValueOnce(claim.promise);
    render(<CloudPrintAgent />);
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledWith('A','agent',12));
    mocks.branch='B';
    await act(async () => claim.resolve([job]));
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.spool).not.toHaveBeenCalled();
  });

  it('reports a safe pre-submission failure if the device changes branches during start', async () => {
    const start = deferred<boolean>();
    mocks.claim.mockResolvedValueOnce([job]);
    mocks.start.mockReturnValueOnce(start.promise);
    render(<CloudPrintAgent />);
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith('job-A','agent'));
    mocks.branch='B';
    await act(async () => start.resolve(true));
    expect(mocks.spool).not.toHaveBeenCalled();
    expect(mocks.complete).toHaveBeenCalledExactlyOnceWith('job-A','agent',false,'PRINT_STATION_CONFIGURATION_CHANGED');
  });
});
