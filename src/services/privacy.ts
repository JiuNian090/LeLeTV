/**
 * 私密模式口令（与邀请码、代理设备令牌是两套独立凭据）。
 *
 * 私密源是另一批站点资源，只有被单独告知口令的人才能打开私密模式。
 * 口令只在「解锁」时提交一次，由 Worker 校验后换回 12 小时有效的隐私令牌；
 * 本地只保存令牌（不保存口令），读 /api-sites/hidden 时带 Bearer 令牌。
 *
 * 注意区别：
 *   - 邀请码换来的代理设备令牌 → 进站 / 走 /proxy，任何有邀请码的人都有；
 *   - 隐私令牌 → 只给知道私密口令的人，两者不能互相替代。
 */

const STORAGE_KEY = 'leletv_privacy_auth';

interface PrivacyAuthRecord {
    token?: string;
    exp?: number;
}

interface PrivacyWindow extends Window {
    __ENV__?: { TMDB_WORKER_URL?: string };
    INVITE_AUTH?: { getOrCreateDeviceId?: () => { id?: string } };
}

function readRecord(): PrivacyAuthRecord {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return {};
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as PrivacyAuthRecord) : {};
    } catch (e) {
        return {};
    }
}

function writeRecord(record: PrivacyAuthRecord): void {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
    } catch (e) {
        // 存储被禁用时只是本次私密模式不可用，不影响浏览
    }
}

/** 当前隐私令牌；过期或缺失返回空串 */
export function getPrivacyTokenSync(): string {
    const record = readRecord();
    const token = String(record.token || '');
    const exp = Number(record.exp || 0);
    if (!token) return '';
    if (!Number.isFinite(exp) || exp <= Date.now()) return '';
    return token;
}

/** 退出私密模式 / 换域时清掉令牌 */
export function clearPrivacyMode(): void {
    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch (e) {
        // 忽略
    }
}

function workerBase(): string {
    const win = window as PrivacyWindow;
    return String(win.__ENV__?.TMDB_WORKER_URL || '').replace(/\/+$/, '');
}

function deviceId(): string {
    const win = window as PrivacyWindow;
    try {
        return String(win.INVITE_AUTH?.getOrCreateDeviceId?.()?.id || '') || 'web';
    } catch (e) {
        return 'web';
    }
}

/**
 * 提交私密口令换令牌。成功时令牌已写入本地；失败返回可直接展示给用户的错误文案。
 */
export async function unlockPrivacyMode(password: string): Promise<{ ok: boolean; error?: string }> {
    const base = workerBase();
    if (!base) return { ok: false, error: '未配置 Worker 地址，无法校验私密口令' };
    try {
        const res = await fetch(base + '/api-sites/privacy/unlock', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password, device_id: deviceId() }),
        });
        const data = (await res.json().catch(() => null)) as {
            ok?: boolean;
            error?: string;
            privacy_token?: string;
            privacy_token_exp?: number;
        } | null;
        if (!res.ok || !data || data.ok !== true) {
            return { ok: false, error: (data && data.error) || '口令不正确' };
        }
        const token = String(data.privacy_token || '');
        const exp = Number(data.privacy_token_exp || 0);
        if (!token || !Number.isFinite(exp)) return { ok: false, error: '服务端未返回有效令牌' };
        writeRecord({ token, exp });
        return { ok: true };
    } catch (e) {
        return { ok: false, error: '无法连接服务端，请稍后重试' };
    }
}
