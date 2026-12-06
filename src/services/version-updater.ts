interface ChangelogEntry {
  version: string;
  date: string;
  content: string;
}

interface VersionWindow extends Window {
  __LELETV_VERSION__?: string;
  INVITE_AUTH?: { isVerified?: () => boolean };
  LELETV_DISCLAIMER?: { pending?: boolean; handled?: boolean };
  checkLeLeTVUpdate?: () => void;
}

declare function parseChangelogMarkdown(md: string): ChangelogEntry[];

const versionWindow = window as VersionWindow;

const LAST_VERSION_KEY = 'leletv_last_version';
const UPDATING_KEY = 'leletv_updating';
/** 更新锁的有效期：超过这个时间视为上一次更新中途退出，允许重试 */
const UPDATING_LOCK_MS = 15000;

var hasNewVersion = false;
var latestChangelogVersion: string | null = null;

function formatDisplayVersion(rawVersion: string | null | undefined): string {
  if (!rawVersion || rawVersion === '0') return '';
  if (rawVersion.startsWith('{{')) return '';
  if (rawVersion.startsWith('v')) return rawVersion;
  return `v${rawVersion}`;
}

/** 解析 v4.2.0 / 4.2.0 / 遗留时间戳 202509291200 → 数字段 */
function parseVersionParts(version: string | null | undefined): number[] | null {
  if (!version) return null;
  var match = /^v?(\d+(?:\.\d+)*)$/.exec(String(version).trim());
  if (!match) return null;
  var parts = match[1].split('.').map(Number);
  if (!parts.length || parts.some(function (n) { return !isFinite(n); })) return null;
  return parts;
}

/**
 * 比较两个版本号：>0 表示 a 更新，<0 表示 a 更旧，0 表示相同，null 表示无法比较。
 * 遗留版本号是单段纯数字时间戳（YYYYMMDDHHmm）；从时间戳迁到 vX.Y.Z 时，语义版本视为更新。
 */
