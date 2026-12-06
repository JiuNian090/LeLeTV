import { isHiddenContentMode } from '../../core/config';
import type { ApiSite } from '../../core/config';
import { getPrivacyTokenSync } from '../privacy';
import { setRemoteDefaultKeys } from '../../core/state';

/**
 * 远端数据源同步
 *
 * 把 Worker（GET /api-sites、GET /api-sites/hidden）里配置的采集源合并进 API_SITES
 * （src/core/state.ts）。前端已不再硬编码内置源，来源为 Worker 缓存 / 导入源 / Worker 最新。
 *
 * 几个刻意的设计：
 *   - 启动时先同步套用上次成功拉取的本地缓存，不让首屏等网络；随后后台拉最新，列表有变化才刷新复选框。
 *   - 合并是字段级的：远端只覆盖它明确提供的字段。detail 为空串表示「明确清空」，
 *     而不是「没填」——否则远端同名覆盖内置源时会把内置的 detail 冲掉。
 *   - 私密源只在隐藏内容模式下拉取。正常访客既不会请求 /api-sites/hidden，
 *     也不会把私密源写进本地缓存。
 */

interface RemoteSourceLike {
    api?: unknown;
    name?: unknown;
    detail?: unknown;
    hidden?: unknown;
}

interface RemoteSourcesCache {
    version?: string;
    sites?: Record<string, RemoteSourceLike>;
    hiddenSites?: Record<string, RemoteSourceLike>;
    /** Worker 面板标记为默认的普通源 key，按面板顺序 */
    defaults?: unknown;
    /** 同上，私密源 */
    hiddenDefaults?: unknown;
    savedAt?: number;
}

interface RemoteSourcesResponse {
    ok?: boolean;
    version?: string;
    sites?: Record<string, RemoteSourceLike>;
    /** Worker 面板标记为默认的源 key，按面板顺序 */
    defaults?: unknown;
    error?: string;
}

interface RemoteSourcesWindow extends Window {
    __ENV__?: { TMDB_WORKER_URL?: string };
    API_SITES?: Record<string, ApiSite>;
    extendAPISites?: (sites: Record<string, ApiSite>) => void;
    applyRemoteApiSitesFromCache?: () => string[];
    syncRemoteApiSites?: () => Promise<string[]>;
}

const REMOTE_SOURCES_CACHE_KEY = 'remoteApiSitesCache';
const REMOTE_SOURCES_TIMEOUT_MS = 5000;

const remoteSourcesWindow = window as RemoteSourcesWindow;

/** Worker 基址；未配置（例如纯本地 dev）时返回空串，调用方据此跳过远端同步 */
function remoteSourcesBaseUrl(): string {
    try {
        const env = remoteSourcesWindow.__ENV__;
        return (env && env.TMDB_WORKER_URL) || '';
    } catch (e) {
        return '';
    }
}

