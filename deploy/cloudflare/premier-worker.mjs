const SUPABASE_ORIGIN = 'https://hvqlkapynjfjikqithvd.supabase.co';
const PHOTO_UPLOAD = /^\/_website-photo\/upload\/([0-9a-f-]{36}\/[a-zA-Z0-9]+\/[0-9a-f-]{36}\.(?:jpg|png|webp))$/;
const PHOTO_HEADERS = ['apikey', 'authorization', 'content-type', 'cache-control', 'x-upsert', 'x-client-info'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/_website-photo/')) return env.ASSETS.fetch(request);

    const upload = PHOTO_UPLOAD.exec(url.pathname);
    const path = url.pathname === '/_website-photo/save'
      ? '/rest/v1/rpc/branch_website_photo_save_one'
      : upload && '/storage/v1/object/branch-website-photos/' + upload[1];

    if (!path || url.search) return new Response(null, { status: 404 });
    if (request.method !== 'POST') {
      return new Response(null, { status: 405, headers: { allow: 'POST' } });
    }
    if (!request.headers.get('authorization') || !request.headers.get('apikey')) {
      return new Response(null, { status: 401 });
    }
    if (request.headers.get('origin') !== url.origin) return new Response(null, { status: 403 });

    const headers = new Headers();
    for (const name of PHOTO_HEADERS) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    const upstream = await fetch(SUPABASE_ORIGIN + path, {
      method: 'POST',
      headers,
      body: request.body,
      redirect: 'error',
      cache: 'no-store',
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        'content-type': upstream.headers.get('content-type') || 'application/json',
        'cache-control': 'no-store',
      },
    });
  },
};
