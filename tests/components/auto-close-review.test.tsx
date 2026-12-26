import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SettingsProvider, useSettings } from '@/context/SettingsContext';
import { autoCloseReviewCode } from '@/lib/autoCloseReview';

const m = vi.hoisted(() => ({
  rpc: vi.fn(), replace: vi.fn(), userId:'test-user', sessionId:'session-1',
  applySystemTheme: vi.fn(), applySystemLang: vi.fn(),
  settings: [
    {branch_id:'a',business_day_mode:'fixed_time',business_day_start:'08:00',business_day_end:'00:00',auto_close_shift_at_day_end:true},
    {branch_id:'b',business_day_mode:'fixed_time',business_day_start:'08:00',business_day_end:'00:00',auto_close_shift_at_day_end:true},
  ],
}));
vi.mock('@/lib/supabase',()=>({supabase:{
  rpc:m.rpc,
  from:(table:string)=>({select:()=>table==='settings'?{maybeSingle:async()=>({data:null,error:null})}:Promise.resolve({data:m.settings,error:null})}),
}}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({session:{user:{id:m.userId},access_token:'header.'+btoa(JSON.stringify({sub:m.userId,session_id:m.sessionId})).replace(/=+$/,'')+'.sig'}})}));
vi.mock('@/context/ThemeContext',()=>({hasLockedThemePreference:()=>false,useTheme:()=>({applySystemTheme:m.applySystemTheme})}));
vi.mock('@/context/LanguageContext',()=>({hasLockedLanguagePreference:()=>false,useLanguage:()=>({applySystemLang:m.applySystemLang})}));
vi.mock('@/core/repositories',()=>({SettingsRepository:{replaceUserSnapshot:m.replace}}));

const Probe=()=>{const s=useSettings();return <div>
  <output data-testid="reviews">{JSON.stringify(s.autoCloseReviews)}</output>
  <button onClick={()=>void s.refresh()}>reload</button>
</div>;};

beforeEach(()=>{
  vi.clearAllMocks();localStorage.clear();m.userId='test-user';m.sessionId='session-1';
  m.settings=[{branch_id:'a',business_day_mode:'fixed_time',business_day_start:'08:00',business_day_end:'00:00',auto_close_shift_at_day_end:true},{branch_id:'b',business_day_mode:'fixed_time',business_day_start:'08:00',business_day_end:'00:00',auto_close_shift_at_day_end:true}];
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-26T19:20:00Z'));
  m.replace.mockResolvedValue(undefined);
  m.rpc.mockImplementation(async(_name:string,p:{p_branch_id:string})=>
    p.p_branch_id==='a'
      ? {data:null,error:{code:'P0001',message:'HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW'}}
      : {data:null,error:{code:'57014',message:'timeout'}});
});
afterEach(()=>{cleanup();vi.useRealTimers();});

it('retains explicit historical review, skips repeated five-minute calls and keeps real transport retries',async()=>{
  const callsFor=(id:string)=>m.rpc.mock.calls.filter(([,p])=>p.p_branch_id===id).length;
  await act(async()=>{render(<SettingsProvider><Probe/></SettingsProvider>);});
  expect(callsFor('a')).toBe(1);expect(callsFor('b')).toBe(1);
  expect(screen.getByTestId('reviews')).toHaveTextContent('HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW');
  await act(async()=>{await vi.advanceTimersByTimeAsync(5*60_000+1500);});
  expect(callsFor('a')).toBe(1);expect(callsFor('b')).toBe(2);
  // A settings refresh restarts the effect; the review remains scoped and
  // cannot trigger the same historical RPC again before its next cutoff.
  await act(async()=>{screen.getByRole('button',{name:'reload'}).click();});
  expect(callsFor('a')).toBe(1);
  expect(screen.getByTestId('reviews')).toHaveTextContent('HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW');
});

it('does not mistake unexpected or arbitrary DB errors for review-required guards',()=>{
  expect(autoCloseReviewCode({code:'P0001',message:'HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW'})).toBe('HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW');
  expect(autoCloseReviewCode({code:'P0001',message:'SHIFT_POST_CUTOFF_OPERATIONS_REVIEW_REQUIRED'})).toBe('SHIFT_POST_CUTOFF_OPERATIONS_REVIEW_REQUIRED');
  expect(autoCloseReviewCode({code:'P0001',message:'FIXTURE_OTHER_ERROR'})).toBeNull();
  expect(autoCloseReviewCode({code:'57014',message:'HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW'})).toBeNull();
});

const callsFor=(id:string)=>m.rpc.mock.calls.filter(([,p])=>p.p_branch_id===id).length;
it('retains validated review across an authorized provider reload before cutoff',async()=>{
  const first=render(<SettingsProvider><Probe/></SettingsProvider>);
  await act(async()=>{});
  expect(callsFor('a')).toBe(1);
  first.unmount();
  await act(async()=>{render(<SettingsProvider><Probe/></SettingsProvider>);});
  expect(callsFor('a')).toBe(1);
  expect(screen.getByTestId('reviews')).toHaveTextContent('HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW');
});
it('coalesces pending same-branch RPC across settings refresh and still displays result',async()=>{
  let finish!:(value:unknown)=>void;
  m.rpc.mockImplementation((_name:string,p:{p_branch_id:string})=>p.p_branch_id==='a'
    ? new Promise(resolve=>{finish=resolve;})
    : Promise.resolve({data:{success:true},error:null}));
  await act(async()=>{render(<SettingsProvider><Probe/></SettingsProvider>);});
  expect(callsFor('a')).toBe(1);
  await act(async()=>{screen.getByRole('button',{name:'reload'}).click();});
  expect(callsFor('a')).toBe(1);
  await act(async()=>{finish({data:null,error:{code:'P0001',message:'HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW'}});});
  expect(screen.getByTestId('reviews')).toHaveTextContent('HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW');
});

