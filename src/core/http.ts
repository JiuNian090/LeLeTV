/**
 * 代理请求鉴权模块
 *
 * 代理凭据是「设备令牌」：/invite/verify 与 /invite/heartbeat 按设备签发（见 workers/tmdb-worker.js），
 * 存在 leletv_invite_auth.proxy_token 里，7 天有效、心跳续签。
 * 页面 HTML 不再包含 HIDDENKEY 或其哈希 —— 旧方案把公开值当凭据用，等同于没有鉴权。
 */

interface AuthRecord {
    proxy_token?: string;
    proxy_token_exp?: number;
}

type ProxyAuthWindow = Window & {
    INVITE_AUTH?: {
        ensureHeartbeat?: () => void;
        isLocalMode?: () => boolean;
        handleSessionExpired?: (kind?: 'admin' | 'proxy') => void;
    };
    ProxyAuth?: {
        addAuthToProxyUrl: (url: string) => Promise<string>;
        getProxyTokenSync: () => string | null;
        checkProxyResponse: (response: Response) => Response;
    };
};

const INVITE_AUTH_KEY = 'leletv_invite_auth';
// 老用户本地只有邀请码记录、没有令牌：等心跳补发一次，等不到就放弃（避免请求永久挂起）
const TOKEN_WAIT_INTERVAL_MS = 50;
const TOKEN_WAIT_MAX_MS = 2000;

function readAuthRecord(): AuthRecord | null {
    try {
        const raw = localStorage.getItem(INVITE_AUTH_KEY);
        return raw ? (JSON.parse(raw) as AuthRecord) : null;
    } catch {
        return null;
    }
}

/** 同步读取当前设备令牌；不存在或已过期返回 null */
export function getProxyTokenSync(): string | null {
    const auth = readAuthRecord();
    if (!auth || !auth.proxy_token) return null;
    if (auth.proxy_token_exp && auth.proxy_token_exp <= Date.now()) return null;
    return auth.proxy_token;
}

let pendingToken: Promise<string | null> | null = null;

async function waitForToken(): Promise<string | null> {
    // 心跳是唯一会续签令牌的地方；这里只触发一次，不等待它的返回
    try {
        (window as ProxyAuthWindow).INVITE_AUTH?.ensureHeartbeat?.();
    } catch {
        /* 心跳启动失败就走超时 */
    }

    const deadline = Date.now() + TOKEN_WAIT_MAX_MS;
    while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, TOKEN_WAIT_INTERVAL_MS));
        const token = getProxyTokenSync();
        if (token) return token;
    }
    // 等满 2 秒仍没有可用令牌：本机原本有登录记录（非本地预览）→ 心跳续签也失败了。
    // 按会话过期处理：清会话并弹登录框，别让后续请求裸奔成 401 后界面还显示“已登录”。
    try {
        if (readAuthRecord() && !(window as ProxyAuthWindow).INVITE_AUTH?.isLocalMode?.()) {
            notifyProxyAuthExpired();
        }
    } catch { /* 忽略 */ }
    return null;
}

/** 获取当前设备令牌；并发调用共享同一次等待 */
export async function getProxyToken(): Promise<string | null> {
    const token = getProxyTokenSync();
    if (token) return token;
    if (!pendingToken) {
        pendingToken = waitForToken().finally(() => {
            pendingToken = null;
        });
    }
    return pendingToken;
}

/**
 * 为代理请求 URL 添加设备令牌
 */
export async function addAuthToProxyUrl(url: string): Promise<string> {
    try {
        const token = await getProxyToken();
        if (!token) {
            console.warn('没有可用的设备令牌，代理请求可能失败');
            return url;
        }

        const separator = url.includes('?') ? '&' : '?';
        return `${url}${separator}tk=${encodeURIComponent(token)}`;
    } catch (error) {
        console.error('添加代理鉴权失败:', error);
        return url;
    }
}

let lastAuthExpiredNoticeAt = 0;

/**
 * 代理鉴权失效（/proxy 返回 401，或令牌过期且心跳续签失败）：
 * 统一交给 INVITE_AUTH 清会话并弹出登录框，避免「界面还显示已登录、搜索却永远为空」。
 * 多个并发请求会同时 401，这里 3 秒内只提示一次。
 */
export function notifyProxyAuthExpired(): void {
    const now = Date.now();
    if (now - lastAuthExpiredNoticeAt < 3000) return;
    lastAuthExpiredNoticeAt = now;
    try {
        (window as ProxyAuthWindow).INVITE_AUTH?.handleSessionExpired?.('proxy');
    } catch (e) {
        console.error('处理代理鉴权失效失败:', e);
    }
}

/** 代理请求拿到响应后调用：401 → 登录态失效，引导重新登录（响应照常返回给调用方） */
export function checkProxyResponse(response: Response): Response {
    if (response.status === 401) notifyProxyAuthExpired();
    return response;
}

/**
 * 清除旧的明文口令缓存（历史遗留键，均不再使用）
 */
function clearAuthCache(): void {
    try {
        localStorage.removeItem('proxyAuthHash');
        localStorage.removeItem('passwordHash');
        localStorage.removeItem('passwordVerified');
        localStorage.removeItem('userPassword');
    } catch {
        /* 存储不可用时忽略 */
    }
}

// 导出函数
(window as ProxyAuthWindow).ProxyAuth = {
    addAuthToProxyUrl,
    getProxyTokenSync,
    checkProxyResponse
};

// 阶段 5A-3 过渡期兼容桥：core bundle 切 ESM 入口后，
// 未改造的模块仍通过裸名 / window 访问这些符号。
Object.assign(window, {
    addAuthToProxyUrl,
    getProxyTokenSync,
    clearAuthCache,
    checkProxyResponse
});

// 阶段 5B-3 过渡期类型桥：http.ts 已成为 ESM 模块，尚未改为 import 的调用方
// 仍以裸名访问（运行时由上方 window 兼容桥提供）。
declare global {
    function addAuthToProxyUrl(url: string): Promise<string>;
    function getProxyTokenSync(): string | null;
}