function compareVersions(a: string, b: string): number | null {
  var pa = parseVersionParts(a);
  var pb = parseVersionParts(b);
  if (!pa || !pb) return null;

  // 单段纯数字是遗留时间戳（YYYYMMDDHHmm）：语义版本 a 对遗留 b 视为更新，反之视为更旧
  if (pa.length > 1 && pb.length === 1) return 1;
  if (pa.length === 1 && pb.length > 1) return -1;

  var len = Math.max(pa.length, pb.length);
  for (var i = 0; i < len; i++) {
    var x = pa[i] || 0;
    var y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/**
 * 只有服务器版本确实比本地记录更新时才提示。
 * 版本回退（如本地 v4.2.0、服务器仍返回 v4.0.7）或无法比较时不打扰，
 * 避免把本地记录写回旧值，造成「升级 → 回退 → 再升级」来回弹窗。
 */
function isNewerVersion(latest: string, last: string | null): boolean {
  if (!last || latest === last) return false;
  var cmp = compareVersions(latest, last);
  return cmp !== null && cmp > 0;
}

async function clearAllCaches(): Promise<void> {
  if ('caches' in window) {
    try {
      const cacheNames = await caches.keys();
      await Promise.all(cacheNames.map(name => caches.delete(name)));
    } catch (e) {}
  }
}

async function unregisterServiceWorker(): Promise<void> {
  if ('serviceWorker' in navigator) {
    try {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map(reg => reg.unregister()));
    } catch (e) {}
  }
}

async function sendClearCacheMessage(): Promise<boolean> {
  const controller = 'serviceWorker' in navigator ? navigator.serviceWorker.controller : null;
  if (controller) {
    const registration = navigator.serviceWorker;
    return new Promise(resolve => {
      const timeout = setTimeout(() => resolve(false), 3000);
      const handler = (event: MessageEvent) => {
        if (event.data && event.data.type === 'CACHES_CLEARED') {
          clearTimeout(timeout);
          registration.removeEventListener('message', handler);
          resolve(true);
        }
      };
      registration.addEventListener('message', handler);
      controller.postMessage({ type: 'CLEAR_ALL_CACHES' });
    });
  }
  return false;
}

/**
 * 判断是否真的有另一个更新流程正在进行。
 * 旧版本把锁写成永久的 'true'，若更新途中关闭页面就会永久卡住；
 * 这里把 'true' 和过期时间戳都视为失效，允许重新发起更新。
 */
function isUpdatingLocked(): boolean {
  try {
    var raw = localStorage.getItem(UPDATING_KEY);
    if (!raw) return false;
    if (raw === 'true') {
      localStorage.removeItem(UPDATING_KEY);
      return false;
    }
    var startedAt = Number(raw);
    if (!isFinite(startedAt) || Date.now() - startedAt > UPDATING_LOCK_MS) {
      localStorage.removeItem(UPDATING_KEY);
      return false;
    }
    return true;
  } catch (e) {
    return false;
  }
}

async function performUpdate(): Promise<boolean> {
  if (isUpdatingLocked()) return false;

  try {
    // 存时间戳而不是 'true'，页面中途被关掉时锁会自动过期
    localStorage.setItem(UPDATING_KEY, String(Date.now()));
  } catch (e) { /* 隐私模式等场景下写不进去，不影响后续流程 */ }

  updateFooterBtn('正在更新');

  if (latestChangelogVersion) {
    try {
      localStorage.setItem(LAST_VERSION_KEY, latestChangelogVersion);
    } catch (e) { /* 同上 */ }
  }

  await sendClearCacheMessage();
  await clearAllCaches();
  await unregisterServiceWorker();

  setTimeout(() => {
    try {
      localStorage.removeItem(UPDATING_KEY);
    } catch (e) { /* 同上 */ }
    window.location.href = '/?_=' + Date.now();
  }, 800);

  return true;
}

function updateFooterBtn(text: string): void {
  const btn = document.getElementById('checkUpdateBtn');
  if (!btn) return;
  btn.textContent = text;
  btn.classList.toggle('is-update', text === '立即更新');
}

function setStatusDot(color: string): void {
  var dot = document.getElementById('statusDot');
  if (!dot) return;
  dot.className = 'v2-ver-dot is-' + color;
}

/** 从 VERSION.txt 获取最新版本号 */
async function getChangelogVersion(): Promise<string | null> {
  try {
    // 带时间戳绕过浏览器 / 中间层对旧 VERSION.txt 的缓存；
    // 否则设备可能一直拿到旧版本号，与本地记录形成“版本倒挂”
    var resp = await fetch('/VERSION.txt?_=' + Date.now(), { cache: 'no-store' });
    if (!resp.ok) return null;
    var text = await resp.text();
    var rawVersion = text.trim();
    if (!rawVersion) return null;
    return formatDisplayVersion(rawVersion);
  } catch (e) {
    return null;
  }
}

/** 核心：对比 VERSION.txt 版本与 localStorage 记录 */
async function checkForUpdates(): Promise<boolean> {
  var changelogVersion = await getChangelogVersion();
  if (!changelogVersion) {
    updateFooterBtn('检查失败');
    setStatusDot('red');
    return false;
  }

  latestChangelogVersion = changelogVersion;
  var lastVersion = localStorage.getItem(LAST_VERSION_KEY);

  if (!lastVersion) {
    localStorage.setItem(LAST_VERSION_KEY, changelogVersion);
    hasNewVersion = false;
    updateFooterBtn('已是最新');
    setStatusDot('green');
    return false;
  }

  if (isNewerVersion(changelogVersion, lastVersion)) {
    hasNewVersion = true;
    updateFooterBtn('立即更新');
    setStatusDot('red');
    return true;
  }

  hasNewVersion = false;
  updateFooterBtn('已是最新');
  setStatusDot('green');
  return false;
}

function initFooterBtn(): void {
  var displayEl = document.getElementById('footerVersionDisplay');
  if (!displayEl) return;

  var versionSpan = document.createElement('span');
  versionSpan.id = 'footerVersionText';
  versionSpan.className = 'v2-ver';
  var storedVersion = localStorage.getItem(LAST_VERSION_KEY);
  if (storedVersion) {
    versionSpan.textContent = storedVersion;
  } else {
    var versionText = formatDisplayVersion(versionWindow.__LELETV_VERSION__);
    if (versionText) {
      versionSpan.textContent = versionText;
    }
  }
  displayEl.appendChild(versionSpan);

  var btn = document.createElement('button');
  btn.id = 'checkUpdateBtn';
  btn.type = 'button';
  btn.className = 'v2-ver-btn';
  btn.textContent = '检测中';
  displayEl.appendChild(btn);

  var dot = document.createElement('span');
  dot.id = 'statusDot';
  dot.className = 'v2-ver-dot is-red';
  displayEl.appendChild(dot);

  btn.addEventListener('click', function() {
    if (hasNewVersion) {
      performUpdate();
    } else {
      btn.textContent = '检测中';
      checkForUpdates().then(function(found) {
        if (found) performUpdate();
      });
    }
  });

  checkForUpdates();
}

function setupSwUpdateListener(): void {
  if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
    navigator.serviceWorker.addEventListener('message', function(event) {
      if (event.data && event.data.type === 'SW_UPDATED' && !hasNewVersion) {
        hasNewVersion = true;
        updateFooterBtn('立即更新');
        setStatusDot('red');
      }
    });
  }
}

