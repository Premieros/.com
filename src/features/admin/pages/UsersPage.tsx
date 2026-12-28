import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { useBranchScope } from '@/lib/branchScope';
import { useMemo, useRef, useState } from 'react';
import { Edit2, Plus, Shield, Trash2 } from 'lucide-react';
import { supabase } from '@/api';
import * as api from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { DesignSurface, DesignPageHeader } from '@/components/design/DesignSurface';
import { DesignSearch } from '@/components/design/DesignSearch';
import { DesignPanel } from '@/components/design/DesignPanel';
import { DesignPagination } from '@/components/design/DesignPagination';
import { DataTable, type Column } from '@/components/DataTable';
import { Button } from '@/components/Button';
import { Input, Select } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { BranchBadge } from '@/components/BranchBadge';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { formatDate } from '@/lib/format';
import { logAudit } from '@/lib/audit';
import { useAuth } from '@/context/AuthContext';
import { useRoles } from '@/context/RolesContext';
import { useCan } from '@/lib/permissions';
import { useBranches } from '@/hooks/useBranches';
import { usePaginatedRows } from '@/hooks/usePaginatedRows';
import type { AppUser } from '@/lib/types';

export function UsersPage() {
  const { t, lang } = useLanguage();
  const isAr = lang === 'ar';
  const { show } = useToast();
  const { user: me } = useAuth();
  const { roleMeta, rolesList, loading: rolesLoading, catalogAvailable } = useRoles();
  const can = useCan();
  const canManageUsers = can('users.manage');
  const canCreateUsers = can('users.create');
  const canManageBranches = can('users.branches.manage');
  const canOpenUserEditor = canManageUsers || canManageBranches;
  const isPlatformAdmin = me?.role === 'super_admin';
  const { actionBranchId } = useBranchScope();
  const { branches, loading: branchesLoading } = useBranches();
  const allowedBranchScope = useMemo(
    () => isPlatformAdmin ? undefined : branches.map((branch) => `branch_id.eq.${branch.id}`).join(','),
    [branches, isPlatformAdmin],
  );
  const { rows: items, loading, total, hasMore, loadMore, loadingMore, refresh: reloadUsers } = usePaginatedRows<AppUser>({
    table: 'users',
    select: '*',
    order: { column: 'created_at', ascending: false },
    // Permissions answer "what can the user do". Branch scope answers "where".
    // Never let users.manage/users.view widen visibility beyond branches already
    // visible to the signed-in user.
    or: allowedBranchScope,
    enabled: isPlatformAdmin || (!branchesLoading && branches.length > 0),
    pageSize: 100,
  });
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AppUser | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const editInFlight = useRef(false);
  const [originalBranchAccess, setOriginalBranchAccess] = useState<string[] | null>(null);
  const [editGrantsLoading, setEditGrantsLoading] = useState(false);
  const editLoadSequence = useRef(0);
  const [form, setForm] = useState({ full_name: '', username: '', role: 'cashier', branch_id: '', is_active: true });
  const [newPassword, setNewPassword] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [addModal, setAddModal] = useState(false);
  const [addSaving, setAddSaving] = useState(false);
  const createInFlight = useRef(false);
  const [addForm, setAddForm] = useState({ full_name: '', username: '', email: '', password: '', role: 'cashier', branch_id: '', is_active: true });
  const [branchAccessIds, setBranchAccessIds] = useState<string[]>([]);

  const filtered = items.filter((u) => !search || u.email.toLowerCase().includes(search.toLowerCase()) || u.username?.toLowerCase().includes(search.toLowerCase()) || u.full_name?.toLowerCase().includes(search.toLowerCase()));

  const ensurePrimaryBranch = (ids: string[], primaryBranchId: string) => (
    primaryBranchId && !ids.includes(primaryBranchId) ? [...ids, primaryBranchId] : ids
  );

  const normalizeBranches = (ids: string[]) => [...new Set(ids)].sort();
  const sameBranches = (a: string[], b: string[]) => JSON.stringify(normalizeBranches(a)) === JSON.stringify(normalizeBranches(b));

  const openEdit = async (u: AppUser) => {
    if (!canOpenUserEditor || editInFlight.current || createInFlight.current) return;
    const sequence = ++editLoadSequence.current;
    setEditing(u);
    setForm({ full_name: u.full_name || '', username: u.username || '', role: u.role, branch_id: u.branch_id || '', is_active: u.is_active });
    setNewPassword('');
    setOriginalBranchAccess(null);
    setBranchAccessIds(u.branch_id ? [u.branch_id] : []);
    setEditGrantsLoading(canManageBranches);
    setModalOpen(true);
    if (!canManageBranches) return;
    try {
      const { data, error } = await supabase.rpc('get_user_branch_access', { p_user_id: u.id });
      if (editLoadSequence.current !== sequence) return;
      if (error || !Array.isArray(data)) throw new Error('BRANCH_ACCESS_READ_FAILED');
      const ids = normalizeBranches(ensurePrimaryBranch((data as { branch_id: string }[]).map((r) => r.branch_id), u.branch_id || ''));
      setBranchAccessIds(ids);
      setOriginalBranchAccess(ids);
    } catch {
      if (editLoadSequence.current === sequence) show(isAr ? 'تعذر قراءة صلاحيات الفروع؛ لن يتم تغييرها.' : 'Branch access could not be loaded; it will not be changed.', 'error');
    } finally {
      if (editLoadSequence.current === sequence) setEditGrantsLoading(false);
    }
  };
  const closeEdit = () => {
    if (editInFlight.current) return;
    editLoadSequence.current++;
    setModalOpen(false);
    setNewPassword('');
  };

  // The native trigger checks the role against the *target* primary branch
  // and against the caller's own effective permissions, not all visible branches.
  const createRoleOptions = (branchId: string) => {
    if (!branchId || branchesLoading || rolesLoading || catalogAvailable === false || !branches.some((b) => b.id === branchId)) return [];
    return rolesList.filter((def) => def.is_active
      && (def.scope === 'global' || def.branch_id === branchId)
      && (isPlatformAdmin || (def.role !== 'super_admin' && def.permissions.every((permission) => can(permission)))))
      .map((def) => def.role);
  };
  const defaultCreateRole = (branchId: string) => {
    const options = createRoleOptions(branchId);
    return options.includes('cashier') ? 'cashier' : '';
  };

  const openAdd = () => {
    if (!canCreateUsers || catalogAvailable === false || createInFlight.current || editInFlight.current) return;
    const defaultBranchId = branches.find((branch) => branch.id === actionBranchId)?.id || (branches.length === 1 ? branches[0].id : '');
    setAddForm({ full_name: '', username: '', email: '', password: '', role: defaultCreateRole(defaultBranchId), branch_id: defaultBranchId, is_active: true });
    setBranchAccessIds(defaultBranchId ? [defaultBranchId] : []);
    setAddModal(true);
  };

  const createNewUser = async () => {
    if (createInFlight.current) return;
    if (!canCreateUsers) { show(t('noPermissionToCreateUser'), 'error'); return; }
    if (rolesLoading || catalogAvailable === false) { show(isAr ? 'تعذر التحقق من قائمة الأدوار. أعد الاتصال قبل إنشاء المستخدم.' : 'Role catalog unavailable. Reconnect before creating a user.', 'error'); return; }
    const email = addForm.email.trim();
    const username = addForm.username.trim().toLowerCase();
    if (!addForm.full_name || !email || !username || !addForm.password || !addForm.branch_id || !addForm.role) { show(t('required'), 'error'); return; }
    if (!/^\d{4}$/.test(addForm.password)) { show(t('pinInvalid'), 'error'); return; }
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(username)) { show(t('usernameInvalid'), 'error'); return; }
    if (!createRoleOptions(addForm.branch_id).includes(addForm.role)) {
      show(isAr ? 'اختر دورًا مسموحًا به في الفرع المحدد.' : 'Choose an authorized role for the selected branch.', 'error');
      return;
    }
    const auditedBranchIds = canManageBranches
      ? [...new Set(ensurePrimaryBranch(branchAccessIds, addForm.branch_id))]
      : [addForm.branch_id];
    if (auditedBranchIds.some((id) => !branches.some((branch) => branch.id === id))) {
      show(isAr ? 'أحد الفروع لم يعد متاحًا لك. راجع الفروع المحددة.' : 'A selected branch is no longer authorized. Review branch access.', 'error');
      return;
    }
    createInFlight.current = true;
    setAddSaving(true);
    try {
      const { data, error } = await api.admin.createUser({
      p_email: email,
      p_password: addForm.password,
      p_full_name: addForm.full_name,
      p_role: addForm.role,
      p_branch_id: addForm.branch_id,
      p_is_active: addForm.is_active,
      p_username: username,
    });
    if (error) {
      show(isAr ? 'لم يتم تأكيد إنشاء المستخدم. راجع قائمة المستخدمين قبل إعادة المحاولة.' : 'User creation was not confirmed. Check the user list before retrying.', 'error');
      await reloadUsers();
      return;
    }
    const result = data as { success: boolean; error?: string; detail?: string; user_id?: string } | null;
    if (!result || typeof result.success !== 'boolean') {
      show(isAr ? 'لم يتم تأكيد إنشاء المستخدم. راجع قائمة المستخدمين قبل إعادة المحاولة.' : 'User creation was not confirmed. Check the user list before retrying.', 'error');
      await reloadUsers();
      return;
    }
    if (!result.success) {
      if (result?.error === 'PERMISSION_DENIED') show(t('noPermissionToCreateUser'), 'error');
      else if (result?.error === 'BRANCH_ACCESS_DENIED') show(isAr ? 'ليس لديك صلاحية إنشاء مستخدم في هذا الفرع.' : 'You cannot create a user in this branch.', 'error');
      else if (result?.error === 'USER_CREATION_DISABLED') show(isAr ? 'إنشاء المستخدمين متوقف من إعدادات الإدارة.' : 'New user creation is disabled in administration settings.', 'error');
      else if (result?.error === 'UNKNOWN_ROLE' || result?.detail?.includes('role is not assignable in target branch')) show(isAr ? 'الدور غير متاح للفرع المحدد. اختر دورًا آخر.' : 'The role is unavailable for the selected branch.', 'error');
      else if (result?.detail?.includes('cannot assign role containing permission')) show(isAr ? 'الدور يحتوي صلاحية لا تملك حق منحها.' : 'The role contains a permission you cannot grant.', 'error');
      else if (result?.error === 'EMAIL_TAKEN') show(t('emailAlreadyUsed'), 'error');
      else if (result?.error === 'USERNAME_TAKEN') show(t('usernameTaken'), 'error');
      else show(`${t('unknownErrorCreatingUser')}: ${result?.detail || 'unknown'}`, 'error');
      return;
    }

    // The account is now created. Close this creation form even if the
    // separate optional branch grant fails; repair grants from Edit instead.
    setAddModal(false);
    if (!result.user_id) {
      show(isAr ? 'تم استلام نتيجة غير مكتملة. راجع قائمة المستخدمين.' : 'Incomplete creation result. Check the user list.', 'error');
      await reloadUsers();
      return;
    }

    if (canManageBranches && (auditedBranchIds.length > 1 || addForm.role === 'super_admin')) {
      try {
        const { data: accessData, error: accessError } = await supabase.rpc('set_user_branch_access', {
          p_user_id: result.user_id,
          p_branch_ids: auditedBranchIds,
        });
        const accessResult = accessData as { success?: boolean; error?: string; detail?: string } | null;
        if (accessError) throw accessError;
        if (!accessResult?.success) {
          show(
            `${isAr ? 'تم إنشاء المستخدم لكن تعذر حفظ صلاحيات الفروع: ' : 'User created, but branch access could not be saved: '}${accessResult?.detail || accessResult?.error || 'unknown'}`,
            'error',
          );
          await reloadUsers();
          return;
        }
      } catch (error) {
        show(
          `${isAr ? 'تم إنشاء المستخدم لكن تعذر حفظ صلاحيات الفروع: ' : 'User created, but branch access could not be saved: '}${error instanceof Error ? error.message : String(error)}`,
          'error',
        );
        await reloadUsers();
        return;
      }
    }

    await logAudit('create', 'users', result.user_id, { email, branch_ids: auditedBranchIds });
    show(t('saveSuccess'), 'success');
    await reloadUsers();
    } catch {
      show(isAr ? 'تعذر تأكيد نتيجة العملية. راجع قائمة المستخدمين قبل إعادة المحاولة.' : 'The outcome could not be confirmed. Check the user list before retrying.', 'error');
      await reloadUsers();
    } finally {
      createInFlight.current = false;
      setAddSaving(false);
    }
  };

  const editRoleOptions = (branchId: string) => {
    const options = createRoleOptions(branchId);
    if (isPlatformAdmin && !rolesLoading && catalogAvailable !== false && rolesList.some((r) => r.role === 'super_admin' && r.is_active)) return [...new Set([...options, 'super_admin'])];
    return options;
  };

  const save = async () => {
    if (!editing || !canOpenUserEditor || editInFlight.current || editGrantsLoading) return;
    const target = editing;
    const username = form.username.trim().toLowerCase();
    const desiredBranch = form.role === 'super_admin' ? null : form.branch_id || null;
    const self = target.id === me?.id && !isPlatformAdmin;
    const roleOrBranchChanged = form.role !== target.role || desiredBranch !== target.branch_id;
    const profile = { full_name: form.full_name, username, role: form.role, branch_id: desiredBranch, is_active: form.is_active };
    const profileChanged = canManageUsers && (profile.full_name !== (target.full_name || '') || profile.username !== (target.username || '') || roleOrBranchChanged || profile.is_active !== target.is_active);
    const branchIds = normalizeBranches(ensurePrimaryBranch(branchAccessIds, desiredBranch || ''));
    const grantsChanged = canManageBranches && originalBranchAccess !== null && !sameBranches(branchIds, originalBranchAccess);
    const passwordChanged = canManageUsers && !!newPassword;

    if (canManageUsers) {
      if (!isPlatformAdmin && (form.role === 'super_admin' || target.role === 'super_admin')) { show(t('noPermissionToCreateUser'), 'error'); return; }
      if (self && (roleOrBranchChanged || form.is_active !== target.is_active)) {
        show(isAr ? 'لا يمكنك تغيير دورك أو فرعك أو حالتك بنفسك.' : 'You cannot change your own role, branch or status.', 'error'); return;
      }
      if (target.role === 'super_admin' && (form.role !== 'super_admin' || (target.is_active && !form.is_active))) {
        const others = items.filter((u) => u.id !== target.id && u.role === 'super_admin' && u.is_active).length;
        if (others === 0) { show(t('lastAdminWarning'), 'error'); return; }
      }
      if (!username || !/^[a-z0-9][a-z0-9._-]*$/.test(username)) { show(t('usernameInvalid'), 'error'); return; }
      if (form.role !== 'super_admin' && !desiredBranch) { show(t('required'), 'error'); return; }
      if (profileChanged && !self && roleOrBranchChanged && (rolesLoading || catalogAvailable === false)) {
        show(isAr ? 'تعذر التحقق من قائمة الأدوار. أعد الاتصال قبل تغيير الدور أو الفرع الأساسي.' : 'Role catalog unavailable. Reconnect before changing the role or primary branch.', 'error'); return;
      }
      // Only an unchanged role/primary pairing can proceed without the catalog.
      // The native user guard and confirmed-row check still validate that identity.
      if (profileChanged && !self && (roleOrBranchChanged || (!rolesLoading && catalogAvailable !== false)) && !editRoleOptions(form.branch_id).includes(form.role)) {
        show(isAr ? 'اختر دورًا مسموحًا به في الفرع المحدد.' : 'Choose an authorized role for the selected branch.', 'error'); return;
      }
      if (passwordChanged && !/^\d{4}$/.test(newPassword)) { show(t('weakPassword'), 'error'); return; }
    }
    if (grantsChanged && (!branchIds.length || branchIds.some((id) => !branches.some((branch) => branch.id === id)))) {
      show(isAr ? 'راجع الفروع المسموح بها قبل الحفظ.' : 'Review authorized branches before saving.', 'error'); return;
    }
    if (canManageBranches && originalBranchAccess === null && roleOrBranchChanged) {
      show(isAr ? 'أعد فتح المستخدم بعد نجاح قراءة الفروع قبل تغيير الدور أو الفرع.' : 'Reopen the user after branch access loads before changing role or branch.', 'error'); return;
    }
    if (!profileChanged && !passwordChanged && !grantsChanged) { closeEdit(); return; }

    editInFlight.current = true;
    setEditSaving(true);
    let confirmedProfile = false;
    let confirmedPassword = false;
    try {
      if (profileChanged) {
        let update = supabase.from('users').update(profile).eq('id', target.id)
          .eq('role', target.role).eq('is_active', target.is_active);
        update = target.branch_id ? update.eq('branch_id', target.branch_id) : update.is('branch_id', null);
        update = target.full_name == null ? update.is('full_name', null) : update.eq('full_name', target.full_name);
        update = target.username == null ? update.is('username', null) : update.eq('username', target.username);
        const { data, error } = await update.select('id,full_name,username,role,branch_id,is_active');
        const row = Array.isArray(data) && data.length === 1 ? data[0] : null;
        if (error || !row || row.id !== target.id || row.role !== profile.role || row.branch_id !== profile.branch_id || row.is_active !== profile.is_active || row.username !== profile.username || row.full_name !== profile.full_name) {
          show(isAr ? 'لم يتم تأكيد تعديل المستخدم. راجع البيانات الحالية قبل إعادة المحاولة.' : 'The user update was not confirmed. Check current values before retrying.', 'error');
          await reloadUsers(); return;
        }
        confirmedProfile = true;
        setEditing({ ...target, ...profile });
      }
      if (passwordChanged) {
        const { data: pwData, error: pwError } = await api.admin.updateUserPassword({ p_user_id: target.id, p_new_password: newPassword });
        const result = pwData as { success?: boolean } | null;
        if (pwError || !result?.success) {
          show(isAr ? (confirmedProfile ? 'تم حفظ البيانات، لكن تغيير الرقم السري لم يتأكد.' : 'لم يتأكد تغيير الرقم السري.') : (confirmedProfile ? 'User details were saved, but the PIN change was not confirmed.' : 'PIN change was not confirmed.'), 'error');
          await reloadUsers(); return;
        }
        confirmedPassword = true;
        setNewPassword('');
      }
      // Profile-only/PIN-only edits must not overwrite hidden or unchanged grants.
      if (grantsChanged) {
        const { data: accessData, error: accessError } = await supabase.rpc('set_user_branch_access', { p_user_id: target.id, p_branch_ids: branchIds });
        const result = accessData as { success?: boolean; user_id?: string; branch_ids?: string[] } | null;
        if (accessError || !result?.success || result.user_id !== target.id || !Array.isArray(result.branch_ids) || !sameBranches(result.branch_ids, branchIds)) {
          show(isAr ? (confirmedProfile || confirmedPassword ? 'تم حفظ الجزء المؤكد فقط؛ تعذر تأكيد صلاحيات الفروع.' : 'تعذر تأكيد صلاحيات الفروع.') : (confirmedProfile || confirmedPassword ? 'Confirmed changes were saved, but branch access was not confirmed.' : 'Branch access was not confirmed.'), 'error');
          await reloadUsers(); return;
        }
        setOriginalBranchAccess(branchIds);
      }
      await logAudit('update', 'users', target.id, {
        profile_updated: confirmedProfile, branch_access_updated: grantsChanged,
        branch_ids: grantsChanged ? branchIds : undefined, password_changed: confirmedPassword,
      });
      show(t('saveSuccess'), 'success');
      setModalOpen(false);
      setNewPassword('');
      await reloadUsers();
    } catch {
      show(isAr ? 'تعذر تأكيد كل التعديلات. راجع بيانات المستخدم قبل إعادة المحاولة.' : 'Not all changes could be confirmed. Check the user before retrying.', 'error');
      await reloadUsers();
    } finally {
      editInFlight.current = false;
      setEditSaving(false);
    }
  };

  const remove = async () => {
    if (!deleteId || !canManageUsers) return;
    const target = items.find((u) => u.id === deleteId);
    const { data, error } = await api.admin.deleteUser({ p_user_id: deleteId });
    if (error) { show(`${t('unknownErrorDeletingUser')}: ${error.message}`, 'error'); return; }
    const result = data as { success: boolean; error?: string; detail?: string } | null;
    if (!result?.success) {
      if (result?.error === 'PERMISSION_DENIED') show(t('noPermissionToDeleteUser'), 'error');
      else if (result?.error === 'LAST_ADMIN') show(t('lastAdminWarning'), 'error');
      else show(`${t('unknownErrorDeletingUser')}: ${result?.detail || 'unknown'}`, 'error');
      return;
    }
    await logAudit('delete', 'users', deleteId, { email: target?.email });
    show(t('deleteSuccess'), 'success');
    setDeleteId(null);
    await reloadUsers();
  };


  const columns: Column<AppUser>[] = [
    { key: 'username', header: t('username'), render: (u) => <span className="font-medium text-ui-text">{u.username || '-'}</span> },
    { key: 'email', header: t('email'), render: (u) => <span className="text-ui-muted">{u.email}</span> },
    { key: 'full_name', header: t('fullName'), render: (u) => u.full_name || '-' },
    { key: 'role', header: t('role'), render: (u) => (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-brand-100 text-brand-700 dark:bg-brand-900/30 dark:text-brand-400 capitalize">
        <Shield className="w-3 h-3" /> {roleMeta[u.role]?.[lang] || u.role}
      </span>
    )},
    { key: 'branch', header: t('branch'), render: (u) => <BranchBadge name={branches.find((b) => b.id === u.branch_id)?.name || '-'} /> },
    { key: 'is_active', header: t('status'), render: (u) => (
      <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${u.is_active ? 'bg-ui-success-soft text-ui-success' : 'bg-ui-page-alt text-ui-subtle dark:text-ui-subtle'}`}>
        {u.is_active ? t('active') : t('inactive')}
      </span>
    )},
    { key: 'created_at', header: t('date'), render: (u) => formatDate(u.created_at) },
    { key: 'actions', header: t('actions'), render: (u) => canOpenUserEditor ? (
      <div className="flex gap-1">
        <button onClick={() => void openEdit(u)} className="ui-icon-action ui-icon-action-info" title={t('edit')}><Edit2 className="w-4 h-4" /></button>
        {canManageUsers && <button onClick={() => setDeleteId(u.id)} className="ui-icon-action ui-icon-action-danger" title={t('deleteUser')}><Trash2 className="w-4 h-4" /></button>}
      </div>
    ) : <span className="text-ui-subtle">—</span> },
  ];

  const editIdentityDisabled = !canManageUsers || editSaving || (editing?.id === me?.id && !isPlatformAdmin);
  const branchAccessPicker = (
    <div className="space-y-2">
      <p className="text-sm font-medium text-ui-muted">{isAr ? 'الفروع المسموح بها' : 'Allowed branches'}</p>
      <p className="text-xs text-ui-subtle">{isAr ? 'يمكن منح المستخدم أي فرع يظهر لك هنا؛ القائمة نفسها مقيدة بصلاحيات فروعك.' : 'You can grant any branch shown here; this list is already limited to your own branch access.'}</p>
      <div className="max-h-40 overflow-y-auto space-y-1 border border-ui-border rounded-lg p-2">
        {branches.map((branch) => (
          <label key={branch.id} className="flex items-center gap-2 cursor-pointer text-sm py-1">
            <input
              type="checkbox"
              checked={branchAccessIds.includes(branch.id)}
              disabled={modalOpen ? (editSaving || editGrantsLoading || originalBranchAccess === null) : addSaving}
              onChange={(event) => setBranchAccessIds(event.target.checked
                ? [...new Set([...branchAccessIds, branch.id])]
                : branchAccessIds.filter((id) => id !== branch.id))}
              className="rounded"
            />
            <span>{branch.name}</span>
          </label>
        ))}
      </div>
    </div>
  );

  return (
    <DesignSurface testId="users-page">
      <DesignPageHeader title={t('users')} primaryAction={
        canCreateUsers ? <Button size="sm" disabled={catalogAvailable === false} onClick={openAdd} data-testid="users-add"><Plus className="w-4 h-4" /> {t('addUser')}</Button> : undefined
      } />
      {catalogAvailable === false && <p role="status" className="text-sm text-ui-muted">{isAr ? 'تعذر التحقق من قائمة الأدوار. أعد الاتصال لإضافة مستخدم أو تغيير دوره أو فرعه.' : 'Role catalog unavailable. Reconnect before adding a user or changing their role or branch.'}</p>}
      <DesignPanel testId="users-table-panel" presentation="register" registerLabel={t('users')} registerToolbarTestId="users-register-tools" registerToolbar={
        <div data-testid="users-search-panel" className="w-[240px] shrink-0">
          <DesignSearch value={search} onChange={setSearch} placeholder={t('search')} label={t('search')} testId="users-search" />
        </div>
      }>
        <DataTable renderDesktopTable={renderPremierDesktopTable} columns={columns} data={filtered} loading={loading} emptyMessage={t('noData')} />
        <DesignPagination loaded={items.length} total={total} hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} />
      </DesignPanel>

      <Modal open={modalOpen} onClose={closeEdit} title={t('edit')}>
        {editing && (
          <div className="space-y-4">
            <div className="bg-ui-page-alt rounded-lg p-3">
              <p className="text-sm text-ui-subtle">{t('email')}</p>
              <p className="font-medium text-ui-text">{editing.email}</p>
            </div>
            <Input disabled={!canManageUsers || editSaving} label={t('fullName')} value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} />
            <Input disabled={!canManageUsers || editSaving} label={t('username')} value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} autoComplete="off" />
            <Select disabled={editIdentityDisabled || rolesLoading || branchesLoading || catalogAvailable === false} label={t('role')} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="">--</option>
              {form.role && !editRoleOptions(form.branch_id).includes(form.role) && <option disabled value={form.role}>{roleMeta[form.role]?.[lang] || form.role}</option>}
              {editRoleOptions(form.branch_id).map((role) => <option key={role} value={role}>{roleMeta[role]?.[lang] || role}</option>)}
            </Select>
            <Select disabled={editIdentityDisabled || editGrantsLoading || catalogAvailable === false} label={t('branch')} value={form.branch_id} onChange={(e) => {
              const branchId = e.target.value;
              setForm({ ...form, branch_id: branchId, role: editRoleOptions(branchId).includes(form.role) ? form.role : '' });
              setBranchAccessIds((ids) => ensurePrimaryBranch(ids, branchId));
            }}>
              <option value="">--</option>
              {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
            </Select>
            {canManageBranches && (editGrantsLoading ? <p className="text-sm text-ui-muted">{isAr ? 'جاري قراءة الفروع...' : 'Loading branch access...'}</p> : originalBranchAccess === null ? <p className="text-sm text-ui-muted">{isAr ? 'تعذر قراءة صلاحيات الفروع.' : 'Branch access unavailable.'}</p> : branchAccessPicker)}
            <Select disabled={editIdentityDisabled} label={t('status')} value={form.is_active ? '1' : '0'} onChange={(e) => setForm({ ...form, is_active: e.target.value === '1' })}>
              <option value="1">{t('active')}</option>
              <option value="0">{t('inactive')}</option>
            </Select>
            {canManageUsers && <Input disabled={editSaving} label={t('pinChangeHint')} type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder={t('leaveBlankToKeepPassword')} inputMode="numeric" maxLength={4} />}
            <div className="flex justify-end gap-2">
              <button disabled={editSaving} onClick={closeEdit} className="px-4 py-2 rounded-lg bg-ui-page-alt text-ui-text text-sm font-medium">{t('cancel')}</button>
              <button disabled={editSaving || editGrantsLoading} onClick={() => void save()} className="px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium">{t('save')}</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={addModal} onClose={() => { if (!createInFlight.current) setAddModal(false); }} title={t('addUser')}>
        <div className="space-y-4">
          <Input label={t('fullName')} value={addForm.full_name} onChange={(e) => setAddForm({ ...addForm, full_name: e.target.value })} required />
          <Input label={t('username')} value={addForm.username} onChange={(e) => setAddForm({ ...addForm, username: e.target.value })} required autoComplete="off" placeholder={isAr ? 'اسم المستخدم' : 'username'} />
          <Input label={t('email')} type="email" value={addForm.email} onChange={(e) => setAddForm({ ...addForm, email: e.target.value })} required placeholder="email@example.com" />
          <Input label={t('pin')} type="password" value={addForm.password} onChange={(e) => setAddForm({ ...addForm, password: e.target.value.replace(/\D/g, '').slice(0, 4) })} required inputMode="numeric" maxLength={4} placeholder="1234" />
          {addForm.branch_id && !rolesLoading && !branchesLoading && createRoleOptions(addForm.branch_id).length === 0 && (
            <p className="text-sm text-ui-muted">{isAr ? 'لا توجد أدوار تستطيع منحها في هذا الفرع. راجع صلاحياتك أو أعد تحميل القائمة.' : 'No grantable roles for this branch. Review your access or refresh the list.'}</p>
          )}
          <Select label={t('role')} disabled={addSaving || rolesLoading || branchesLoading} value={addForm.role} onChange={(e) => setAddForm({ ...addForm, role: e.target.value })}>
            <option value="">--</option>
            {createRoleOptions(addForm.branch_id).map((role) => <option key={role} value={role}>{roleMeta[role]?.[lang] || role}</option>)}
          </Select>
          <Select label={t('branch')} disabled={addSaving} value={addForm.branch_id} onChange={(e) => {
            const branchId = e.target.value;
            const role = createRoleOptions(branchId).includes(addForm.role) ? addForm.role : '';
            setAddForm({ ...addForm, branch_id: branchId, role });
            setBranchAccessIds(branchId ? [branchId] : []);
          }}>
            <option value="">--</option>
            {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </Select>
          {canManageBranches && branchAccessPicker}
          <Select label={t('status')} value={addForm.is_active ? '1' : '0'} onChange={(e) => setAddForm({ ...addForm, is_active: e.target.value === '1' })}>
            <option value="1">{t('active')}</option>
            <option value="0">{t('inactive')}</option>
          </Select>
          <div className="flex justify-end gap-2">
            <button disabled={addSaving} onClick={() => setAddModal(false)} className="px-4 py-2 rounded-lg bg-ui-page-alt text-ui-text text-sm font-medium">{t('cancel')}</button>
            <button disabled={addSaving || !canCreateUsers || !createRoleOptions(addForm.branch_id).includes(addForm.role)} onClick={() => void createNewUser()} className="px-4 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium">{t('save')}</button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog open={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={remove} title={t('deleteUser')} message={t('confirmDeleteUser')} confirmLabel={t('delete')} cancelLabel={t('cancel')} />
    </DesignSurface>
  );
}