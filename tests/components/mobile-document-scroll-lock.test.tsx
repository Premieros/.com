import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Modal } from '@/components/Modal';
import { acquireDocumentScrollLock } from '@/lib/documentScrollLock';

afterEach(() => {
  cleanup();
  document.body.style.overflowX = '';
  document.body.style.overflowY = '';
  document.documentElement.style.overflowY = '';
});

describe('shared document scroll ownership', () => {
  it('keeps the document locked until the final modal closes, even if the first closes first', () => {
    document.body.style.overflowY = 'auto';
    document.documentElement.style.overflowY = 'scroll';
    const view=(first:boolean,second:boolean)=><>
      <Modal open={first} onClose={()=>{}} title="First">First body</Modal>
      <Modal open={second} onClose={()=>{}} title="Second">Second body</Modal>
    </>;
    const {rerender}=render(view(true,true));
    expect(document.body.style.overflowY).toBe('hidden');
    expect(document.documentElement.style.overflowY).toBe('hidden');
    rerender(view(false,true));
    expect(document.body.style.overflowY).toBe('hidden');
    expect(document.documentElement.style.overflowY).toBe('hidden');
    rerender(view(false,false));
    expect(document.body.style.overflowY).toBe('auto');
    expect(document.documentElement.style.overflowY).toBe('scroll');
  });

  it('does not leak the lock when close callbacks change or a modal unmounts',()=>{
    const {rerender,unmount}=render(<Modal open onClose={()=>{}} title="One">Body</Modal>);
    rerender(<Modal open onClose={()=>{}} title="One">Rerendered body</Modal>);
    expect(document.body.style.overflowY).toBe('hidden');
    unmount();
    expect(document.body.style.overflowY).toBe('');
    expect(document.documentElement.style.overflowY).toBe('');
  });

  it('restores original inline overflow values and is safe against duplicate releases',()=>{
    document.body.style.overflowX='clip';
    const a=acquireDocumentScrollLock();
    const b=acquireDocumentScrollLock();
    a(); a();
    expect(document.body.style.overflowY).toBe('hidden');
    b();
    expect(document.body.style.overflowX).toBe('clip');
    expect(document.body.style.overflowY).toBe('');
  });
});
