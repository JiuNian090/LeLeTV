/**
 * Worker 的 /img 海报代理。
 *
 * 这段逻辑跑在 Cloudflare 上，本地只能验行为：命中缓存不再回源、非图片路径一律 404、
 * 响应带长缓存头。用 stub 掉 fetch / caches 直接驱动 Worker 的 fetch 入口。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

const fetched: string[] = [];
const cacheStore = new Map<string, Response>();

const globals = globalThis as unknown as Record<string, unknown>;
globals.caches = {
  default: {
    match: async (key: Request): Promise<Response | undefined> => cacheStore.get(key.url)?.clone(),
    put: async (key: Request, response: Response): Promise<void> => {
      cacheStore.set(key.url, response);
    },
    delete: async (): Promise<boolean> => true
  }
};
globals.fetch = async (input: RequestInfo | URL): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  fetched.push(url);
  return new Response(new Uint8Array([1, 2, 3]), {
    status: 200,
    headers: { 'Content-Type': 'image/jpeg', 'Set-Cookie': 'x=1' }
  });
};

const worker = await import('../../workers/tmdb-worker.js');
const entry = worker.default as {
  fetch: (request: Request, env: unknown, ctx: { waitUntil: (p: Promise<unknown>) => void }) => Promise<Response>;
};

const ctx = { waitUntil: (): void => undefined };

function imgRequest(path: string): Request {
  return new Request('https://proxy.example.com' + path);
}

test('合法尺寸段走 TMDB 图床并返回长缓存头', async () => {
  fetched.length = 0;
  const res = await entry.fetch(imgRequest('/img/w342/abcdef.jpg'), {}, ctx);
  assert.equal(res.status, 200);
  assert.deepEqual(fetched, ['https://image.tmdb.org/t/p/w342/abcdef.jpg']);
  assert.equal(res.headers.get('Cache-Control'), 'public, max-age=2592000, immutable');
  assert.equal(res.headers.get('Set-Cookie'), null, '上游 cookie 不应透传');
});

test('同一张图第二次直接从边缘缓存返回，不再回源', async () => {
  fetched.length = 0;
  await entry.fetch(imgRequest('/img/w342/cached.jpg'), {}, ctx);
  await entry.fetch(imgRequest('/img/w342/cached.jpg'), {}, ctx);
  assert.equal(fetched.length, 1);
});

test('非图片形状的路径一律 404，且不回源', async () => {
  fetched.length = 0;
  for (const bad of ['/img/w342/%2e%2e%2fsecret.jpg', '/img/w342/a.b.php', '/img/huge/x.jpg', '/img/w342/']) {
    const res = await entry.fetch(imgRequest(bad), {}, ctx);
    assert.equal(res.status, 404, bad);
  }
  assert.deepEqual(fetched, []);
});

test('非 GET/HEAD 方法被拒绝', async () => {
  const res = await entry.fetch(new Request('https://proxy.example.com/img/w342/a.jpg', { method: 'POST' }), {}, ctx);
  assert.equal(res.status, 405);
});
