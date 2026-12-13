import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ enabled: vi.fn(), branch: vi.fn(), silent: vi.fn() }));
vi.mock('@/features/pos/services/cloudPrint', () => ({
  isCloudPrintAgentEnabled: mocks.enabled,
  getCloudPrintAgentBranchId: mocks.branch,
}));
vi.mock('@/features/pos/services/localPrintAgent', () => ({ isSilentPrintEnabled: mocks.silent }));
import { isBranchCashierReceiptQueueEnabled, isCloudPrintConfiguredForBranch } from '@/features/pos/services/printMode';

describe('optional cloud print mode', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.enabled.mockReturnValue(false);
    mocks.branch.mockReturnValue('');
    mocks.silent.mockReturnValue(true);
  });
  it('uses browser mode on a new unconfigured device', () => {
    expect(isCloudPrintConfiguredForBranch('branch-a')).toBe(false);
  });
  it('queues only when explicitly enabled for the exact branch', () => {
    mocks.enabled.mockReturnValue(true);
    mocks.branch.mockReturnValue('branch-a');
    expect(isCloudPrintConfiguredForBranch('branch-a')).toBe(true);
    expect(isCloudPrintConfiguredForBranch('branch-b')).toBe(false);
    expect(isCloudPrintConfiguredForBranch(null)).toBe(false);
    mocks.silent.mockReturnValue(false);
    expect(isCloudPrintConfiguredForBranch('branch-a')).toBe(false);
  });
  it('uses the branch receipt queue only for receipts belonging to the enabled branch', () => {
    expect(isBranchCashierReceiptQueueEnabled({}, 'branch-a')).toBe(false);
    const settings = { cashier_receipt_queue_branch_id: 'branch-a' };
    expect(isBranchCashierReceiptQueueEnabled(settings, 'branch-a')).toBe(true);
    expect(isBranchCashierReceiptQueueEnabled(settings, 'branch-b')).toBe(false);
    expect(isBranchCashierReceiptQueueEnabled(settings, null)).toBe(false);
    expect(isCloudPrintConfiguredForBranch('branch-a')).toBe(false);
  });
});
