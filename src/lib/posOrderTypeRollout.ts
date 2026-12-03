// Staging contract only. No runtime caller, migration, or role mutation.
export const STAFF_POS_ORDER_TYPES = ['dine_in', 'takeaway', 'delivery', 'drive_thru'] as const;
export type StaffPosOrderType = (typeof STAFF_POS_ORDER_TYPES)[number];
export type StaffOrderOperation = 'create' | 'send';
type TypePermission = `pos.order.${StaffPosOrderType}`;
type StaffPolicyMode = 'legacy' | 'per_type';

export const STAFF_POS_TYPE_PERMISSIONS: Readonly<Record<StaffPosOrderType, TypePermission>> = {
  dine_in: 'pos.order.dine_in',
  takeaway: 'pos.order.takeaway',
  delivery: 'pos.order.delivery',
  drive_thru: 'pos.order.drive_thru',
};

export function canOperateStaffPosType(input: {
  mode?: StaffPolicyMode;
  operation: StaffOrderOperation;
  orderType: unknown;
  tableId: string | null;
  branchAllowed: boolean;
  can: (permission: string) => boolean;
}): boolean {
  if (!input.branchAllowed) return false;
  if (!input.mode || input.mode === 'legacy') {
    return input.can(input.operation === 'create' ? 'pos.order.create' : 'pos.send_kitchen');
  }
  if (input.mode !== 'per_type' || !isStaffPosType(input.orderType)) return false;
  if (input.tableId !== null && input.orderType !== 'dine_in') return false;
  return input.can(STAFF_POS_TYPE_PERMISSIONS[input.orderType]);
}

function isStaffPosType(value: unknown): value is StaffPosOrderType {
  return typeof value === 'string' && STAFF_POS_ORDER_TYPES.some(type => type === value);
}

type Role = { id: string; permissions: readonly string[] };
type Review = {
  roleId: string;
  // Full effective permission snapshot; UI role names or membership labels are not evidence.
  reviewedPermissions: readonly string[];
  allowedTypes: readonly string[];
};
type Snapshot = { branchId: string; complete: boolean; roles: readonly Role[] };
type Decision = 'scope_mismatch' | 'incomplete_snapshot' | 'malformed_role' | 'duplicate_role'
  | 'duplicate_review' | 'unknown_role' | 'missing_review' | 'stale_review'
  | 'asymmetric_legacy' | 'not_authorized_for_both' | 'invalid_type' | 'duplicate_type';
type Blocker = { reason: Decision; roleId?: string };
export type PosRolePreflight =
  | { status: 'blocked'; blockers: readonly Blocker[] }
  | { status: 'review_complete'; branchId: string; roles: readonly { roleId: string; permissions: readonly TypePermission[] }[] };

const validPermissionSet = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string' && item !== '');
const permissionFingerprint = (value: readonly string[]) => JSON.stringify([...new Set(value)].sort());

/** Produces a review plan only, never activation or grants. Any blocker suppresses the whole plan. */
export function preflightStaffPosRoleReview(targetBranchId: string, snapshot: Snapshot, reviews: readonly Review[]): PosRolePreflight {
  if (!targetBranchId || targetBranchId !== snapshot.branchId) return { status: 'blocked', blockers: [{ reason: 'scope_mismatch' }] };
  if (snapshot.complete !== true || !Array.isArray(snapshot.roles) || !snapshot.roles.length) return { status: 'blocked', blockers: [{ reason: 'incomplete_snapshot' }] };
  const blockers: Blocker[] = [];
  const roleById = new Map<string, Role>();
  const reviewById = new Map<string, Review>();
  const roles: { roleId: string; permissions: TypePermission[] }[] = [];
  for (const role of snapshot.roles) {
    if (!role || typeof role.id !== 'string' || !role.id.trim() || !validPermissionSet(role.permissions)) { blockers.push({ reason: 'malformed_role' }); continue; }
    if (roleById.has(role.id)) { blockers.push({ reason: 'duplicate_role', roleId: role.id }); continue; }
    roleById.set(role.id, role);
  }
  for (const review of reviews) {
    if (!roleById.has(review.roleId)) { blockers.push({ reason: 'unknown_role', roleId: review.roleId }); continue; }
    if (reviewById.has(review.roleId)) { blockers.push({ reason: 'duplicate_review', roleId: review.roleId }); continue; }
    reviewById.set(review.roleId, review);
  }
  for (const role of roleById.values()) {
    const legacyCreate = role.permissions.includes('pos.order.create');
    const legacySend = role.permissions.includes('pos.send_kitchen');
    const own = (reason: Decision) => blockers.push({ reason, roleId: role.id });
    if (legacyCreate !== legacySend) { own('asymmetric_legacy'); continue; }
    const review = reviewById.get(role.id);
    if (!review) { own('missing_review'); continue; }
    if (!validPermissionSet(review.reviewedPermissions) || permissionFingerprint(review.reviewedPermissions) !== permissionFingerprint(role.permissions)) {
      own('stale_review'); continue;
    }
    if (!Array.isArray(review.allowedTypes)) { own('invalid_type'); continue; }
    const types = [...review.allowedTypes];
    if (!types.every(isStaffPosType)) { own('invalid_type'); continue; }
    if (new Set(types).size !== types.length) { own('duplicate_type'); continue; }
    if ((!legacyCreate || !role.permissions.includes('pos.view')) && types.length) { own('not_authorized_for_both'); continue; }
    roles.push({ roleId: role.id, permissions: types.map(type => STAFF_POS_TYPE_PERMISSIONS[type]) });
  }
  return blockers.length ? { status: 'blocked', blockers } : { status: 'review_complete', branchId: targetBranchId, roles };
}
