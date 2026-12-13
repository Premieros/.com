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
  branchSettings: {} as Record<string, unknown>,
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({user:{id:'operator'}}) }));
vi.mock('@/context/SettingsContext', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/context/SettingsContext')>(),
  useSettings: () => ({ branchSettingsMap: mocks.branchSettings }),
}));
vi.mock('@/lib/permissions', () => ({ useCan: () => mocks.can }));
vi.mock('@/features/pos/services/cloudPrint', () => ({
  claimCloudPrintJobs: mocks.claim, startCloudPrintJob: mocks.start, completeCloudPrintJob: mocks.complete,
  getCloudPrintAgentBranchId: () => mocks.branch, getCloudPrintAgentId: () => 'agent',
  isCloudPrintAgentEnabled: () => true,
}));
vi.mock('@/features/pos/services/localPrintAgent', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/pos/services/localPrintAgent')>(),
  getAvailablePrinters: async () => [{name:'Station printer'}],
  getLocalPrinterRoutes: () => ({main:'printer-' + mocks.branch}),
  isSilentPrintEnabled: () => true, executeSilentPrintDetailed: mocks.spool,
}));
import { buildThermalDesignSample } from '@/features/pos/components/settings/ThermalPrintDesignPreview';
import type { BranchSettings, Settings } from '@/lib/types';
import { CloudPrintAgent } from '@/features/pos/components/settings/CloudPrintAgent';

const job = { id:'job-A', branch_id:'A', kind:'kitchen', station_code:'main', payload:{text:'Kitchen'} };
function deferred<T>() {
  let resolve!: (value:T) => void;
  const promise = new Promise<T>((finish) => { resolve=finish; });
  return {promise,resolve};
}

describe('branch station changes while jobs are in flight', () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.branch='A'; mocks.branchSettings={}; });
  afterEach(() => { cleanup(); delete window.electronAPI; });

  it('prints exact-branch configured width and title through named F2, matching the design preview', async () => {
    const A = {branch_id:'A', kitchen_receipt_width_mm:58, kitchen_receipt_heading:'A Prep'} satisfies Partial<BranchSettings>;
    mocks.branchSettings = {A, B:{branch_id:'B', kitchen_receipt_width_mm:80, kitchen_receipt_heading:'Wrong branch'}};
    const printSilent = vi.fn().mockResolvedValue({success:true});
    window.electronAPI = { isElectron:true, supportsReceiptHtml:true, printSilent } as unknown as NonNullable<Window['electronAPI']>;
    const base = buildThermalDesignSample('kitchen',{} as Settings,{},'La Grill',false);
    const preview = buildThermalDesignSample('kitchen',{} as Settings,A,'La Grill',false);
    mocks.claim.mockResolvedValueOnce([{...job, payload:{template:base,paperWidthMm:80}}]);
    mocks.start.mockResolvedValueOnce(true);
    render(<CloudPrintAgent />);
    await waitFor(() => expect(mocks.complete).toHaveBeenCalledExactlyOnceWith('job-A','agent',true,undefined));
    expect(printSilent).toHaveBeenCalledTimes(1);
    const printed = printSilent.mock.calls[0][0];
    expect(printed).toMatchObject({printerName:'printer-A', paperWidthMm:preview.paperWidthMm});
    expect(printed.html).toContain(preview.title);
    for (const field of ['POS-101','Extra cheese','No salt','Table 1']) expect(printed.html).toContain(field);
    expect(printed.html).not.toContain('Wrong branch');
    expect(mocks.spool).not.toHaveBeenCalled();
  });

  it('does not start or spool a foreign branch job returned by the claim boundary', async () => {
    mocks.claim.mockResolvedValueOnce([{ ...job, branch_id:'B' }]);
    render(<CloudPrintAgent />);
    await waitFor(() => expect(mocks.claim).toHaveBeenCalled());
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.spool).not.toHaveBeenCalled();
  });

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
