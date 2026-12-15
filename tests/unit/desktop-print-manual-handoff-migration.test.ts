import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migration = readFileSync('supabase/migrations/20261215180000_desktop_print_manual_handoff.sql', 'utf8');

describe('manual print handoff database contract', () => {
  it('serializes against F2 claims and requires an unclaimed or explicitly failed ticket', () => {
    expect(migration).toContain("pg_advisory_xact_lock(hashtextextended('native-print:'||p_branch_id::text||':'||v_device_id::text,0))");
    expect(migration).toContain("(v_ticket.outcome IS NULL AND v_ticket.claim_id IS NOT NULL)");
    expect(migration).toContain("v_ticket.outcome<>'failed'");
    expect(migration).toContain("v_job.status NOT IN ('pending','failed')");
    expect(migration).toContain('v_job.claimed_at IS NOT NULL');
    expect(migration).toContain('v_job.submitted_at IS NOT NULL OR v_job.printed_at IS NOT NULL');
  });

  it('records one branch-scoped handoff and closes the F2 ticket in the same transaction', () => {
    const markTicket = migration.indexOf("SET outcome='manual',error='MANUAL_HANDOFF'");
    const markJob = migration.indexOf("SET status='manual',last_error='MANUAL_HANDOFF'");
    const audit = migration.indexOf('INSERT INTO premier_native_print.manual_handoffs');
    const returned = migration.indexOf("'payload',v_job.payload");
    expect(markTicket).toBeGreaterThan(-1);
    expect(markJob).toBeGreaterThan(markTicket);
    expect(audit).toBeGreaterThan(markJob);
    expect(returned).toBeGreaterThan(audit);
    expect(migration).toContain('job_id uuid PRIMARY KEY REFERENCES public.cloud_print_jobs(id) ON DELETE RESTRICT');
    expect(migration).toContain("premier_native_print.station_permission(v_ticket.station)");
    expect(migration).toContain('GRANT EXECUTE ON FUNCTION public.desktop_print_handoff_manual(uuid,uuid) TO authenticated');
  });
});
