import { createBoundedServiceFetch } from './boundedServiceFetch';
import { createClient } from '@supabase/supabase-js';
import { createPostgrestDedupingFetch } from './postgrestDedupingFetch';
import { websitePhotoRequestUrl } from './websitePhotoRequest';
import { employeePreviewAllowsRequest, employeePreviewBlockedResponse } from './employeePreviewTransport';

const supabaseUrl =
  (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ||
  'https://placeholder-project.supabase.co';
const supabaseAnonKey =
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ||
  'placeholder-anon-key-for-build';

const normalFetch = createPostgrestDedupingFetch(createBoundedServiceFetch((input, init) => {
  // Recheck at the actual network boundary (including read retries).
  if (!employeePreviewAllowsRequest(input, init, supabaseUrl)) return Promise.resolve(employeePreviewBlockedResponse());
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const photoUrl = websitePhotoRequestUrl(input, init, origin);
  return globalThis.fetch(photoUrl ?? input, init);
}));
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
  global: {
    // Check before deduping as well: a blocked request must not reuse an old
    // administrator GET that happened to be in flight before preview entry.
    fetch: (input, init) => employeePreviewAllowsRequest(input, init, supabaseUrl)
      ? normalFetch(input, init) : Promise.resolve(employeePreviewBlockedResponse()),
  },
});

