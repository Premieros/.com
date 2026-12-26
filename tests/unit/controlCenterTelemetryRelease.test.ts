import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

describe('control center production release gate', () => {
  it('enables only the canonical stage build and keeps the existing guarded release', () => {
    const workflow = readFileSync('.github/workflows/premier-cloudflare-pages.yml', 'utf8');
    const gate = "VITE_CONTROL_CENTER_TELEMETRY: ${{ github.event_name == 'workflow_run' && '1' || '0' }}";
    expect(workflow.split('VITE_CONTROL_CENTER_TELEMETRY:').length - 1).toBe(1);
    expect(workflow).toContain('      - name: Build Premier Pages with production-only telemetry opt-in\n        env:\n          ' + gate + '\n        run: npm run build');
    expect(workflow).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(workflow).toContain("github.event.workflow_run.event == 'push'");
    expect(workflow).toContain("github.event.workflow_run.head_branch == 'main'");
    expect(workflow).toContain('Verify strict live database parity before release');
    expect(workflow).toContain('Verify the release served at the canonical URL');
  });
  it('requires exact opt-in and is disabled in local or rehearsal builds', async () => {
    try {
      for (const [value, enabled] of [['0', false], ['true', false], ['1', true]] as const) {
        vi.stubEnv('VITE_CONTROL_CENTER_TELEMETRY', value);
        vi.resetModules();
        expect((await import('@/lib/controlCenterTelemetry')).CONTROL_CENTER_ENABLED).toBe(enabled);
      }
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
