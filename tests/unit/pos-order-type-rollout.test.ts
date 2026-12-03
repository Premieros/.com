import { describe, expect, it } from 'vitest';
import { canOperateStaffPosType, preflightStaffPosRoleReview, STAFF_POS_ORDER_TYPES, STAFF_POS_TYPE_PERMISSIONS } from '../../src/lib/posOrderTypeRollout';

const run = (mode: 'legacy' | 'per_type' | undefined, operation: 'create' | 'send', orderType: string, permissions: string[], branchAllowed = true, tableId: string | null = null) =>
  canOperateStaffPosType({ mode, operation, orderType, branchAllowed, tableId, can: permission => permissions.includes(permission) });

describe('staged staff POS order type policy', () => {
  it.each(STAFF_POS_ORDER_TYPES)('uses the same explicit key for %s create and send', type => {
    for (const operation of ['create', 'send'] as const) {
      expect(run('per_type', operation, type, [STAFF_POS_TYPE_PERMISSIONS[type]])).toBe(true);
      expect(run('per_type', operation, type, ['pos.order.create', 'pos.send_kitchen'])).toBe(false);
      expect(run('per_type', operation, type, ['pos.payment.take', 'pos.print_kitchen', 'pos.receipt.print', 'pos.reprint'])).toBe(false);
      expect(run('per_type', operation, type, [STAFF_POS_TYPE_PERMISSIONS[type]], false)).toBe(false);
      const other = STAFF_POS_ORDER_TYPES.find(value => value !== type)!;
      expect(run('per_type', operation, type, [STAFF_POS_TYPE_PERMISSIONS[other]])).toBe(false);
    }
  });
  it('leaves legacy default genuinely asymmetric, and rejects nonnative staff aliases in staged mode', () => {
    expect(run(undefined, 'create', 'takeaway', ['pos.order.create'])).toBe(true);
    expect(run(undefined, 'send', 'takeaway', ['pos.order.create'])).toBe(false);
    expect(run('legacy', 'send', 'drive_thru', ['pos.send_kitchen'])).toBe(true);
    expect(run('legacy', 'send', 'drive_thru', ['pos.send_kitchen'], false)).toBe(false);
    for (const alias of ['car', 'quick', 'pickup', 'online', '']) {
      expect(run('per_type', 'create', alias, Object.values(STAFF_POS_TYPE_PERMISSIONS))).toBe(false);
    }
    expect(run('per_type', 'send', 'dine_in', ['pos.order.dine_in'], true, 'table-a')).toBe(true);
    expect(run('per_type', 'send', 'drive_thru', ['pos.order.drive_thru'], true, 'table-a')).toBe(false);
  });
});

describe('staged branch role review', () => {
  const both = ['pos.view', 'pos.order.create', 'pos.send_kitchen', 'pos.receipt.print'];
  const roles = [{ id: 'cashier-id', permissions: both }, { id: 'finance-id', permissions: ['pos.payment.take'] }];
  const good = [{ roleId: 'cashier-id', reviewedPermissions: both, allowedTypes: ['takeaway', 'drive_thru'] }, { roleId: 'finance-id', reviewedPermissions: ['pos.payment.take'], allowedTypes: [] }];
  const inspect = (review = good) => preflightStaffPosRoleReview('branch-a', { branchId: 'branch-a', complete: true, roles }, review);
  it('proposes only explicitly reviewed types; existing independent grants are not touched or returned', () => {
    expect(inspect()).toEqual({ status: 'review_complete', branchId: 'branch-a', roles: [
      { roleId: 'cashier-id', permissions: ['pos.order.takeaway', 'pos.order.drive_thru'] },
      { roleId: 'finance-id', permissions: [] },
    ] });
  });
  it.each(['pos.order.create', 'pos.send_kitchen'])('blocks every incomplete asymmetric %s transition, with no partial plan', permission => {
    const result = preflightStaffPosRoleReview('branch-a', { branchId: 'branch-a', complete: true, roles: [...roles, { id: 'legacy-one-sided', permissions: [permission] }] }, good);
    expect(result).toEqual({ status: 'blocked', blockers: [{ reason: 'asymmetric_legacy', roleId: 'legacy-one-sided' }] });
  });
  it('blocks stale, unexpected, missing, duplicated and permission-expanding reviews', () => {
    expect(inspect(good.slice(0, 1))).toMatchObject({ status: 'blocked', blockers: [{ reason: 'missing_review' }] });
    expect(inspect([{ ...good[0], reviewedPermissions: both.slice(0, 3) }, good[1]])).toMatchObject({ status: 'blocked', blockers: [{ reason: 'stale_review' }] });
    expect(inspect([good[0], good[0], good[1]])).toMatchObject({ status: 'blocked', blockers: [{ reason: 'duplicate_review' }] });
    expect(inspect([...good, { ...good[1], roleId: 'unknown' }])).toMatchObject({ status: 'blocked', blockers: [{ reason: 'unknown_role' }] });
    expect(inspect([good[0], { ...good[1], allowedTypes: ['delivery'] }])).toMatchObject({ status: 'blocked', blockers: [{ reason: 'not_authorized_for_both' }] });
    expect(inspect([{ ...good[0], allowedTypes: ['car'] }, good[1]])).toMatchObject({ status: 'blocked', blockers: [{ reason: 'invalid_type' }] });
  });
  it('blocks an untrusted/wrong branch snapshot even if mapping is supplied', () => {
    expect(preflightStaffPosRoleReview('branch-a', { branchId: 'branch-b', complete: true, roles }, good)).toEqual({ status: 'blocked', blockers: [{ reason: 'scope_mismatch' }] });
    expect(preflightStaffPosRoleReview('branch-a', { branchId: 'branch-a', complete: false, roles }, good)).toEqual({ status: 'blocked', blockers: [{ reason: 'incomplete_snapshot' }] });
  });
});
