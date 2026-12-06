/**
 * 首页海报卡片的懒加载行为。
 *
 * 背景：首页一次渲染 20+ 张封面，全部直连 image.tmdb.org；跨境线路上这些请求会和
 * 首屏 CSS/JS 抢带宽。约定是「卡片进入视口才写 --poster」，没进视口前不发请求。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import './dom-stub';

const globals = globalThis as unknown as Record<string, unknown>;

/** 卡片上的 --poster 取值（空字符串表示还没开始下载） */
function posterVar(card: unknown): string {
  const el = card as { style: { getPropertyValue: (key: string) => string } };
  return el.style.getPropertyValue('--poster');
}

const POSTER = 'https://image.tmdb.org/t/p/w342/abc.jpg';

test('没有 IntersectionObserver 时海报立即下发（降级路径）', async () => {
  delete globals.IntersectionObserver;
  const { HomeShelves } = await import('../../src/pages/home/shelves');
  const card = HomeShelves.posterCard({ action: 'tmdb-search-video', title: '沙丘', img: POSTER });
  assert.equal(posterVar(card), 'url("' + POSTER + '")');
});

test('有 IntersectionObserver 时进入视口才下发海报', async () => {
  interface FakeEntry {
    target: unknown;
    isIntersecting: boolean;
  }
  type FakeCallback = (entries: FakeEntry[]) => void;

  // 用对象持有回调：直接写 `let callback` 会被 TS 的控制流分析收窄成 never
  const fake: { callback: FakeCallback | null } = { callback: null };
  const observed: unknown[] = [];

  class FakeObserver {
    constructor(cb: FakeCallback) {
      fake.callback = cb;
    }

    observe(target: unknown): void {
      observed.push(target);
    }

    unobserve(): void { /* 只关心「是否被观察过」 */ }

    disconnect(): void { /* noop */ }
  }

  globals.IntersectionObserver = FakeObserver;
  const { HomeShelves } = await import('../../src/pages/home/shelves');
  const card = HomeShelves.posterCard({ action: 'tmdb-search-video', title: '沙丘', img: POSTER });

  // 渲染时只登记观察，不发请求
  assert.equal(posterVar(card), '');
  assert.ok(observed.includes(card), '卡片应被 IntersectionObserver 观察');

  // 进入视口后写入 --poster
  assert.ok(fake.callback, '应注册 IntersectionObserver 回调');
  const fire = fake.callback as FakeCallback;
  fire([{ target: card, isIntersecting: true }]);
  assert.equal(posterVar(card), 'url("' + POSTER + '")');
});
