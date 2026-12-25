import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { StrictMode, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { useQuickCreateIntent } from '@/hooks/useQuickCreateIntent';

function Fixture({allowed, blocked, open}:{allowed:boolean;blocked?:boolean;open:()=>void}) {
  const [ready,setReady] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  useQuickCreateIntent({ready,allowed,blocked,open});
  return <><output>{location.search}</output><button onClick={()=>setReady(true)}>ready</button>
    <button onClick={()=>navigate('/purchases?new=1&filter=credit')}>new</button></>;
}
it('waits for metadata, opens once, preserves other parameters and supports a second explicit intent', async()=>{
  const open = vi.fn();
  render(<StrictMode><MemoryRouter initialEntries={['/purchases?new=1&filter=credit']}><Fixture allowed open={open}/></MemoryRouter></StrictMode>);
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('ready'));
  await waitFor(()=>expect(screen.getByRole('status')).toHaveTextContent('?filter=credit'));
  expect(open).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('new'));
  await waitFor(()=>expect(open).toHaveBeenCalledTimes(2));
});
it.each([{allowed:false,blocked:false},{allowed:true,blocked:true}])('does not open without authority or over an existing draft %#',async props=>{
  const open=vi.fn();
  render(<MemoryRouter initialEntries={['/purchases?new=1']}><Fixture {...props} open={open}/></MemoryRouter>);
  fireEvent.click(screen.getByText('ready'));
  await waitFor(()=>expect(screen.getByRole('status')).toBeEmptyDOMElement());
  expect(open).not.toHaveBeenCalled();
});
