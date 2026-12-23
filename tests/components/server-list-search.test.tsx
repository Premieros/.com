import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesignSearch } from '@/components/design/DesignSearch';
import { useServerListSearch } from '@/hooks/useServerListSearch';

describe('shared administration list search', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('only commits the final text after an ordinary typing pause', () => {
    const { result } = renderHook(useServerListSearch);
    act(() => result.current.setSearch('ع'));
    act(() => vi.advanceTimersByTime(200));
    act(() => result.current.setSearch('علبة'));
    act(() => vi.advanceTimersByTime(249));
    expect(result.current.searchTerm).toBe('');
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.searchTerm).toBe('علبة');
  });

  it('commits Enter at once and cancels a pending term when filters clear', () => {
    const { result } = renderHook(useServerListSearch);
    act(() => result.current.setSearch('00123'));
    act(() => result.current.submitSearch('001234'));
    expect(result.current.search).toBe('001234');
    expect(result.current.searchTerm).toBe('001234');
    act(() => result.current.setSearch('stale'));
    act(() => result.current.clearSearch());
    act(() => vi.advanceTimersByTime(500));
    expect(result.current.search).toBe('');
    expect(result.current.searchTerm).toBe('');
  });

  it('only intercepts Enter on opted-in fields, never while composing text', () => {
    const submit = vi.fn();
    const { rerender } = render(<DesignSearch value="00123" onChange={vi.fn()} label="Search" />);
    const input = screen.getByRole('searchbox');
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
    rerender(<DesignSearch value="00123" onChange={vi.fn()} onSubmitSearch={submit} label="Search" />);
    expect(fireEvent.keyDown(input, { key: 'Enter', isComposing: true })).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    expect(submit).toHaveBeenCalledExactlyOnceWith('00123');
  });
});
