import { describe, expect, it, vi } from 'vitest';

const mocks=vi.hoisted(()=>({from:vi.fn(),rpc:vi.fn()}));
vi.mock('@/api',()=>({supabase:{from:mocks.from}}));
vi.mock('@/api/rpc',()=>({rpc:mocks.rpc}));

import { seedComprehensiveDemoData } from '@/lib/comprehensiveDemoSeeder';
import { admin } from '@/api/domains/admin';

describe('legacy comprehensive demo seeding is suspended',()=>{
 it('returns a refusal before any browser data access or progress callback',async()=>{
  const progress=vi.fn();
  expect(await seedComprehensiveDemoData('synthetic-branch',progress)).toEqual({success:false,message:'DEMO_SEED_REQUIRES_ISOLATION'});
  expect(mocks.from).not.toHaveBeenCalled();
  expect(progress).not.toHaveBeenCalled();
 });
 it('refuses the legacy admin RPC locally',async()=>{
  expect(await admin.seedAllDemoData({p_branch_id:'synthetic-branch'})).toMatchObject({data:null,error:{code:'DEMO_SEED_REQUIRES_ISOLATION'}});
  expect(mocks.rpc).not.toHaveBeenCalled();
 });
});