/** 去重用的规范化 URL：只接受 http(s)，去掉末尾斜杠 */
function normalizeSourceUrl(value: unknown): string {
    if (typeof value !== 'string') return '';
    const url = value.trim();
    if (!/^https?:\/\//i.test(url)) return '';
    try {
        new URL(url);
    } catch (e) {
        return '';
    }
    return url.replace(/\/+$/, '');
}

function readRemoteSourcesCache(): RemoteSourcesCache | null {
    try {
        const raw = localStorage.getItem(REMOTE_SOURCES_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object') return null;
        return parsed as RemoteSourcesCache;
    } catch (e) {
        console.warn('远端数据源缓存解析失败:', e);
        return null;
    }
}

/** Worker 下发的默认源 key 列表：只保留非空字符串并去重，顺序即面板顺序 */
function normalizeDefaultKeys(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const keys: string[] = [];
    value.forEach((item) => {
        if (typeof item !== 'string') return;
        const key = item.trim();
        if (!key || seen.has(key)) return;
        seen.add(key);
        keys.push(key);
    });
    return keys;
}

function writeRemoteSourcesCache(
    version: unknown,
    sites: unknown,
    hiddenSites: unknown,
    defaults: unknown,
    hiddenDefaults: unknown
): void {
    try {
        localStorage.setItem(REMOTE_SOURCES_CACHE_KEY, JSON.stringify({
            version: version || '',
            sites: sites || {},
            hiddenSites: hiddenSites || {},
            defaults: Array.isArray(defaults) ? defaults : [],
            hiddenDefaults: Array.isArray(hiddenDefaults) ? hiddenDefaults : [],
            savedAt: Date.now()
        }));
    } catch (e) {
        // 存储配额满或隐私模式：只是失去离线兜底，不影响本次会话
        console.warn('远端数据源缓存写入失败:', e);
    }
}

/**
 * 字段级合并单个源条目。
 * @param {Object|undefined} builtin 内置源条目；没有则为新增
 * @param {Object} remote 远端条目
 * @returns {Object} 合并后的条目
 */
function mergeRemoteSourceEntry(builtin: ApiSite | undefined, remote: RemoteSourceLike): ApiSite {
    const merged: Partial<ApiSite> & Record<string, unknown> = {};
    if (builtin) {
        Object.assign(merged, builtin);
    }

    if (typeof remote.name === 'string' && remote.name) merged.name = remote.name;
    if (typeof remote.api === 'string' && remote.api) merged.api = remote.api;
    // 只认 true：远端普通源不该把内置私密源的 hidden 冲掉
    if (remote.hidden === true) merged.hidden = true;

    if (typeof remote.detail === 'string') {
        if (remote.detail) merged.detail = remote.detail;
        else delete merged.detail; // 空串 = 明确清空
    }

    merged.origin = 'worker';
    return merged as ApiSite;
}

/**
 * 把一批远端源合并进 API_SITES。
 * @param {Object} sites { key: { api, name, detail?, hidden? } }
 * @returns {string[]} 实际发生新增或变更的 key
 */
function applyRemoteApiSites(sites: unknown): string[] {
    if (!sites || typeof sites !== 'object') return [];
    if (typeof remoteSourcesWindow.extendAPISites !== 'function') return [];

    const existing = remoteSourcesWindow.API_SITES || {};
    const patches: Record<string, ApiSite> = {};
    const changed: string[] = [];
    const sitesObj = sites as Record<string, unknown>;

    // URL → 已有 key：导入源先到先得，Worker 源遇到同 URL 时不再重复新增
    const existingByUrl = new Map<string, string>();
    Object.keys(existing).forEach((key) => {
        const url = normalizeSourceUrl(existing[key] && existing[key].api);
        if (url && !existingByUrl.has(url)) existingByUrl.set(url, key);
    });

    Object.keys(sitesObj).forEach((key) => {
        const remote = sitesObj[key] as RemoteSourceLike;
        if (!remote || typeof remote !== 'object') return;
        // 只接受形状正确的条目，避免脏数据污染 API_SITES
        if (typeof remote.api !== 'string' || !remote.api) return;
        if (typeof remote.name !== 'string' || !remote.name) return;

        const builtin = existing[key];
        // 导入源已经占用这个 key：保留先到的那条
        if (builtin && builtin.origin === 'import') return;

        const url = normalizeSourceUrl(remote.api);
        const sameUrlKey = url ? existingByUrl.get(url) : undefined;
        // 同 URL 已存在（另一个 Worker key 或导入源）：不重复新增
        if (!builtin && sameUrlKey) return;

        const merged = mergeRemoteSourceEntry(builtin, remote);
        patches[key] = merged;
        if (url) existingByUrl.set(url, key);

        if (!builtin || JSON.stringify(builtin) !== JSON.stringify(merged)) {
            changed.push(key);
        }
    });

    if (Object.keys(patches).length) {
        remoteSourcesWindow.extendAPISites(patches);
    }
    return changed;
}

/**
 * 启动时同步套用本地缓存（不发起任何请求）。
 * 隐藏域才把缓存的私密源一起合并进来。
 * @returns {string[]} 实际合并的 key
 */
export function applyRemoteApiSitesFromCache(): string[] {
    const cached = readRemoteSourcesCache();
    if (!cached) return [];

    const sites: Record<string, RemoteSourceLike> = {};
    const cachedSites = cached.sites || {};
    Object.keys(cachedSites).forEach((k) => { sites[k] = cachedSites[k]; });

    const hiddenMode = (typeof isHiddenContentMode === 'function') && isHiddenContentMode();
    if (hiddenMode) {
        const cachedHiddenSites = cached.hiddenSites || {};
        Object.keys(cachedHiddenSites).forEach((k) => { sites[k] = cachedHiddenSites[k]; });
    }

    // 默认源跟随同一份缓存：首屏就能按 Worker 上次下发的配置选中，不必等网络
    setRemoteDefaultKeys(normalizeDefaultKeys(cached.defaults), false);
    setRemoteDefaultKeys(hiddenMode ? normalizeDefaultKeys(cached.hiddenDefaults) : [], true);

    return applyRemoteApiSites(sites);
}

function fetchRemoteSourcesJson(url: string, token: string, signal?: AbortSignal): Promise<RemoteSourcesResponse> {
    const headers: Record<string, string> = { 'Accept': 'application/json' };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    return fetch(url, { headers, signal }).then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json() as Promise<RemoteSourcesResponse>;
    });
}

