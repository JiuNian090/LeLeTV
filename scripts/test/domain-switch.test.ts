/**
 * 换域清理接口（step 1）：
 *   clearSearchCaches / reloadSearchHistory / refreshScopedSources / applyThemeForDomain
 *   + leletv:domainchange 事件
 *
 * 这些接口的共同职责是「换完数据域后把内存与 DOM 里的旧域痕迹换成新域的」，
 * 因此每个用例都按「正常域 → 私密域 → 正常域」跑一遍，断言两个方向都能换回来。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerElement } from './dom-stub';
// theme.ts 是 IIFE 脚本（没有 ESM 导出），只能靠副作用 import 让它在桩上跑起来，
// 能力通过 window.LeLeThemeSystem 暴露——和设置页加载它的方式一致
import '../../src/services/theme';

// 先生成正常域的存档，再加载模块：sources/config.ts 的模块级快照读的就是这一刻的值
localStorage.setItem('hiddenContentMode', 'false');
localStorage.setItem('customAPIs', JSON.stringify([
  { name: '正常自定义', url: 'https://normal.example/api.php/provide/vod/' },
]));

const state = await import('../../src/core/state');
const search = await import('../../src/services/search');
const history = await import('../../src/services/search-history');
const sources = await import('../../src/services/sources/config');

function setDomain(hidden: boolean): void {
  localStorage.setItem('hiddenContentMode', hidden ? 'true' : 'false');
}

test('dispatchDomainChange 广播 leletv:domainchange 并带上当前域', () => {
  const seen: boolean[] = [];
  const off = state.onDomainChange(detail => { seen.push(detail.hidden); });

  setDomain(false);
  state.dispatchDomainChange();
  setDomain(true);
  state.dispatchDomainChange();
  off();
  state.dispatchDomainChange();

  assert.deepEqual(seen, [false, true]);
  setDomain(false);
});

test('clearSearchCaches 让换域后的同名搜索重新发请求（不再命中旧域缓存）', async () => {
  state.extendAPISites({
    demo: { api: 'https://demo.example/api.php/provide/vod/', name: '演示源' },
  });

  const payloads = [
    { list: [{ vod_id: 1, vod_name: '正常域结果', type_name: '剧' }], pagecount: 1 },
    { list: [{ vod_id: 2, vod_name: '私密域结果', type_name: '剧' }], pagecount: 1 },
  ];
  let calls = 0;
  const fakeFetch = async () => {
    const body = payloads[Math.min(calls, payloads.length - 1)];
    calls += 1;
    return { ok: true, status: 200, json: async () => body };
  };
  const originalFetch = globalThis.fetch;
  (globalThis as unknown as Record<string, unknown>).fetch = fakeFetch;

  try {
    const first = await search.searchByAPIAndKeyWord('demo', '关键词');
    assert.equal(calls, 1);
    assert.equal(String(first[0].vod_name), '正常域结果');

    // 同一域再搜一次走缓存，不重复请求
    await search.searchByAPIAndKeyWord('demo', '关键词');
    assert.equal(calls, 1);

    setDomain(true);
    search.clearSearchCaches();
    const second = await search.searchByAPIAndKeyWord('demo', '关键词');
    assert.equal(calls, 2);
    assert.equal(String(second[0].vod_name), '私密域结果');
  } finally {
    (globalThis as unknown as Record<string, unknown>).fetch = originalFetch;
    setDomain(false);
  }
});

test('reloadSearchHistory 收起下拉并按当前域重建两份列表', () => {
  const dropdown = registerElement('searchHistoryDropdown');
  const mobile = registerElement('mobileSearchHistoryList');

  localStorage.setItem('videoSearchHistory', JSON.stringify([{ text: '正常域关键词', timestamp: 1 }]));
  localStorage.setItem('hidden::videoSearchHistory', JSON.stringify([{ text: '私密域关键词', timestamp: 2 }]));

  setDomain(false);
  history.reloadSearchHistory();
  assert.match(dropdown.innerHTML, /正常域关键词/);
  assert.doesNotMatch(dropdown.innerHTML, /私密域关键词/);
  assert.ok(dropdown.classList.contains('hidden'), '旧域的下拉必须先收起');
  assert.match(mobile.innerHTML, /正常域关键词/);

  setDomain(true);
  history.reloadSearchHistory();
  assert.match(dropdown.innerHTML, /私密域关键词/);
  assert.doesNotMatch(dropdown.innerHTML, /正常域关键词/);
  assert.match(mobile.innerHTML, /私密域关键词/);

  // 新域没有记录时留下空态，不能把旧域的历史留在屏上
  localStorage.removeItem('hidden::videoSearchHistory');
  history.reloadSearchHistory();
  assert.doesNotMatch(dropdown.innerHTML, /正常域关键词/);
  assert.match(mobile.innerHTML, /暂无搜索记录/);

  setDomain(false);
});

test('refreshScopedSources 按域重读自定义源与已选源', () => {
  // 版本对齐，且今天刚刷新过：只做「读回当前域的存档」，不会覆盖成默认源
  localStorage.setItem('dataSourceLogicVersion', 'v2');
  localStorage.setItem('lastRefreshTime', String(Date.now()));
  localStorage.setItem('hasUserSelectedAPIs', 'true');
  localStorage.setItem('selectedAPIs', JSON.stringify(['demo']));
  localStorage.setItem('hidden::selectedAPIs', JSON.stringify(['hiddenA']));
  localStorage.setItem('hidden::customAPIs', JSON.stringify([
    { name: '私密自定义', url: 'https://hidden.example/api.php/provide/vod/' },
  ]));

  const win = window as unknown as { customAPIs?: { name: string }[] };

  setDomain(true);
  sources.refreshScopedSources();
  assert.deepEqual(state.getSelectedAPIs(), ['hiddenA']);
  assert.deepEqual(state.getCustomAPIs().map(entry => entry.name), ['私密自定义']);
  assert.deepEqual((win.customAPIs || []).map(entry => entry.name), ['私密自定义']);

  setDomain(false);
  sources.refreshScopedSources();
  assert.deepEqual(state.getSelectedAPIs(), ['demo']);
  assert.deepEqual(state.getCustomAPIs().map(entry => entry.name), ['正常自定义']);
  assert.deepEqual((win.customAPIs || []).map(entry => entry.name), ['正常自定义']);
});

test('applyThemeForDomain 按域重放配色，存档为空时回到 css 默认', () => {
  const system = (window as unknown as {
    LeLeThemeSystem: { render: () => void; applyThemeForDomain: () => void };
  }).LeLeThemeSystem;
  assert.equal(typeof system.applyThemeForDomain, 'function');

  const style = document.documentElement.style;
  localStorage.setItem('leletv_theme_normal', JSON.stringify({ key: 'neon', hex: '#ec4899' }));
  localStorage.setItem('leletv_theme_hidden', JSON.stringify({ key: 'custom', hex: '#aa7a4f' }));

  setDomain(false);
  document.documentElement.removeAttribute('data-hidden-mode');
  system.applyThemeForDomain();
  const normalPrimary = style.getPropertyValue('--color-primary');
  assert.equal(normalPrimary.toLowerCase(), '#ec4899');

  setDomain(true);
  document.documentElement.setAttribute('data-hidden-mode', '');
  system.applyThemeForDomain();
  const hiddenPrimary = style.getPropertyValue('--color-primary');
  assert.equal(hiddenPrimary.toLowerCase(), '#aa7a4f');
  assert.notEqual(hiddenPrimary, normalPrimary);

  // 私密域没存过配色：清掉行内覆盖，让 css 的 data-hidden-mode 规则接管
  localStorage.removeItem('leletv_theme_hidden');
  system.applyThemeForDomain();
  assert.equal(style.getPropertyValue('--color-primary'), '');

  document.documentElement.removeAttribute('data-hidden-mode');
  setDomain(false);
  localStorage.removeItem('leletv_theme_normal');
  system.applyThemeForDomain();
});
