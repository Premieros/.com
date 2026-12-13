import { useEffect, useRef, useState } from 'react';
import { catalog } from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useBranchScope } from '@/lib/branchScope';
import { useCan } from '@/lib/permissions';

type Group = { id: string; name: string; name_en?: string | null; product_ids: string[] };
type GroupList = { success?: boolean; branch_id?: string; groups?: Group[] };
type Issue = 'load' | 'save' | 'open-order';

const coerceGroups = (input: unknown, branchId: string): Group[] => {
  const list = input as GroupList | null;
  if (!list?.success || list.branch_id !== branchId || !Array.isArray(list.groups)) throw new Error('INVALID_GROUP_LIST');
  if (list.groups.some((group) => !group || typeof group.id !== 'string' || !group.id ||
    typeof group.name !== 'string' || !Array.isArray(group.product_ids) ||
    group.product_ids.some((id) => typeof id !== 'string'))) throw new Error('INVALID_GROUP_ROW');
  return list.groups;
};

function ScopedOptionGroups({ productId, branchId }: { productId: string; branchId: string }) {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const live = useRef(false);
  const updating = useRef(false);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [issue, setIssue] = useState<Issue | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [reloadCount, reload] = useState(0);

  useEffect(() => {
    live.current = true;
    let current = true;
    const load = async () => {
      try {
        const { data, error } = await catalog.listModifierGroupsAdmin(branchId);
        if (error) throw error;
        const next = coerceGroups(data, branchId);
        if (current) setGroups(next);
      } catch {
        if (current) setIssue('load');
      }
    };
    void load();
    return () => { current = false; live.current = false; };
  }, [branchId, reloadCount]);

  const toggle = async (group: Group, linked: boolean) => {
    if (updating.current || !live.current) return;
    updating.current = true;
    setPending(group.id);
    setIssue(null);
    try {
      const { data, error } = await catalog.setModifierGroupProductLink({
        p_product_id: productId, p_branch_id: branchId, p_group_id: group.id, p_linked: linked,
      });
      if (error) throw error;
      if (!data?.success || data.linked !== linked) {
        if (live.current) setIssue(data?.error === 'MODIFIER_GROUP_HAS_OPEN_ORDERS' ? 'open-order' : 'save');
        return;
      }
      if (live.current) setGroups((rows) => rows?.map((row) => row.id !== group.id ? row : {
        ...row,
        product_ids: linked ? [...new Set([...row.product_ids, productId])] : row.product_ids.filter((id) => id !== productId),
      }) ?? null);
    } catch {
      if (live.current) setIssue('save');
    } finally {
      updating.current = false;
      if (live.current) setPending(null);
    }
  };

  return (
    <section className="rounded-2xl border border-ui-border bg-ui-surface p-4 sm:p-5">
      <h2 className="text-base font-bold text-ui-text">{ar ? 'مجموعات خيارات البيع' : 'Sale option groups'}</h2>
      <p className="mt-1 text-sm text-ui-muted">
        {ar ? 'اربط المجموعات الموجودة بهذا المنتج فقط. ده ما بيغيّرش تعريف المجموعة أو باقي المنتجات.' :
          'Link existing groups to this product only. Group definitions and other products stay unchanged.'}
      </p>
      {issue && <p role="alert" className="my-3 text-sm text-red-600 dark:text-red-400">
        {issue === 'load' ? (ar ? 'تعذّر تحميل مجموعات الخيارات.' : 'Could not load option groups.') :
          issue === 'open-order' ? (ar ? 'المنتج موجود في طلب مفتوح أو معلّق. اقفل الطلب قبل تغيير الخيارات.' :
            'This product is on an open or held order. Close the order before changing its options.') :
            (ar ? 'تعذّر حفظ الربط. أعد تحميل القائمة قبل المحاولة لو استمرت المشكلة.' :
              'Could not confirm the change. Refresh the list before retrying if the problem persists.')}
      </p>}
      {groups === null && issue !== 'load' && <p role="status" className="mt-3 text-sm text-ui-muted">
        {ar ? 'جارٍ تحميل المجموعات…' : 'Loading groups…'}
      </p>}
      {issue && !pending && <button type="button" className="mt-2 min-h-11 rounded-lg border border-ui-border px-3 text-sm"
        onClick={() => { setGroups(null); setIssue(null); reload((n) => n + 1); }}>
        {ar ? 'تحديث القائمة' : 'Refresh list'}
      </button>}
      {groups?.length === 0 && <p className="mt-3 text-sm text-ui-muted">{ar ? 'مفيش مجموعات خيارات متاحة في الفرع ده.' : 'This branch has no option groups yet.'}</p>}
      {!!groups?.length && <ul aria-busy={pending !== null} className="mt-3 divide-y divide-ui-border">
        {groups.map((group) => {
          const linked = group.product_ids.includes(productId);
          const name = ar ? group.name : group.name_en || group.name;
          return <li key={group.id} className="flex items-center justify-between gap-3 py-2">
            <span className="min-w-0 break-words text-sm font-medium text-ui-text">{name}</span>
            <button type="button" disabled={pending !== null} aria-pressed={linked}
              aria-label={ar ? `${linked ? 'فك ربط' : 'ربط'} ${name}` : `${linked ? 'Unlink' : 'Link'} ${name}`}
              onClick={() => { void toggle(group, !linked); }}
              className="min-h-11 shrink-0 rounded-lg border border-ui-border px-3 text-sm font-medium text-ui-text disabled:opacity-50">
              {pending === group.id ? (ar ? 'جارٍ الحفظ…' : 'Saving…') :
                linked ? (ar ? 'فك الربط' : 'Unlink') : (ar ? 'ربط' : 'Link')}
            </button>
          </li>;
        })}
      </ul>}
    </section>
  );
}

export function ProductDetailOptionGroups({ productId, branchId }: { productId: string; branchId: string }) {
  const can = useCan();
  const { actionBranchId, loading } = useBranchScope();
  if (!productId || !branchId || loading || actionBranchId !== branchId || !can('products.modifiers.manage')) return null;
  return <ScopedOptionGroups key={`${branchId}:${productId}`} productId={productId} branchId={branchId} />;
}
