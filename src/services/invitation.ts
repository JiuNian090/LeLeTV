/**
 * invite-auth.js — 邀请码验证与设备管理
 *
 * 负责：
 * 1. 生成设备指纹
 * 2. 验证邀请码
 * 3. 设备心跳
 * 4. 登录状态管理
 */

import { HIDDEN_MODE_KEY } from '../core/state';
import { clearPrivacyMode } from './privacy';

type InviteWindow = Window & {
  __ENV__?: { TMDB_WORKER_URL?: string };
};

interface InviteVerifyResponse {
  ok?: boolean;
  is_admin?: boolean;
  action?: string;
  message?: string;
  error?: string;
  updated?: boolean;
  // 滚动管理员令牌（仅管理员登录返回；用于心跳续签与邀请码管理面板鉴权）
  admin_token?: string;
  // 代理设备令牌（7 天有效，心跳续签）
  proxy_token?: string;
  proxy_token_exp?: number;
}

export const INVITE_AUTH = {
  // localStorage key
  STORAGE_KEY: 'leletv_invite_auth',
  // 本机设备实例 ID 的存储键
  DEVICE_ID_KEY: 'leletv_device_id',
  DEVICE_ID_SESSION_KEY: 'leletv_device_id_session',
  HEARTBEAT_INTERVAL: 5 * 60 * 1000, // 5分钟
  // 基础软指纹缓存（同一会话内不变）
  _cachedBaseSignature: '',
  // 心跳定时器与 pagehide 监听器（运行期赋值）
  _heartbeatTimer: null as ReturnType<typeof setInterval> | null,
  _heartbeatBound: null as (() => void) | null,
  _legacyMigrationTried: false,
  _ensureHeartbeatRunning: false,

  _inviteUrl(path: string): string {
    const workerBase = (window as InviteWindow).__ENV__?.TMDB_WORKER_URL || '';
    if (workerBase) {
      return `${workerBase}${path}`;
    }
    return `/api${path}`;
  },

  /* ===== 设备标识 =====
   * 旧版把「软指纹」当作设备唯一标识，同型号同系统的设备（例如两台 iPad 11 / iPadOS 26）
   * 会算出同一个值，被服务端误判为同一台设备，互相覆盖设备名与活跃时间。
   * 现在拆成两个概念：
   *   device_fingerprint（上报字段）= 设备实例 ID：本机生成并持久化的随机 ID，d_ 前缀
   *   device_signature（上报字段）  = 软指纹：仅用于本机 ID 丢失（清缓存/无痕）时找回记录
   */

  /** SHA-256(hex)；无 Web Crypto 时回退到简易哈希 */
  async _sha256Hex(raw: string): Promise<string> {
    if (window.crypto && window.crypto.subtle && window.TextEncoder) {
      const hashBuffer = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    }
    let hash = 0;
    for (let i = 0; i < raw.length; i++) {
      const char = raw.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return 'fp_' + Math.abs(hash).toString(16);
  },

  _readStore(name: 'localStorage' | 'sessionStorage', key: string): string | null {
    try { return window[name].getItem(key); } catch { return null; }
  },

  _writeStore(name: 'localStorage' | 'sessionStorage', key: string, value: string): boolean {
    try { window[name].setItem(key, value); return true; } catch { return false; }
  },

  /** 带超时的 fetch：鉴权网络挂起时不让登录按钮一直转（默认 8 秒） */
  async _fetchWithTimeout(url: string, options: RequestInit, ms: number): Promise<Response> {
    const controller = (typeof AbortController === 'function') ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), ms || 8000) : null;
    try {
      return await fetch(url, controller
        ? Object.assign({}, options, { signal: controller.signal })
        : options);
    } finally {
      if (timer) clearTimeout(timer);
    }
  },

  /** 设备实例 ID 形态：d_ + 32 位十六进制 */
  _isDeviceId(value: unknown): value is string {
    return typeof value === 'string' && /^d_[0-9a-f]{32}$/.test(value);
  },

  /** 生成本机随机设备实例 ID */
  _generateDeviceId() {
    const c = window.crypto;
    if (c && typeof c.randomUUID === 'function') {
      return 'd_' + c.randomUUID().replace(/-/g, '');
    }
    const bytes = new Uint8Array(16);
    if (c && typeof c.getRandomValues === 'function') {
      c.getRandomValues(bytes);
    } else {
      // 兜底：环境无 Web Crypto
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    return 'd_' + Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
  },

  /**
   * 获取本机设备实例 ID（首次访问生成并持久化）
   * localStorage 不可用（无痕/被清理）时退回本会话 ID，再退回临时 ID
   */
  getOrCreateDeviceId() {
    // 返回 { id, isNew }：isNew 表示本机本次是全新生成的 ID（首次访问或本地存储被清），
    // 服务端只在这种情况下才尝试用软指纹找回旧记录
    const local = INVITE_AUTH._readStore('localStorage', INVITE_AUTH.DEVICE_ID_KEY);
    if (INVITE_AUTH._isDeviceId(local)) {
      INVITE_AUTH._writeStore('sessionStorage', INVITE_AUTH.DEVICE_ID_SESSION_KEY, local);
      return { id: local, isNew: false };
    }

    // localStorage 被清但同一标签页仍在：沿用会话 ID，避免无谓地认成新设备
    const session = INVITE_AUTH._readStore('sessionStorage', INVITE_AUTH.DEVICE_ID_SESSION_KEY);
    if (INVITE_AUTH._isDeviceId(session)) {
      INVITE_AUTH._writeStore('localStorage', INVITE_AUTH.DEVICE_ID_KEY, session);
      return { id: session, isNew: false };
    }

    const fresh = INVITE_AUTH._generateDeviceId();
    const persisted = INVITE_AUTH._writeStore('localStorage', INVITE_AUTH.DEVICE_ID_KEY, fresh);
    INVITE_AUTH._writeStore('sessionStorage', INVITE_AUTH.DEVICE_ID_SESSION_KEY, fresh);
    if (!persisted) {
      console.warn('[invite-auth] localStorage 不可用，本次会话使用临时设备 ID，将依赖软指纹找回');
    }
    return { id: fresh, isNew: true };
  },

  /** canvas 渲染特征（字体栅格化/抗锯齿差异），失败返回空串 */
  _canvasSignature() {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 240;
      canvas.height = 60;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      ctx.textBaseline = 'top';
      ctx.font = '14px "Arial"';
      ctx.fillStyle = '#f60';
      ctx.fillRect(0, 0, 120, 30);
      ctx.fillStyle = '#069';
      ctx.fillText('LeLeTV-signature', 2, 6);
      ctx.fillStyle = 'rgba(102,204,0,0.7)';
      ctx.fillText('LeLeTV-signature', 4, 8);
      ctx.strokeStyle = '#ec4899';
      ctx.beginPath();
      ctx.arc(60, 40, 18, 0, Math.PI * 2);
      ctx.stroke();
      const data = canvas.toDataURL();
      return data.length + ':' + data.slice(-96);
    } catch {
      return '';
    }
  },

  /** WebGL 渲染器与能力特征，失败返回空串 */
  _gpuSignature() {
    try {
      const canvas = document.createElement('canvas');
      const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
      if (!gl) return '';
      const parts = [];
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugInfo) {
        parts.push(gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) || '');
        parts.push(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || '');
      }
      parts.push(gl.getParameter(gl.VERSION) || '');
      parts.push(gl.getParameter(gl.MAX_TEXTURE_SIZE) || '');
      parts.push(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || '');
      parts.push((gl.getSupportedExtensions() || []).length);
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext(); // 及时释放，避免长期占用 GPU 上下文
      return parts.join('|');
    } catch {
      return '';
    }
  },

  /**
   * 基础软指纹：仅含本机硬件/渲染特征（canvas / WebGL / UA / 屏幕 / 时区等）。
   * 这部分计算较贵且同一会话内不变，缓存起来避免改名时重复跑 canvas。
   */
  async _computeBaseSignature() {
    if (INVITE_AUTH._cachedBaseSignature) return INVITE_AUTH._cachedBaseSignature;
    const components = [
      navigator.userAgent,
      screen.width + 'x' + screen.height,
      String(screen.colorDepth || ''),
      String(window.devicePixelRatio || 1),
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      navigator.language,
      (navigator.languages || []).join(','),
      navigator.platform || '',
      String(navigator.hardwareConcurrency || ''),
      String((navigator as Navigator & { deviceMemory?: number }).deviceMemory || ''),
      String(navigator.maxTouchPoints || ''),
      'gpu:' + INVITE_AUTH._gpuSignature(),
      'canvas:' + INVITE_AUTH._canvasSignature()
    ];
    const base = await INVITE_AUTH._sha256Hex(components.join('||') + 'LELETV_SIGNATURE_SALT');
    INVITE_AUTH._cachedBaseSignature = base;
    return base;
  },

  /**
   * 软指纹：基础硬件特征 + 用户设备名（昵称）。
   *
   * 同型号同系统设备的硬件特征完全一致，仅靠基础指纹无法区分；
   * 叠加用户自取的设备名后，不同昵称的设备会算出不同签名，
   * 服务端在「设备 ID 丢失找回」时就能更精准地匹配到原记录。
   *
   * 未传 deviceName 时返回基础指纹（兼容旧调用与管理员登录场景）。
   * 改名后需重新调用本函数并把新签名上报服务端，否则找回会失效。
   */
  async computeDeviceSignature(deviceName?: string) {
    const base = await INVITE_AUTH._computeBaseSignature();
    const name = (deviceName || '').trim();
    if (!name) return base;
    return INVITE_AUTH._sha256Hex(base + '||name:' + name);
  },

  /** @deprecated 兼容旧调用：请用 computeDeviceSignature（软指纹已不是设备唯一标识） */
  generateFingerprint() {
    return INVITE_AUTH.computeDeviceSignature();
  },

  /**
   * 获取已保存的认证信息
   */
  getAuth() {
    try {
      const stored = localStorage.getItem(INVITE_AUTH.STORAGE_KEY);
      if (!stored) return null;
      return JSON.parse(stored);
    } catch {
      return null;
    }
  },

  /**
   * 保存认证信息
   */
  saveAuth(data: {
    code?: string;
    device_name?: string;
    device_fingerprint?: string;
    device_signature?: string;
    proxy_token?: string;
    proxy_token_exp?: number;
  }): void {
    localStorage.setItem(INVITE_AUTH.STORAGE_KEY, JSON.stringify({
      code: data.code,
      device_name: data.device_name,
      device_fingerprint: data.device_fingerprint,
      device_signature: data.device_signature || '',
      proxy_token: data.proxy_token || '',
      proxy_token_exp: data.proxy_token_exp || 0,
      verified_at: Date.now()
    }));
  },

  /**
   * 滚动更新设备令牌（心跳 / 续期验证返回时调用），不动其它字段
   */
  _applyProxyToken(data: { proxy_token?: string; proxy_token_exp?: number }): void {
    if (!data || !data.proxy_token) return;
    const auth = INVITE_AUTH.getAuth();
    if (!auth) return;
    auth.proxy_token = data.proxy_token;
    auth.proxy_token_exp = data.proxy_token_exp || 0;
    try {
      localStorage.setItem(INVITE_AUTH.STORAGE_KEY, JSON.stringify(auth));
    } catch { /* 存储不可用时忽略，代理请求会拿不到令牌 */ }
  },

  /** 读取滚动管理员令牌（leletv_admin_session.token） */
  _getAdminToken(): string {
    try {
      const raw = localStorage.getItem('leletv_admin_session');
      if (!raw) return '';
      const parsed = JSON.parse(raw) as { token?: string };
      return String(parsed && parsed.token || '');
    } catch {
      return '';
    }
  },

  /** 滚动更新管理员令牌（心跳续签时服务端会下发新的滚动令牌） */
  _applyAdminToken(adminToken: string): void {
    if (!adminToken) return;
    try {
      localStorage.setItem('leletv_admin_session', JSON.stringify({ token: adminToken, verified_at: Date.now() }));
    } catch { /* 忽略 */ }
  },

  /**
   * 清除认证信息（登出）
   */
  clearAuth() {
    localStorage.removeItem(INVITE_AUTH.STORAGE_KEY);
  },

  /**
   * 仅更新本地保存的设备名（改名后同步，不重置 verified_at）。
   * 改名后本地 auth.device_name 需与服务端保持一致，否则旧指纹迁移等逻辑会用到旧名称。
   */
  updateLocalDeviceName(name: string, signature: string): void {
    const auth = INVITE_AUTH.getAuth();
    if (!auth) return;
    auth.device_name = name;
    if (signature) auth.device_signature = signature;
    try {
      localStorage.setItem(INVITE_AUTH.STORAGE_KEY, JSON.stringify(auth));
    } catch { /* 忽略 */ }
  },

  /**
   * 清除本地登录状态并收起管理面板（登出 / 被管理员移除共用）。
   * 保留 leletv_device_id：重新验证时仍用同一设备实例 ID，但不会自动重登
   */
  _clearSession() {
    try {
      localStorage.removeItem(INVITE_AUTH.STORAGE_KEY);
      localStorage.removeItem('leletv_admin_session');
      localStorage.removeItem('leletv_is_admin');
      localStorage.removeItem('passwordVerified');
    } catch (e) {
      console.warn('[invite-auth] 清除本地登录状态失败:', e);
    }

    document.getElementById('inviteAdminContainer')?.classList.add('hidden');
    document.getElementById('userDeviceContainer')?.classList.add('hidden');
  },

  /**
   * 清除所有登录状态（登出），保留其他数据
   * 恢复邀请码登录界面
   */
  logout() {
    try {
      // 停止心跳
      this.stopHeartbeat();

      // 清除所有认证相关的 localStorage 并收起管理面板
      INVITE_AUTH._clearSession();

      // 重置并显示邀请码登录弹窗
      const loginModal = document.getElementById('inviteLoginModal');
      if (loginModal) {
        // 重置错误提示
        document.getElementById('inviteLoginError')?.classList.add('hidden');
        const deviceNameInput = document.getElementById('inviteDeviceName') as HTMLInputElement | null;
        if (deviceNameInput) deviceNameInput.value = '';
        const codeInput = document.getElementById('inviteCodeInput') as HTMLInputElement | null;
        if (codeInput) codeInput.value = '';
        const loginBtn = document.getElementById('inviteLoginBtn') as HTMLButtonElement | null;
        if (loginBtn) loginBtn.disabled = false;

        loginModal.style.display = 'flex';

        setTimeout(() => {
          const deviceInput = (document.getElementById('inviteDeviceName') as HTMLInputElement | null);
          if (deviceInput) deviceInput.focus();
        }, 150);
      }
    } catch (e) {
      console.error('退出登录出错:', e);
    }
  },

  /** 当前浏览器是否处于管理员会话（管理员设备不在 devices 表中，心跳必然未命中） */
  _isAdminSession() {
    try {
      return localStorage.getItem('leletv_is_admin') === 'true';
    } catch {
      return false;
    }
  },

  /**
   * 心跳未命中后的二次确认：服务端偶发异常（部署抖动、D1 读取异常、新旧版本混跑）时
   * 不应把用户踢下线，连续两次都报告「本机不在册」才认定为已被移除
   */
  async _confirmDeviceRemoved(fingerprint: string): Promise<boolean> {
    const retry = await INVITE_AUTH.heartbeat(fingerprint);
    return !!(retry && retry.updated === false);
  },

  /**
   * 本机设备记录已被服务端移除（管理员删除该设备，或同邀请码用户删除）。
   * 被移除的设备本地仍保存着邀请码，若只删服务端记录，设备会继续正常使用网站，
   * 旧格式指纹还会在下次访问时自动重新注册——所以这里统一踢出并要求重新验证。
   */
  handleDeviceRemoved() {
    try {
      INVITE_AUTH.stopHeartbeat();
      INVITE_AUTH._clearSession();

      const loginModal = document.getElementById('inviteLoginModal');
      if (!loginModal) return;

      const loginBtn = document.getElementById('inviteLoginBtn') as HTMLButtonElement | null;
      if (loginBtn) loginBtn.disabled = false;
      const codeInput = document.getElementById('inviteCodeInput') as HTMLInputElement | null;
      if (codeInput) codeInput.value = '';

      const loginError = document.getElementById('inviteLoginError');
      if (loginError) {
        loginError.textContent = '本设备已被移除，请重新验证邀请码';
        loginError.classList.remove('hidden');
      }

      loginModal.style.display = 'flex';
      setTimeout(() => (document.getElementById('inviteCodeInput') as HTMLInputElement | null)?.focus(), 150);
    } catch (e) {
      console.error('处理设备移除出错:', e);
    }
  },

  /**
   * 登录态已过期：代理请求 401、令牌无法续签、管理员滚动令牌失效。
   * 与 handleDeviceRemoved 的区别只是文案与触发原因：这里统一清会话（含私密令牌），
   * 让界面回到登录框，不能继续显示成“已登录”。若当时处在私密模式，顺便退回正常域。
   */
  handleSessionExpired(kind?: 'admin' | 'proxy') {
    try {
      INVITE_AUTH.stopHeartbeat();
      INVITE_AUTH._clearSession();

      let wasHidden = false;
      try {
        wasHidden = localStorage.getItem(HIDDEN_MODE_KEY) === 'true';
        clearPrivacyMode();
        if (wasHidden) localStorage.setItem(HIDDEN_MODE_KEY, 'false');
      } catch (e) { /* 存储不可用时忽略 */ }

      const loginModal = document.getElementById('inviteLoginModal');
      if (loginModal) {
        const loginBtn = document.getElementById('inviteLoginBtn') as HTMLButtonElement | null;
        if (loginBtn) loginBtn.disabled = false;
        const codeInput = document.getElementById('inviteCodeInput') as HTMLInputElement | null;
        if (codeInput) codeInput.value = '';

        const loginError = document.getElementById('inviteLoginError');
        if (loginError) {
          loginError.textContent = kind === 'admin' ? '管理员登录已过期，请重新登录' : '登录已过期，请重新登录';
          loginError.classList.remove('hidden');
        }
        loginModal.style.display = 'flex';
        setTimeout(() => (document.getElementById('inviteDeviceName') as HTMLInputElement | null)?.focus(), 150);
      }

      // 私密域的数据已经不可用：整页回到正常域，走一遍启动鉴权（会停在登录框）
      if (wasHidden) window.location.reload();
    } catch (e) {
      console.error('处理登录过期出错:', e);
    }
  },

  /**
   * 检查是否已验证
   */
  isVerified() {
    if (INVITE_AUTH.isLocalMode()) return INVITE_AUTH.isLocalPreviewPassed();
    return !!INVITE_AUTH.getAuth();
  },

  /**
   * 本地模式：没有配置 Worker 地址时不存在邀请码后端，心跳不启用；
   * 邀请码弹窗只保留视觉框架，点「进入」即放行（见 verify 开头），放行记录存在本机
   */
  isLocalMode() {
    return !(window as InviteWindow).__ENV__?.TMDB_WORKER_URL;
  },

  LOCAL_PREVIEW_KEY: 'leletv_local_invite_passed',

  isLocalPreviewPassed() {
    try {
      return localStorage.getItem(INVITE_AUTH.LOCAL_PREVIEW_KEY) === '1';
    } catch (e) {
      return true; // 存储不可用时直接放行，免得弹窗关不掉
    }
  },

  _localEnter() {
    try {
      localStorage.setItem(INVITE_AUTH.LOCAL_PREVIEW_KEY, '1');
    } catch (e) {
      console.warn('[invite-auth] 记录本地放行状态失败:', e);
    }
    return { ok: true, local: true, message: '欢迎使用 LeLeTV' };
  },

  /**
   * 验证邀请码
   */
  async verify(code: string, deviceName: string): Promise<{ ok: boolean; local?: boolean; is_admin?: boolean; action?: string; message?: string; error?: string }> {
    if (INVITE_AUTH.isLocalMode()) return INVITE_AUTH._localEnter();
    const deviceInfo = INVITE_AUTH.getOrCreateDeviceId();
    const deviceId = deviceInfo.id;
    const name = deviceName.trim();
    // 普通续期复用上次保存的软指纹；只有首次登录 / 换设备名 / 本机 ID 新生成时才重算。
    // 这样既省掉 canvas + WebGL + SHA-256 的开销，又不会让「设备 ID 丢失找回」用到过期签名。
    const currentAuth = INVITE_AUTH.getAuth();
    const needsSignature = deviceInfo.isNew
      || !currentAuth
      || currentAuth.device_name !== name
      || !currentAuth.device_signature;
    const signature = needsSignature ? await INVITE_AUTH.computeDeviceSignature(deviceName) : currentAuth.device_signature;

    try {
      const url = INVITE_AUTH._inviteUrl('/invite/verify');

      const response = await INVITE_AUTH._fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: code.trim().toUpperCase(),
          device_name: name,
          device_fingerprint: deviceId,
          device_signature: signature,
          device_id_lost: deviceInfo.isNew
        })
      }, 8000);

      const data = await response.json() as InviteVerifyResponse;

      if (data.ok) {
        // 管理员登录 - 存储管理员 session，同时保存普通 auth 以便刷新时识别
        if (data.is_admin) {
          // 用服务端下发的滚动管理员令牌（旧实现存的是静态哈希，verifyAdminOnly 已不认）
          const adminToken = data.admin_token || '';
          localStorage.setItem('leletv_admin_session', JSON.stringify({
            token: adminToken,
            verified_at: Date.now()
          }));
          localStorage.setItem('leletv_is_admin', 'true');
          INVITE_AUTH.saveAuth({
            code: code.trim().toUpperCase(),
            device_name: name,
            device_fingerprint: deviceId,
            device_signature: signature ?? undefined,
            proxy_token: data.proxy_token,
            proxy_token_exp: data.proxy_token_exp
          });
          document.dispatchEvent(new CustomEvent('passwordVerified'));
          // 管理员同样需要心跳：凭滚动管理员令牌续签代理令牌
          setTimeout(function () { INVITE_AUTH.ensureHeartbeat(); }, 1200);
          return { ok: true, is_admin: true, action: 'admin', message: '管理员验证成功' };
        }

        INVITE_AUTH.saveAuth({
          code: code.trim().toUpperCase(),
          device_name: name,
          device_fingerprint: deviceId,
          device_signature: signature ?? undefined
        });

        // 启动心跳：延后一拍，让首页数据请求先发出去，避免登录后立刻抢占连接
        setTimeout(function () { INVITE_AUTH.ensureHeartbeat(); }, 1200);

        return { ok: true, action: data.action, message: data.message };
      }

      return { ok: false, error: data.error || '验证失败' };
    } catch (error) {
      console.error('邀请码验证失败:', error);
      return { ok: false, error: '网络错误，请检查后重试' };
    }
  },

  /**
   * 发送心跳
   * 返回 { updated } —— 服务端是否仍有本机设备记录；
   * 网络异常或响应异常返回 null（无从判断，调用方不可据此踢出用户）
   */
  async heartbeat(fingerprint: string): Promise<{ updated: boolean } | null> {
    try {
      const url = INVITE_AUTH._inviteUrl('/invite/heartbeat');
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      // 管理员会话不在 devices 表：带上滚动管理员令牌，服务端凭它续签代理令牌
      if (INVITE_AUTH._isAdminSession()) {
        const adminToken = INVITE_AUTH._getAdminToken();
        if (adminToken) headers['Authorization'] = 'Bearer ' + adminToken;
      }

      const response = await INVITE_AUTH._fetchWithTimeout(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ device_fingerprint: fingerprint })
      }, 8000);
      if (!response.ok) return null;
      const data = await response.json().catch((): null => null) as InviteVerifyResponse | null;
      if (!data || data.ok !== true) return null;
      if (data.admin_token) INVITE_AUTH._applyAdminToken(data.admin_token);
      // 心跳顺带续签代理令牌（设备被删除时服务端不再返回令牌）
      INVITE_AUTH._applyProxyToken(data);
      return { updated: data.updated === true };
    } catch {
      // 静默失败，不影响用户体验
      return null;
    }
  },

  /**
   * 启动心跳定时器
   */
  startHeartbeat(fingerprint: string): void {
    if (INVITE_AUTH.isLocalMode()) return;
    // 防止重复创建定时器和 pagehide 监听
    if (INVITE_AUTH._heartbeatTimer) {
      clearInterval(INVITE_AUTH._heartbeatTimer);
    }
    if (INVITE_AUTH._heartbeatBound) {
      window.removeEventListener('pagehide', INVITE_AUTH._heartbeatBound);
    }

    INVITE_AUTH._heartbeatTimer = setInterval(async () => {
      const beat = await INVITE_AUTH.heartbeat(fingerprint);
      if (!beat || beat.updated !== false) return;
      // 管理员令牌失效：续签失败，清会话并要求重新登录
      if (INVITE_AUTH._isAdminSession()) {
        INVITE_AUTH.handleSessionExpired('admin');
        return;
      }
      // 使用期间被管理员移除时同样立即踢出，不必等到下次刷新
      if (await INVITE_AUTH._confirmDeviceRemoved(fingerprint)) {
        INVITE_AUTH.handleDeviceRemoved();
      }
    }, INVITE_AUTH.HEARTBEAT_INTERVAL);

    // 用 pagehide 而非 beforeunload：页面被 bfcache 冻结/卸载时均触发心跳，且不禁用 bfcache
    INVITE_AUTH._heartbeatBound = () => INVITE_AUTH.heartbeat(fingerprint);
    window.addEventListener('pagehide', INVITE_AUTH._heartbeatBound);
  },

  /**
   * 确保心跳运行（从 localStorage 读取指纹，页面加载时调用）
   * 顺序很关键：先确认本机设备记录仍在册，再考虑旧指纹迁移。
   * 反过来的话，被管理员删除的设备会因为"旧指纹迁移"静默重新注册，等于没删
   */
  async ensureHeartbeat() {
    if (INVITE_AUTH.isLocalMode()) return;
    // 已在运行或已启动定时器：启动流程与设置页可能先后调用，只保留一份网络请求与定时器
    if (INVITE_AUTH._heartbeatTimer || INVITE_AUTH._ensureHeartbeatRunning) return;
    const auth = INVITE_AUTH.getAuth();
    if (!auth || !auth.device_fingerprint) return;

    INVITE_AUTH._ensureHeartbeatRunning = true;
    try {
      // 立即发送一次心跳：既记录本次访问，也顺带确认本机是否仍在册
      const beat = await INVITE_AUTH.heartbeat(auth.device_fingerprint);
      if (beat && beat.updated === false) {
        if (INVITE_AUTH._isAdminSession()) {
          // 管理员会话续签失败（滚动令牌已过期）：别继续假装在线
          INVITE_AUTH.handleSessionExpired('admin');
          return;
        }
        if (await INVITE_AUTH._confirmDeviceRemoved(auth.device_fingerprint)) {
          INVITE_AUTH.handleDeviceRemoved();
          return;
        }
      }

      // 旧版本遗留的软指纹（不是设备实例 ID）：重新登记为设备 ID，
      // 否则同型号设备会继续共用同一条设备记录
      if (!INVITE_AUTH._isDeviceId(auth.device_fingerprint)) {
        if (INVITE_AUTH._legacyMigrationTried) return;
        INVITE_AUTH._legacyMigrationTried = true;
        const result = await INVITE_AUTH.verify(auth.code, auth.device_name);
        if (result.ok) return; // verify 内部已写入新设备 ID，稍后会启动心跳
        INVITE_AUTH._legacyMigrationTried = false; // 失败（离线等）→ 按旧标识继续心跳，下次访问再试
      }

      // 启动定时心跳
      INVITE_AUTH.startHeartbeat(auth.device_fingerprint);
    } finally {
      INVITE_AUTH._ensureHeartbeatRunning = false;
    }
  },

  /**
   * 停止心跳
   */
  stopHeartbeat() {
    if (INVITE_AUTH._heartbeatTimer) {
      clearInterval(INVITE_AUTH._heartbeatTimer);
      INVITE_AUTH._heartbeatTimer = null;
    }
    if (INVITE_AUTH._heartbeatBound) {
      window.removeEventListener('pagehide', INVITE_AUTH._heartbeatBound);
      INVITE_AUTH._heartbeatBound = null;
    }
  }
};

// 暴露到全局
(window as Window & { INVITE_AUTH?: typeof INVITE_AUTH }).INVITE_AUTH = INVITE_AUTH;

// 本地版预览：地址带 ?invite 时清掉放行记录，邀请码弹窗会重新出现
(function () {
  try {
    if (!INVITE_AUTH.isLocalMode()) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('invite')) return;
    localStorage.removeItem(INVITE_AUTH.LOCAL_PREVIEW_KEY);
    url.searchParams.delete('invite');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  } catch (e) {
    console.warn('[invite-auth] 处理 ?invite 参数失败:', e);
  }
})();

// 阶段 5A-3 过渡期兼容桥：core bundle 切 ESM 入口后，
// 未改造的模块仍通过裸名 / window 访问这些符号。5B 全部改为 import 后删除本段。
Object.assign(window, {
  INVITE_AUTH
});

// 阶段 5B-3 过渡期类型桥：invitation.ts 已成为 ESM 模块，尚未改为 import 的调用方
// 仍以裸名访问。
type InviteAuthApi = typeof INVITE_AUTH;
declare global {
  const INVITE_AUTH: InviteAuthApi;
}
