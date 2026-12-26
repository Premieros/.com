import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchMovementActors, movementActorLabel, useMovementActors } from '@/hooks/useMovementActors';

const m = vi.hoisted(() => ({
  user: {id:'old',role:'cashier',branch_id:'branch-a',is_active:true},
  session: {user:{id:'old'},access_token:'test-user-token',expires_at:1000} as {user:{id:string};access_token:string;expires_at:number}|null,
  loading:false,
  getLabels: vi.fn(),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({user:m.user,session:m.session,loading:m.loading}) }));
vi.mock('@/api/domains/movementActors', () => ({movementActors:{getLabels:m.getLabels}}));

describe('row-bound actor display', () => {
  beforeEach(() => {
    m.getLabels.mockReset();
    m.user={id:'old',role:'cashier',branch_id:'branch-a',is_active:true};
    m.session={user:{id:'old'},access_token:'test-user-token',expires_at:1000};m.loading=false;
  });

  it('deduplicates and batches request ids and ignores unrelated response ids', async () => {
    m.getLabels.mockImplementation(async ({p_ids}: {p_ids:string[]}) => ({
      data:[...p_ids.map(id => ({row_id:id,actors:{created_by:'Name ' + id}})), {row_id:'other',actors:{created_by:'Ignore'}}],
      error:null,
    }));
    const ids=Array.from({length:111},(_,i)=>String(i));
    const result=await fetchMovementActors('expenses',[...ids,...ids]);
    expect(m.getLabels.mock.calls.map(([args]) => args.p_ids.length)).toEqual([100,11]);
    expect(result.size).toBe(111);
    expect(result.has('other')).toBe(false);
    expect(movementActorLabel(result,'7','created_by',false)).toBe('Name 7');
    expect(movementActorLabel(result,'7','voided_by',true)).toBe('غير مسجل');
    expect(movementActorLabel(result,'other','created_by',false)).toBe('Name unavailable');
  });

  it('never renders an old account\'s response after the active account changes', async () => {
    type Answer = {data:{row_id:string;actors:{created_by:string}}[];error:null};
    let settleOld!: (r:Answer)=>void;
    m.getLabels.mockImplementationOnce(() => new Promise<Answer>(resolve => {settleOld=resolve;}));
    m.getLabels.mockResolvedValueOnce({data:[{row_id:'x',actors:{created_by:'New actor'}}],error:null});
    const rows=[{id:'x'}];
    const {result,rerender}=renderHook(() => useMovementActors('expenses',rows));
    await waitFor(() => expect(m.getLabels).toHaveBeenCalledTimes(1));
    m.user={id:'new',role:'cashier',branch_id:'branch-b',is_active:true};
    m.session={user:{id:'new'},access_token:'new-test-user-token',expires_at:1000};
    rerender();
    await waitFor(() => expect(result.current.label(rows[0],'created_by',false)).toBe('New actor'));
    await act(async () => settleOld({data:[{row_id:'x',actors:{created_by:'Old actor'}}],error:null}));
    expect(result.current.label(rows[0],'created_by',false)).toBe('New actor');
  });
  it('does not query until the matching active session is ready; refresh rechecks and sign-out hides labels', async () => {
    m.getLabels.mockResolvedValue({data:[{row_id:'x',actors:{created_by:'Verified actor'}}],error:null});
    m.session=null;
    const rows=[{id:'x'}];
    const {result,rerender}=renderHook(() => useMovementActors('expenses',rows));
    expect(m.getLabels).not.toHaveBeenCalled();
    expect(result.current.label(rows[0],'created_by',false)).toBe('Name unavailable');
    m.session={user:{id:'other'},access_token:'different-token',expires_at:1000};rerender();
    expect(m.getLabels).not.toHaveBeenCalled();
    m.session={user:{id:'old'},access_token:'test-user-token',expires_at:1000};m.loading=true;rerender();
    expect(m.getLabels).not.toHaveBeenCalled();
    m.loading=false;rerender();
    await waitFor(() => expect(result.current.label(rows[0],'created_by',false)).toBe('Verified actor'));
    expect(m.getLabels).toHaveBeenCalledTimes(1);
    m.session={user:{id:'old'},access_token:'renewed-token',expires_at:2000};rerender();
    await waitFor(() => expect(m.getLabels).toHaveBeenCalledTimes(2));
    m.user={...m.user,is_active:false};rerender();
    expect(result.current.label(rows[0],'created_by',false)).toBe('Name unavailable');
    expect(m.getLabels).toHaveBeenCalledTimes(2);
    m.session=null;rerender();
    expect(result.current.label(rows[0],'created_by',false)).toBe('Name unavailable');
  });

});