/**
 * 拉取远端配置并合并。
 * @returns {Promise<string[]>} 实际发生变化（新增/改动）的 key；失败或无变化时为空数组
 */
export function syncRemoteApiSites(): Promise<string[]> {
    const base = remoteSourcesBaseUrl();
    if (!base) return Promise.resolve([]);

    const hiddenMode = typeof isHiddenContentMode === 'function' && isHiddenContentMode();
    // 私密源接口要求「私密模式口令换来的隐私令牌」，不是邀请码换来的代理令牌：
    // 有邀请码但没被告知私密口令的人拿不到列表。没有令牌时不发请求，私密域自然为空。
    const token = hiddenMode ? (getPrivacyTokenSync() || '') : '';

    const controller = (typeof AbortController === 'function') ? new AbortController() : null;
    const timer = setTimeout(() => { if (controller) controller.abort(); }, REMOTE_SOURCES_TIMEOUT_MS);

    const publicTask = fetchRemoteSourcesJson(base + '/api-sites', '', controller ? controller.signal : undefined);
    const hiddenTask: Promise<RemoteSourcesResponse | null> = (hiddenMode && token)
        ? fetchRemoteSourcesJson(base + '/api-sites/hidden', token, controller ? controller.signal : undefined)
        : Promise.resolve(null);

    return Promise.all([publicTask, hiddenTask]).then((results) => {
        const publicRes = results[0];
        const hiddenRes = results[1];

        if (!publicRes || publicRes.ok !== true) {
            console.warn('远端数据源下发失败，继续使用内置源:', publicRes && publicRes.error);
            return [];
        }

        let changed = applyRemoteApiSites(publicRes.sites);
        const hiddenOk = !!(hiddenRes && hiddenRes.ok === true);

        if (hiddenOk) {
            changed = changed.concat(applyRemoteApiSites(hiddenRes.sites));
        } else if (hiddenMode && hiddenRes) {
            console.warn('私密数据源下发失败，本次只使用普通源:', hiddenRes.error);
        }

        // 默认源以 Worker 最新配置为准；私密源那次失败时保留本地缓存里的默认列表
        const defaults = normalizeDefaultKeys(publicRes.defaults);
        const previousCache = readRemoteSourcesCache() || {};
        const hiddenDefaults = hiddenOk
            ? normalizeDefaultKeys(hiddenRes ? hiddenRes.defaults : undefined)
            : normalizeDefaultKeys(previousCache.hiddenDefaults);
        setRemoteDefaultKeys(defaults, false);
        setRemoteDefaultKeys(hiddenMode ? hiddenDefaults : [], true);

        // 私密源那次失败时不覆盖缓存，避免把上次的私密源缓存抹成空
        writeRemoteSourcesCache(
            publicRes.version,
            publicRes.sites,
            hiddenOk ? hiddenRes.sites : previousCache.hiddenSites,
            defaults,
            hiddenDefaults
        );

        return changed;
    }).catch((err): string[] => {
        // 超时、断网、非 2xx 都落在这里：静默回退到内置源 + 上次缓存
        console.warn('远端数据源拉取失败，继续使用内置源与本地缓存:', err && err.message);
        return [];
    }).then((changed) => {
        clearTimeout(timer);
        return changed;
    });
}

remoteSourcesWindow.applyRemoteApiSitesFromCache = applyRemoteApiSitesFromCache;
remoteSourcesWindow.syncRemoteApiSites = syncRemoteApiSites;

// 阶段 5A-3 过渡期兼容桥：core bundle 切 ESM 入口后，
// 未改造的模块仍通过裸名 / window 访问这些符号。5B 全部改为 import 后删除本段。
Object.assign(window, {
  applyRemoteApiSitesFromCache,
  syncRemoteApiSites
});

// 阶段 5B-3 过渡期类型桥：remote.ts 已成为 ESM 模块，尚未改为 import 的调用方
// 仍以裸名访问。
declare global {
  function applyRemoteApiSitesFromCache(): string[];
  function syncRemoteApiSites(): Promise<string[]>;
}
