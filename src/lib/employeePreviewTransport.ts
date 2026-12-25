/** Deliberately restricted to an explicitly built loopback-only lab. Never enable
 * the candidate from a hosted production site, even if a build flag is present. */
export const employeePreviewLabEnabled = import.meta.env.VITE_PREMIER_EMPLOYEE_PREVIEW_LAB === 'true'
  && typeof window !== 'undefined'
  && ['127.0.0.1','localhost','[::1]'].includes(window.location.hostname);

const storageKey = 'premier_employee_preview_lab_v1';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type EmployeePreviewRecord = {
  actorId: string;
  branchId: string;
  branchName: string;
  employeeId?: string;
  requestId?: string;
  previewId?: string;
};
function readRecord(): EmployeePreviewRecord | null {
  if (!employeePreviewLabEnabled) return null;
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const value = JSON.parse(raw) as EmployeePreviewRecord;
    if (!uuid.test(value.actorId) || !uuid.test(value.branchId) || typeof value.branchName !== 'string'
      || (value.employeeId && !uuid.test(value.employeeId))
      || (value.requestId && !uuid.test(value.requestId))
      || (value.previewId && !uuid.test(value.previewId))
      || (!!value.employeeId !== !!value.requestId) || (value.previewId && !value.employeeId)) return null;
    return value;
  } catch { return null; }
}
let active = readRecord();
export function currentEmployeePreview(): EmployeePreviewRecord | null {
  return active ? { ...active } : null;
}
export function isEmployeePreviewExclusive(): boolean { return active !== null; }
export function persistEmployeePreview(value: EmployeePreviewRecord): void {
  if (!employeePreviewLabEnabled) throw Error('EMPLOYEE_PREVIEW_LAB_DISABLED');
  // Store only opaque session metadata, never a token, profile, privileges or records.
  sessionStorage.setItem(storageKey, JSON.stringify(value));
  active = { ...value };
}
export function releaseEmployeePreview(): void {
  sessionStorage.removeItem(storageKey);
  active = null;
}

/** Block normal admin data transport while employee preview is mounted. Auth
 * refresh/sign-out and the actor's own profile verification remain permitted.
 * This guard is not the authorization boundary: the server re-checks every
 * preview action, and all ordinary admin requests are unmounted in the UI. */
export function employeePreviewAllowsRequest(input: RequestInfo | URL, init: RequestInit | undefined, configuredUrl: string): boolean {
  if (!active) return true;
  try {
    const request = input instanceof Request ? input : null;
    const url = new URL(request?.url ?? input.toString());
    if (url.origin !== new URL(configuredUrl).origin) return false;
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    if (method === 'POST' && ['/rest/v1/rpc/premier_employee_preview','/rest/v1/rpc/premier_employee_preview_adjust_image'].includes(url.pathname) && !url.search) return true;
    if (method === 'POST' && url.pathname === '/auth/v1/token'
      && url.searchParams.get('grant_type') === 'refresh_token'
      && [...url.searchParams.keys()].every(key=>key==='grant_type')) return true;
    if (method === 'POST' && url.pathname === '/auth/v1/logout') return true;
    if (method === 'GET' && url.pathname === '/auth/v1/user' && !url.search) return true;
    // AuthContext checks the real administrator's own profile after reload.
    // Never permit a user list, nested select, other filters or writes.
    if (method === 'GET' && url.pathname === '/rest/v1/users'
      && url.searchParams.get('id') === 'eq.' + active.actorId
      && ['*','id,is_active','id, is_active'].includes(url.searchParams.get('select') ?? '')
      && [...url.searchParams.keys()].every(key=>['id','select'].includes(key))
      && url.searchParams.getAll('id').length===1 && url.searchParams.getAll('select').length===1) return true;
  } catch { /* deny unknown destination or transport */ }
  return false;
}
export function employeePreviewBlockedResponse(): Response {
  return new Response(JSON.stringify({ code:'EMPLOYEE_PREVIEW_EXCLUSIVE', message:'Normal admin data is unavailable during employee preview.' }),
    { status:403, headers:{'Content-Type':'application/json','Cache-Control':'no-store'} });
}
