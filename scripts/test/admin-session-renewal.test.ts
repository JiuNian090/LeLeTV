/**
 * 管理员会话续签（v4.4.2 回归）：
 *  - /invite/verify 管理员分支下发滚动 admin_token；
 *  - 管理员心跳（devices 表无记录）用 Bearer admin_token 换取新的 proxy_token；
 *  - 过期/旧的静态 token 不能续签（返回 updated:false，由前端引导重新登录）；
 *  - 登录拿到的 admin_token 可直接用于 /invite/generate（修复邀请码管理面板 401 回归）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';

const worker = await import('../../workers/tmdb-worker.js');
const entry = worker.default as {
  fetch: (request: Request, env: unknown, ctx: { waitUntil: (p: Promise<unknown>) => void }) => Promise<Response>;
};

const HIDDENKEY = 'hidden-test-key';
const ADMINUSER = 'owner';
const ADMINKEY = 'admin-secret-1';
const TTL = 7 * 24 * 60 * 60 * 1000;

const sha256hex = (s: string): string => createHash('sha256').update(s).digest('hex');
const bucketToken = (offsetBuckets: number): string => {
  const bucket = Math.floor(Date.now() / TTL) - offsetBuckets;
  return sha256hex(ADMINKEY + '::' + ADMINUSER + '::' + bucket);
};

/** 极简 D1 桩：只认识 devices 的存在性判断，其余查询一律返回空 */
function makeDb(devices: Set<string>) {
  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) {
          args = a;
          return stmt;
        },
        async first(): Promise<{ id: number } | null> {
          if (sql.includes('FROM devices') && devices.has(String(args[0]))) return { id: 1 };
          return null;
        },
        async run(): Promise<{ meta: { changes: number } }> {
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };
}

const ctx = { waitUntil: (): void => undefined };
const devices = new Set<string>();
const env = { HIDDENKEY, ADMINUSER, ADMINKEY, INVITE_DB: makeDb(devices) };

async function call(path: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await entry.fetch(new Request('https://leletv.example.com' + path, init), env, ctx);
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    /* 忽略非 JSON 响应 */
  }
  return { status: res.status, body };
}

function heartbeat(deviceId: string, token?: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token !== undefined) headers.Authorization = 'Bearer ' + token;
  return call('/invite/heartbeat', {
    method: 'POST',
    headers,
    body: JSON.stringify({ device_fingerprint: deviceId }),
  });
}

test('管理员登录响应带滚动 admin_token，且它能通过管理接口鉴权', async () => {
  const res = await call('/invite/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
    body: JSON.stringify({ code: ADMINKEY, device_name: ADMINUSER, device_fingerprint: 'd_admin_device' }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.is_admin, true);
  assert.equal(res.body.admin_token, bucketToken(0), '应为当前滚动桶的哈希，不再是常量哈希');
  assert.match(String(res.body.proxy_token), /^v1\./);
  assert.equal(devices.has('d_admin_device'), false, '管理员登录不写 devices 表');

  const gen = await call('/invite/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + String(res.body.admin_token) },
    body: JSON.stringify({ remark: 'test' }),
  });
  assert.equal(gen.status, 200, '邀请码管理面板用登录响应的 admin_token 应能调通');
  assert.ok(String(gen.body.code || '').length > 0);
});

test('管理员心跳（无设备记录）带 admin_token → updated:true 并续签 proxy_token/admin_token', async () => {
  const before = Date.now();
  const res = await heartbeat('d_admin_new', bucketToken(0));
  assert.equal(res.status, 200);
  assert.equal(res.body.updated, true);
  assert.equal(res.body.is_admin, true);
  assert.equal(res.body.admin_token, bucketToken(0));
  assert.match(String(res.body.proxy_token), /^v1\./);
  assert.ok(Number(res.body.proxy_token_exp) >= before + TTL - 1000);
  // 代理令牌签名必须能被 Pages Functions 的同一把 key 验证
  const parts = String(res.body.proxy_token).split('.');
  assert.equal(parts.length, 4);
  const keyBytes = Buffer.from(sha256hex('leletv-proxy-token-v1:' + HIDDENKEY), 'hex');
  const expectedSig = createHmac('sha256', keyBytes).update(parts.slice(0, 3).join('.')).digest('hex');
  assert.equal(parts[3], expectedSig);
  assert.equal(Buffer.from(parts[2].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(), 'd_admin_new');
});

test('管理员心跳带上一个桶的宽限令牌仍可续签', async () => {
  const res = await heartbeat('d_admin_grace', bucketToken(1));
  assert.equal(res.body.updated, true);
  assert.equal(res.body.is_admin, true);
});

test('管理员心跳带过期令牌 / 旧静态 token → updated:false（不续签、不发代理令牌）', async () => {
  for (const [label, token] of [
    ['过期两个桶', bucketToken(2)],
    ['旧常量哈希', sha256hex(ADMINKEY + '::' + ADMINUSER)],
    ['乱写', 'deadbeef'],
  ] as Array<[string, string]>) {
    const res = await heartbeat('d_admin_stale', token);
    assert.equal(res.body.updated, false, label);
    assert.equal(res.body.proxy_token, undefined, label);
    assert.equal(res.body.is_admin, undefined, label);
  }
});

test('未带管理员令牌的心跳仍返回 updated:false（设备被移除的既有流程不变）', async () => {
  const res = await heartbeat('d_someone');
  assert.equal(res.body.updated, false);
  assert.equal(res.body.proxy_token, undefined);
});

test('在册设备的普通心跳仍发 proxy_token，且不泄露 admin_token', async () => {
  devices.add('d_normal');
  const res = await heartbeat('d_normal', bucketToken(0));
  assert.equal(res.body.updated, true);
  assert.match(String(res.body.proxy_token), /^v1\./);
  assert.equal(res.body.is_admin, undefined);
  assert.equal(res.body.admin_token, undefined);
});
