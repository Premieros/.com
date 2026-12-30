import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useAuth } from './AuthContext';

const CustomerSupportContext = createContext({ available: false, open: false, show: () => {}, close: () => {} });

export function CustomerSupportProvider({ children }: { children: ReactNode }) {
  const { user, session } = useAuth();
  const actor = user?.id && session?.user?.id === user.id && user.role !== 'super_admin' ? user.id : null;
  const [openedBy, setOpenedBy] = useState<string | null>(null);
  useEffect(() => { setOpenedBy(null); }, [actor]);
  return <CustomerSupportContext.Provider value={{
    available: !!actor, open: !!actor && openedBy === actor,
    show: () => { if (actor) setOpenedBy(actor); }, close: () => setOpenedBy(null),
  }}>{children}</CustomerSupportContext.Provider>;
}

export const useCustomerSupport = () => useContext(CustomerSupportContext);
