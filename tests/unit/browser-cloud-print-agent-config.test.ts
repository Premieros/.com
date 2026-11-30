// @vitest-environment node
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe,expect,it} from 'vitest';

const panel=readFileSync(resolve(process.cwd(),'src/features/pos/components/settings/PrinterSettingsPanel.tsx'),'utf8');
const agent=readFileSync(resolve(process.cwd(),'src/features/pos/components/settings/CloudPrintAgent.tsx'),'utf8');

describe('browser and desktop cloud print agent configuration',()=>{
 it('preserves the explicit enable selection without requiring Electron',()=>{
  expect(panel).toContain('saveCloudPrintAgentConfig({ enabled: cloudAgentEnabled, branchId: selectedBranchId })');
  expect(panel).not.toContain('enabled: isRunningInElectron() && cloudAgentEnabled');
  expect(panel).not.toContain('{isRunningInElectron() && (');
 });
 it('validates branch and silent print configuration for either transport',()=>{
  expect(panel).toContain('if (cloudAgentEnabled) {');
  expect(panel).toContain('branch.id === selectedBranchId && branch.is_active !== false');
  expect(panel).toContain('if (!silentPrint)');
 });
 it('warns before enabling with queued tickets and does not claim jobs without available printers',()=>{
  expect(panel).toContain('Connecting the agent may submit old queued tickets');
  expect(agent).toContain('if (!(await ensurePrintTransport())) return;');
  expect(agent).toContain('if (!isSilentPrintEnabled() || !isCloudPrintAgentEnabled()) return;');
 });
});