it('checks again on changed verified configuration, expiry and different account',async()=>{
  let page=render(<SettingsProvider><Probe/></SettingsProvider>);
  await act(async()=>{});
  expect(callsFor('a')).toBe(1);
  page.unmount();
  m.settings=m.settings.map(row=>row.branch_id==='a'?{...row,business_day_end:'01:00'}:row);
  page=render(<SettingsProvider><Probe/></SettingsProvider>);
  await act(async()=>{});
  expect(callsFor('a')).toBe(2);
  page.unmount();
  // 01:00 Cairo cutoff has now passed.
  vi.setSystemTime(new Date('2026-12-26T23:00:02Z'));
  page=render(<SettingsProvider><Probe/></SettingsProvider>);
  await act(async()=>{});
  expect(callsFor('a')).toBe(3);
  page.unmount();
  m.userId='second-user';
  await act(async()=>{render(<SettingsProvider><Probe/></SettingsProvider>);});
  expect(callsFor('a')).toBe(4);
});

it('joins an in-flight check across same-session provider remount, then emits an actual close only once',async()=>{
  let finish!:(value:unknown)=>void;
  m.rpc.mockImplementation((_name:string,p:{p_branch_id:string})=>p.p_branch_id==='a'
    ? new Promise(resolve=>{finish=resolve;})
    : Promise.resolve({data:{success:true},error:null}));
  const first=render(<SettingsProvider><Probe/></SettingsProvider>);
  await act(async()=>{});
  expect(callsFor('a')).toBe(1);first.unmount();
  await act(async()=>{render(<SettingsProvider><Probe/></SettingsProvider>);});
  expect(callsFor('a')).toBe(1);
  const event=vi.fn();window.addEventListener('shift:auto-closed',event);
  try{
    await act(async()=>{finish({data:{success:true,closed:true},error:null});});
    expect(event).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('reviews')).toHaveTextContent('{}');
  }finally{window.removeEventListener('shift:auto-closed',event);}
});

it('never suppresses a call for tampered or mismatched persisted review state',async()=>{
  const key='premier:auto-close-review:v1:test-user:a';
  localStorage.setItem(key,JSON.stringify({code:'HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW',checkedAt:'2026-12-26T19:20:00.000Z', retryAt:Date.now()+2*24*60*60_000, settingsKey:'fixed_time|08:00|00:00|true',raw:'not-a-review'}));
  await act(async()=>{render(<SettingsProvider><Probe/></SettingsProvider>);});
  expect(callsFor('a')).toBe(1);
  const persisted=JSON.parse(localStorage.getItem(key)!);
  expect(Object.keys(persisted).sort()).toEqual(['checkedAt','code','retryAt','settingsKey']);
  expect(persisted.retryAt).toBe(new Date('2026-12-26T22:00:00Z').getTime());
  expect(screen.getByTestId('reviews')).not.toHaveTextContent('not-a-review');
});

it('does not reuse an in-flight result from a different session or configuration',async()=>{
  const finish: Array<(value:unknown)=>void>=[];
  m.rpc.mockImplementation((_name:string,p:{p_branch_id:string})=>p.p_branch_id==='a'
    ? new Promise(resolve=>{finish.push(resolve);})
    : Promise.resolve({data:{success:true},error:null}));
  const page=render(<SettingsProvider><Probe/></SettingsProvider>);
  await act(async()=>{});
  m.settings=m.settings.map(row=>row.branch_id==='a'?{...row,business_day_end:'01:00'}:row);
  await act(async()=>{screen.getByRole('button',{name:'reload'}).click();});
  expect(callsFor('a')).toBe(2);
  await act(async()=>{finish[0]({data:null,error:{code:'P0001',message:'HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW'}});});
  expect(screen.getByTestId('reviews')).toHaveTextContent('{}');
  m.sessionId='session-2';
  page.rerender(<SettingsProvider><Probe/></SettingsProvider>);
  await act(async()=>{});
  expect(callsFor('a')).toBe(3);
  await act(async()=>{finish[1]({data:null,error:{code:'P0001',message:'HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW'}});});
  expect(screen.getByTestId('reviews')).toHaveTextContent('{}');
  await act(async()=>{finish[2]({data:null,error:{code:'P0001',message:'SHIFT_POST_CUTOFF_OPERATIONS_REVIEW_REQUIRED'}});});
  expect(screen.getByTestId('reviews')).toHaveTextContent('SHIFT_POST_CUTOFF_OPERATIONS_REVIEW_REQUIRED');
});
