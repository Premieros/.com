import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SettingsProvider, useSettings } from '@/context/SettingsContext';
import { autoCloseReviewCode } from '@/lib/autoCloseReview';

const m = vi.hoisted(() => ({
  rpc: vi.fn(), replace: vi.fn(),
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
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({session:{user:{id:'test-user'}}})}));
vi.mock('@/context/ThemeContext',()=>({hasLockedThemePreference:()=>false,useTheme:()=>({applySystemTheme:m.applySystemTheme})}));
vi.mock('@/context/LanguageContext',()=>({hasLockedLanguagePreference:()=>false,useLanguage:()=>({applySystemLang:m.applySystemLang})}));
vi.mock('@/core/repositories',()=>({SettingsRepository:{replaceUserSnapshot:m.replace}}));

const Probe=()=>{const s=useSettings();return <div>
  <output data-testid="reviews">{JSON.stringify(s.autoCloseReviews)}</output>
  <button onClick={()=>void s.refresh()}>reload</button>
</div>;};

beforeEach(()=>{
  vi.clearAllMocks();localStorage.clear();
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
