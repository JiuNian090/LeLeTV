/**
 * 代理鉴权失效的统一处理（v4.4.2 回归）：
 *  - /proxy 返回 401 → checkProxyResponse 通知 INVITE_AUTH 做会话过期处理（并发 3 秒内只提示一次）；
 *  - 令牌过期且等 2 秒心跳没续上 → 同样按会话过期处理，不再静默返回空结果；
 *  - 本地预览模式 / 没有登录记录时不误报。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import './dom-stub';

const http = await import('../../src/core/http');

interface AuthStub {
  handleSessionExpired?: (kind?: string) => void;
  isLocalMode?: () => boolean;
  ensureHeartbeat?: () => void;
}

const w = window as unknown as { INVITE_AUTH?: AuthStub };
const AUTH_KEY = 'leletv_invite_auth';

test('checkProxyResponse：401 触发一次会话过期处理，并发只提示一次，200 不触发', () => {
  const calls: Array<string | undefined> = [];
  w.INVITE_AUTH = { handleSessionExpired: (kind) => calls.push(kind) };

  const r401 = http.checkProxyResponse(new Response('unauthorized', { status: 401 }));
  assert.equal(r401.status, 401, '响应应原样返回给调用方');
  http.checkProxyResponse(new Response('unauthorized', { status: 401 }));
  assert.deepEqual(calls, ['proxy'], '同一时刻多个 401 只提示一次');

  const r200 = http.checkProxyResponse(new Response('ok', { status: 200 }));
  assert.equal(r200.status, 200);
  assert.equal(calls.length, 1);
});

test('令牌过期且心跳续不上：等 2 秒后按会话过期处理', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() + 60_000 });
  const calls: string[] = [];
  let beats = 0;
  w.INVITE_AUTH = {
    handleSessionExpired: (kind) => calls.push(String(kind)),
    ensureHeartbeat: () => { beats++; },
    isLocalMode: () => false,
  };
  localStorage.setItem(AUTH_KEY, JSON.stringify({ proxy_token: 'v1.old', proxy_token_exp: Date.now() - 1 }));

  const pending = http.getProxyToken();
  await Promise.resolve();
  t.mock.timers.tick(1500);
  await Promise.resolve();
  assert.deepEqual(calls, [], '未到 2 秒应还在等心跳续签');
  t.mock.timers.tick(700);
  const token = await pending;

  assert.equal(token, null);
  assert.equal(beats, 1, '只应触发一次心跳');
  assert.deepEqual(calls, ['proxy']);

  t.mock.timers.reset();
  localStorage.clear();
});

test('本地预览模式 / 没有登录记录时不误报会话过期', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() + 120_000 });
  const calls: string[] = [];
  let localMode = true;
  w.INVITE_AUTH = {
    handleSessionExpired: (kind) => calls.push(String(kind)),
    ensureHeartbeat: () => undefined,
    isLocalMode: () => localMode,
  };

  // 情况 A：本地预览 + 过期令牌 → 不提示
  localStorage.setItem(AUTH_KEY, JSON.stringify({ proxy_token: 'v1.old', proxy_token_exp: Date.now() - 1 }));
  let pending = http.getProxyToken();
  await Promise.resolve();
  t.mock.timers.tick(2200);
  assert.equal(await pending, null);
  assert.deepEqual(calls, [], '本地预览不应弹登录框');

  // 情况 B：非本地模式但没有登录记录 → 不提示
  localMode = false;
  localStorage.removeItem(AUTH_KEY);
  pending = http.getProxyToken();
  await Promise.resolve();
  t.mock.timers.tick(2200);
  assert.equal(await pending, null);
  assert.deepEqual(calls, [], '没有登录记录就不算会话过期');

  t.mock.timers.reset();
  localStorage.clear();
});
