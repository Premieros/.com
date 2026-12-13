import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { branchWebsiteApi } from '@/api/domains/branchWebsite';

interface PublicationResult {
  branchId: string;
  actorId: string;
  origin: string | null;
}

export function useBranchWebsitePublication(branchId: string | null | undefined) {
  const { user, loading: authLoading } = useAuth();
  const actorId = user?.id;
  const [result, setResult] = useState<PublicationResult | null>(null);
  const current = result !== null && result.branchId === branchId && result.actorId === actorId;

  useEffect(() => {
    if (!branchId || !actorId || authLoading) return;
    let active = true;
    const publish = (origin: unknown) => {
      if (active) setResult({ branchId, actorId, origin: typeof origin === 'string' && origin ? origin : null });
    };
    void Promise.resolve(branchWebsiteApi.editorOrigin({ p_branch: branchId }))
      .then(({ data, error }) => publish(error ? null : data), () => publish(null));
    return () => { active = false; };
  }, [branchId, actorId, authLoading]);

  return {
    origin: !authLoading && current ? result.origin : null,
    pending: Boolean(branchId && (authLoading || (actorId && !current))),
  };
}