versionWindow.checkLeLeTVUpdate = function() {
  updateFooterBtn('检测中');
  checkForUpdates().then(function(found) {
    if (found) performUpdate();
  });
};

document.addEventListener('DOMContentLoaded', function() {
  initFooterBtn();
  setupSwUpdateListener();
});

/* ==================== 版本更新弹窗 ==================== */

var _updateModalBound = false;

/** 拉取并解析 CHANGELOG.md（复用 app-routing.js 的解析器，同一 bundle 内） */
async function fetchChangelogEntries(): Promise<ChangelogEntry[]> {
  try {
    var resp = await fetch('/CHANGELOG.md', { cache: 'no-store' });
    if (!resp.ok) return [];
    var md = await resp.text();
    if (typeof parseChangelogMarkdown !== 'function') return [];
    return parseChangelogMarkdown(md) || [];
  } catch (e) {
    return [];
  }
}

/**
 * 取「当前版本 → 新版本」之间的所有条目：CHANGELOG 为新→旧排列，
 * 因此返回的列表天然是新版本在第一个。
 * 边界取上次进站记录的版本号，命中的那条本身不列出（其内容用户已见过）。
 */
function pickNewEntries(entries: ChangelogEntry[], lastVersion: string | null): ChangelogEntry[] {
  if (!entries || !entries.length) return [];

  if (lastVersion) {
    // ① 常规：localStorage 记录的是版本号（如 v3.4.0），命中即返回它之前的全部条目
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].version === lastVersion) return entries.slice(0, i);
    }

    // ② 遗留格式兜底：早期版本号形如时间戳（YYYYMMDDHHmm），按发布日期切分
    var digits = String(lastVersion).replace(/[^0-9]/g, '');
    if (digits.length >= 8) {
      var cutoff = digits.slice(0, 4) + '-' + digits.slice(4, 6) + '-' + digits.slice(6, 8);
      var newer = entries.filter(function (e) {
        return e.date && e.date.slice(0, 10) >= cutoff;
      });
      if (newer.length && newer.length < entries.length) return newer;
    }
  }

  // ③ 兜底：边界无法识别时给出最近若干条，而不是只给一条
  return entries.slice(0, 3);
}

/** 渲染新版本日志（卡片内的版本条目） */
function renderUpdateLog(entries: ChangelogEntry[]): string {
  var html = '';
  entries.forEach(function (e) {
    html += '<div class="update-log-entry">';
    html += '<div class="update-log-head"><span class="update-log-version">' + e.version + '</span>';
    if (e.date) html += '<span class="update-log-date">' + e.date + '</span>';
    html += '</div><div class="update-log-body">' + e.content + '</div></div>';
  });
  return html;
}

/** 绑定「立即更新」按钮（只绑一次）；有更新时必须点更新进入网站，遮罩不提供关闭 */
function bindUpdateModal(): void {
  if (_updateModalBound) return;
  var modal = document.getElementById('updateModal');
  if (!modal) return;
  _updateModalBound = true;

  var btn = document.getElementById('updateModalBtn') as HTMLButtonElement | null;
  if (btn) {
    const updateBtn = btn;
    updateBtn.addEventListener('click', function () {
      if (updateBtn.disabled) return;
      updateBtn.disabled = true;
      updateBtn.textContent = '正在更新';
      performUpdate().then(function (started) {
        if (!started) {
          // 另一个标签正在更新，或旧锁刚被判定失效：恢复按钮，允许重试
          updateBtn.disabled = false;
          updateBtn.textContent = '立即更新';
        }
      }).catch(function () {
        updateBtn.disabled = false;
        updateBtn.textContent = '立即更新';
      });
    });
  }
}

/** 与 #bootSplash 的 0.32s 淡出对齐（略微留余量） */
var BOOT_SPLASH_FADE_MS = 340;

/**
 * 等启动占位（#bootSplash，z-index 9999）退场后再显示弹窗，避免卡片入场动画被盖在下面空放。
 * 这里刻意不监听 transitionend：占位淡出结束的同一刻元素就被移除（index.html 的 release，
 * FADE_MS 与 CSS 过渡同为 320ms），事件在移除竞态中经常丢失，只能退到 6s 兜底才弹窗。
 * 改为观察 DOM 状态判断退场，滞后可控（淡出开始 → 等淡出结束）。
 */
