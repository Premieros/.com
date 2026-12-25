import { useMemo, useState } from 'react';
import { PERMISSION_LABELS, type Permission, type PermissionGroup } from '@/lib/permissionDefs';
import { permissionContract } from '@/lib/permissionContracts';

type Lang = 'ar' | 'en';
type Column = 'view' | 'create' | 'edit' | 'remove' | 'approve' | 'output' | 'execute';
type Filter = 'all' | 'granted' | 'notGranted';

const COLUMNS: { id: Column; ar: string; en: string }[] = [
  { id: 'view', ar: 'العرض', en: 'View' },
  { id: 'create', ar: 'الإنشاء', en: 'Create' },
  { id: 'edit', ar: 'التعديل / الإدارة', en: 'Edit / manage' },
  { id: 'remove', ar: 'الإلغاء / الحذف', en: 'Cancel / delete' },
  { id: 'approve', ar: 'الاعتماد', en: 'Approve' },
  { id: 'output', ar: 'الطباعة / الملفات', en: 'Print / files' },
  { id: 'execute', ar: 'إجراءات أخرى', en: 'Other actions' },
];

// Classify existing permission keys, never manufacture permissions from a
// column name. A legacy .manage grant remains a single, explicitly labelled
// coupled capability until server-side separation is shipped.
export function permissionMatrixColumn(permission: Permission): Column {
  const contract = permissionContract(permission);
  if (contract.kind === 'approval') return 'approve';
  if (contract.kind === 'screen' || permission.endsWith('.view') || permission === 'pos.kds_view' || permission === 'history.unlimited' || permission.includes('.report.')) return 'view';
  if (contract.kind === 'transport' || /\.(?:print|export|import|reprint)$/.test(permission)) return 'output';
  if (/\.(?:delete|void|cancel_order)$/.test(permission)) return 'remove';
  if (/\.(?:create|open)$/.test(permission)) return 'create';
  if (/\.(?:edit|manage|update|adjust|kds_update)$/.test(permission)) return 'edit';
  return 'execute';
}

interface Props {
  groups: PermissionGroup[];
  permissions: readonly Permission[];
  lang: Lang;
  editable: boolean;
  onToggle: (permission: Permission) => void;
}

export function RolePermissionsMatrix({ groups, permissions, lang, editable, onToggle }: Props) {
  const [filter, setFilter] = useState<Filter>('all');
  const granted = useMemo(() => new Set(permissions), [permissions]);
  const visible = groups.map(group => ({
    ...group,
    permissions: group.permissions.filter(permission => filter === 'all' || granted.has(permission) === (filter === 'granted')),
  })).filter(group => group.permissions.length > 0);
  const count = groups.reduce((sum, group) => sum + group.permissions.length, 0);
  const selected = groups.reduce((sum, group) => sum + group.permissions.filter(permission => granted.has(permission)).length, 0);
  const ar = lang === 'ar';
  return (
    <div data-testid="role-permission-matrix" className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ui-border bg-ui-page-alt/60 p-3">
        <div>
          <p className="text-sm font-bold text-ui-text">{ar ? 'صلاحيات الوظائف الفعلية' : 'Actual feature permissions'}</p>
          <p className="text-xs text-ui-muted"><bdi>{selected}/{count}</bdi> {ar ? 'مفعّلة ضمن النتيجة الحالية' : 'enabled in current results'}</p>
        </div>
        <div role="group" aria-label={ar ? 'حالة الصلاحية' : 'Permission state'} className="flex flex-wrap gap-1">
          {([
            ['all', 'الكل', 'All'],
            ['granted', 'المفعلة', 'Granted'],
            ['notGranted', 'غير المفعلة', 'Not granted'],
          ] as const).map(([id, arabic, english]) => (
            <button type="button" key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}
              className="min-h-10 rounded-lg border border-ui-border bg-ui-surface px-3 text-xs font-semibold text-ui-text aria-pressed:border-ui-primary aria-pressed:bg-ui-primary-soft aria-pressed:text-ui-primary focus-visible:outline-2 focus-visible:outline-ui-ring">
              {ar ? arabic : english}
            </button>
          ))}
        </div>
      </div>
      <p className="text-xs text-ui-muted">{ar ? 'مفاتيح الإدارة المجمعة تمنح العمليات المرتبطة بها معًا؛ لا تعني وجود تحكم منفصل غير مدعوم بعد.' : 'Combined management grants cover their linked actions together; they are not independently separable yet.'}</p>
      {visible.map(group => (
        <section key={group.key} className="overflow-hidden rounded-xl border border-ui-border bg-ui-surface" aria-label={group[lang]} data-testid={`permission-matrix-group-${group.key}`}>
          <header className="flex items-center justify-between gap-2 border-b border-ui-border bg-ui-page-alt/60 px-3 py-2.5">
            <h3 className="text-sm font-bold text-ui-text">{group[lang]}</h3>
            <span className="text-xs text-ui-muted"><bdi>{group.permissions.filter(permission => granted.has(permission)).length}/{group.permissions.length}</bdi></span>
          </header>
          <div className="grid grid-cols-1 divide-y divide-ui-border sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4">
            {COLUMNS.map(column => {
              const items = group.permissions.filter(permission => permissionMatrixColumn(permission) === column.id);
              if (!items.length) return null;
              return <div key={column.id} className="min-w-0 border-ui-border p-2 sm:border-b sm:border-e">
                <h4 className="px-2 pb-1 text-xs font-bold text-ui-muted">{column[lang]}</h4>
                <div className="space-y-1">
                  {items.map(permission => {
                    const contract = permissionContract(permission);
                    return <label key={permission} data-permission={permission} data-matrix-column={column.id}
                      className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg px-2 py-2 hover:bg-ui-page-alt has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-70">
                      <input type="checkbox" checked={granted.has(permission)} disabled={!editable}
                        onChange={() => { if (editable) onToggle(permission); }} className="mt-1 h-4 w-4 shrink-0 rounded border-ui-border text-brand-600 focus:ring-brand-500" />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-medium text-ui-text">{PERMISSION_LABELS[permission][lang]}</span>
                        {permission.endsWith('.manage') && <span className="block text-[11px] text-ui-muted">{ar ? 'إدارة مجمعة' : 'Combined management'}</span>}
                        {contract.risk !== 'normal' && <span className="block text-[11px] font-semibold text-ui-warning">{contract.risk === 'critical' ? (ar ? 'عالية الحساسية' : 'Critical') : (ar ? 'حساسة' : 'Sensitive')}</span>}
                      </span>
                    </label>;
                  })}
                </div>
              </div>;
            })}
          </div>
        </section>
      ))}
      {visible.length === 0 && <p role="status" className="rounded-xl border border-dashed border-ui-border p-6 text-center text-sm text-ui-muted">{ar ? 'لا توجد صلاحيات مطابقة.' : 'No matching permissions.'}</p>}
    </div>
  );
}
