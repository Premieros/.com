import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button } from '@/components/Button';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Modal } from '@/components/Modal';

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('action feedback and stable dialogs', () => {
  it('acknowledges real clicks immediately without globally blocking legitimate taps', () => {
    vi.useFakeTimers();
    const onClick=vi.fn();
    render(<Button onClick={onClick}>Add item</Button>);
    const button=screen.getByRole('button',{name:'Add item'});
    fireEvent.click(button);
    expect(button).toHaveAttribute('data-pressed','true');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(2);
    act(()=>vi.advanceTimersByTime(161));
    expect(button).not.toHaveAttribute('data-pressed');
  });

  it('shows a distinct actual busy state and preserves validation-disabled semantics',()=>{
    const onClick=vi.fn();
    const {rerender}=render(<Button disabled busyLabel="Saving" onClick={onClick}>Save</Button>);
    let button=screen.getByRole('button',{name:'Save'});
    expect(button).toBeDisabled();
    expect(button).not.toHaveAttribute('aria-busy');
    rerender(<Button busy busyLabel="Saving" onClick={onClick}>Save</Button>);
    button=screen.getByRole('button',{name:'Saving'});
    expect(button).toHaveAttribute('aria-busy','true');
    expect(button).toHaveAttribute('data-pending','true');
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    rerender(<Button busyLabel="Saving" onClick={onClick}>Save</Button>);
    expect(screen.getByRole('button',{name:'Save'})).not.toBeDisabled();
  });

  it('locks a genuine async confirmation, preserves its label area, and closes only after resolution',async()=>{
    let resolve!: ()=>void;
    const promise=new Promise<void>(r=>{resolve=r;});
    const onConfirm=vi.fn(()=>promise);const onClose=vi.fn();
    render(<ConfirmDialog open title="Confirm action" message="Review" onConfirm={onConfirm} onClose={onClose}/>);
    fireEvent.click(screen.getByRole('button',{name:'Confirm'}));
    const processing=screen.getByRole('button',{name:'Processing…'});
    expect(processing).toBeDisabled();
    expect(processing).toHaveAttribute('aria-busy','true');
    expect(screen.getByRole('button',{name:'Close'})).toBeDisabled();
    expect(screen.getByRole('button',{name:'Cancel'})).toBeDisabled();
    fireEvent.click(processing);
    fireEvent.keyDown(document,{key:'Escape'});
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    await act(async()=>{resolve();await promise;});
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not automatically retry a rejected or uncertain confirmation',async()=>{
    const onConfirm=vi.fn(async()=>{throw new Error('lost response');});
    const onClose=vi.fn();
    render(<ConfirmDialog open title="Confirm action" message="Review" onConfirm={onConfirm} onClose={onClose}/>);
    fireEvent.click(screen.getByRole('button',{name:'Confirm'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('Review the record');
    expect(screen.getByRole('button',{name:'Confirm'})).toBeDisabled();
    fireEvent.click(screen.getByRole('button',{name:'Confirm'}));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'Close'}));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('preserves synchronous confirmation and closes only the top modal on Escape',()=>{
    const onConfirm=vi.fn();const onClose=vi.fn();
    const {unmount}=render(<ConfirmDialog open title="Confirm action" message="Review" onConfirm={onConfirm} onClose={onClose}/>);
    fireEvent.click(screen.getByRole('button',{name:'Confirm'}));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);unmount();
    const first=vi.fn(),second=vi.fn();
    render(<><Modal open title="First" onClose={first}>One</Modal><Modal open title="Second" onClose={second}>Two</Modal></>);
    fireEvent.keyDown(document,{key:'Escape'});
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });
});