function whenBootSplashGone(cb: () => void): void {
  var fired = false;
  var fire = function () {
    if (fired) return;
    fired = true;
    cb();
  };

  // 返回 true 表示已安排回调（已退场 / 正在淡出），false 表示占位还在，需要继续等
  var check = function () {
    var splash = document.getElementById('bootSplash');
    if (!splash) { fire(); return true; }                  // 已退场并移除 = 首页已就绪
    if (splash.classList.contains('boot-splash--done')) {  // 正在淡出：等淡出结束再显示
      setTimeout(fire, BOOT_SPLASH_FADE_MS);
      return true;
    }
    return false;
  };

  if (check()) return;

  var startedAt = Date.now();
  (function poll() {
    if (fired || check()) return;
    if (Date.now() - startedAt >= 6000) { fire(); return; } // 兜底：启动引擎异常也不至于永不弹窗
    setTimeout(poll, 50);
  })();
}

/** 邀请码验证通过之前一直挂起；已登录（localStorage 有 auth）则立即回调 */
function whenAuthed(cb: () => void): void {
  if (versionWindow.INVITE_AUTH && typeof versionWindow.INVITE_AUTH.isVerified === 'function' && versionWindow.INVITE_AUTH.isVerified()) {
    cb();
    return;
  }

  var onAuthed = function () {
    document.removeEventListener('inviteVerified' as keyof DocumentEventMap, onAuthed);
    document.removeEventListener('passwordVerified' as keyof DocumentEventMap, onAuthed);
    cb();
  };
  document.addEventListener('inviteVerified' as keyof DocumentEventMap, onAuthed);
  document.addEventListener('passwordVerified' as keyof DocumentEventMap, onAuthed);
}

/**
 * 进入网站的最早时刻：邀请码验证通过 + 启动占位（#bootSplash）退场。
 * 邀请码登录优先于任何弹窗 —— 未登录时后续的隐私政策、更新弹窗都不会出现。
 */
function whenEnteringSite(cb: () => void): void {
  whenAuthed(function () { whenBootSplashGone(cb); });
}

/**
 * 更新弹窗的显示时机：进入网站（见 whenEnteringSite）之后，
 * 再等本次要确认的隐私政策点过「我已知晓」（等 disclaimerAccepted；无需确认则直接通过）
 */
function whenHomeReady(cb: () => void): void {
  var fired = false;
  var disclaimer = versionWindow.LELETV_DISCLAIMER;
  var disclaimerOk = !(disclaimer && disclaimer.pending && !disclaimer.handled);

  var maybeFire = function () {
    if (fired || !disclaimerOk) return;
    fired = true;
    document.removeEventListener('disclaimerAccepted' as keyof DocumentEventMap, onDisclaimerAccepted);
    cb();
  };
  var onDisclaimerAccepted = function () { disclaimerOk = true; maybeFire(); };

  if (!disclaimerOk) {
    document.addEventListener('disclaimerAccepted' as keyof DocumentEventMap, onDisclaimerAccepted);
  }
  whenEnteringSite(maybeFire);
}

/** 弹出更新弹窗：卡片先出现，新版本日志异步填充 */
async function showUpdateModal(newVersion: string, oldVersion: string | null): Promise<void> {
  var modal = document.getElementById('updateModal');
  if (!modal) return; // 播放页等没有弹窗的环境直接跳过

  var versionEl = document.getElementById('updateModalVersion');
  var logEl = document.getElementById('updateModalLog');

  if (versionEl) versionEl.textContent = oldVersion ? oldVersion + ' → ' + newVersion : newVersion;
  if (logEl) logEl.innerHTML = '<p>正在加载更新内容…</p>';

  bindUpdateModal();
  const modalEl = modal;
  whenHomeReady(function () { modalEl.style.display = 'flex'; });

  var entries = await fetchChangelogEntries();
  var list = pickNewEntries(entries, oldVersion);

  // 新版本恒定排第一个：CHANGELOG 尚未收录该版本时补一条占位，避免首条是次新版本
  if (newVersion && (list.length === 0 || list[0].version !== newVersion)) {
    list = [{ version: newVersion, date: '', content: '<p>详细说明见站内「关于 → 更新日志」。</p>' }].concat(list);
  }

  if (logEl) {
    logEl.innerHTML = list.length
      ? renderUpdateLog(list)
      : '<p>' + newVersion + ' 已发布，更新后可获得最新体验。</p>';
  }
}

/** 进站检测：VERSION.txt 与本地记录不一致时弹窗（首次访问不打扰） */
async function checkAndPromptUpdate(): Promise<void> {
  if (!document.getElementById('updateModal')) return; // 无弹窗的环境（如播放页）不参与检测

  var latest = await getChangelogVersion();
  if (!latest) return;

  var lastVersion = localStorage.getItem(LAST_VERSION_KEY);
  if (!isNewerVersion(latest, lastVersion)) return;

  latestChangelogVersion = latest;
  hasNewVersion = true;
  showUpdateModal(latest, lastVersion);
}

document.addEventListener('DOMContentLoaded', function() {
  checkAndPromptUpdate();
});
