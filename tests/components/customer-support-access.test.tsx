import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CustomerSupportProvider, useCustomerSupport } from '@/context/CustomerSupportContext';

const auth = vi.hoisted(() => ({ role: 'owner', userId: 'one', sessionId: 'one' }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({
  user: auth.userId ? { id: auth.userId, role: auth.role } : null,
  session: auth.sessionId ? { user: { id: auth.sessionId } } : null,
}) }));

function Probe() {
  const support = useCustomerSupport();
  return <><button onClick={support.show} disabled={!support.available}>Support</button>
    {support.open && <div role="dialog">Conversation<button onClick={support.close}>Close</button></div>}
  </>;
}
const app = () => <CustomerSupportProvider><Probe /></CustomerSupportProvider>;
describe('customer support access follows verified actor', () => {
  it('opens and closes without replacing the surrounding application', () => {
    auth.role = 'owner'; auth.userId = 'one'; auth.sessionId = 'one';
    render(app());
    const trigger = screen.getByRole('button',{name:'Support'});
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Close'}));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'Support'})).toBe(trigger);
  });
  it('retires the open panel on actor change, absent session, or super-admin', () => {
    auth.role = 'owner'; auth.userId = 'one'; auth.sessionId = 'one';
    const view = render(app());
    fireEvent.click(screen.getByRole('button',{name:'Support'}));
    auth.userId = 'two'; auth.sessionId = 'two'; view.rerender(app());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Support'}));
    auth.sessionId = ''; view.rerender(app());
    expect(screen.getByRole('button',{name:'Support'})).toBeDisabled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    auth.sessionId = 'two'; auth.role = 'super_admin'; view.rerender(app());
    expect(screen.getByRole('button',{name:'Support'})).toBeDisabled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
