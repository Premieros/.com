import { getCloudPrintAgentBranchId, isCloudPrintAgentEnabled } from './cloudPrint';
import { isSilentPrintEnabled } from './localPrintAgent';

/** Cloud queue is opt-in on this device and restricted to its configured branch.
 * Unconfigured browsers must not create jobs waiting for a nonexistent agent.
 */
export function isCloudPrintConfiguredForBranch(branchId?: string | null): boolean {
  const id = String(branchId || '').trim();
  return Boolean(id && isSilentPrintEnabled() && isCloudPrintAgentEnabled() && getCloudPrintAgentBranchId() === id);
}
