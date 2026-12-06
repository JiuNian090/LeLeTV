/**
 * LeLeBoot — 启动编排（迁移自 js/app/boot-sequence.js）
 *
 * 冷启动顺序（与 index.html 的启动屏配合）：
 *   1. 启动屏 — HTML 首帧立即出现，不依赖任何 JS / 外部样式
 *   2. 鉴权   — 已登录直接通过；未登录时在启动屏之上弹出邀请码登录框
 *   3. 首页   — 鉴权通过后才开始加载首页数据（继续观看 / 最近更新）
 *   4. 进入   — 鉴权通过 + 首页就绪 + 启动动画落地，三者齐了才撤启动屏
 *   5. 预加载 — 进入首页后，按「分类 → 历史 → 设置 → 关于」顺序后台加载
 *
 * 启动屏 UI 由 index.html 内联脚本暴露为 window.__LELETV_BOOT_UI__，
 * 本模块只负责编排顺序，不直接操作启动屏 DOM。
 */

import { isCategoryPageBlocked } from './router/index';
import { LeLePages } from './router/page-loader';
import { HomeRecent } from './pages/home/recent';
import { HomeShelves } from './pages/home/shelves';
import { getPrivacyTokenSync } from './services/privacy';
import { HIDDEN_MODE_KEY } from './core/state';

// 私密模式需要独立的私密口令，邀请码不算数：
// 本地没有有效隐私令牌（12 小时）时，启动就回到正常域，开关显示为关闭；
// 用户重新打开开关会被要求输入口令。这样「已登录但没被告知口令」的人看不到私密源。
try {
    if (localStorage.getItem(HIDDEN_MODE_KEY) === 'true' && !getPrivacyTokenSync()) {
        localStorage.setItem(HIDDEN_MODE_KEY, 'false');
    }
} catch (e) {
    // 存储不可用时按正常域处理
}

interface BootUiApi {
    setStage?: (progress: number, text: string) => void;
    waitAuth?: () => void;
    authReady?: () => void;
    resumeProgress?: () => void;
    homeReady?: () => void;
}

interface BootInviteAuth {
    isVerified: () => boolean;
    ensureHeartbeat: () => void;
}

interface BootHomeRecent {
    ensure: () => Promise<unknown>;
}

interface BootHomeShelves {
    ensure: () => Promise<unknown>;
}

interface LeLeBootApi {
    start: () => void;
    onEntered: () => void;
    isAuthPassed: () => boolean;
    isHomeReady: () => boolean;
}

interface BootWindow extends Window {
    INVITE_AUTH?: BootInviteAuth;
    __LELETV_BOOT_UI__?: BootUiApi;
    LeLeBoot?: LeLeBootApi;
}

const bootWindow = window as BootWindow;

var LeLeBoot = (function (): LeLeBootApi {
    'use strict';

    // 首页数据超时：TMDB 跨境慢时不让启动屏无限等待，到点先进入首页再继续补数据。
    // 2.5s 的依据：国内到 Cloudflare 节点单程 200ms 量级，一次 Worker 查询 + 一次海报列表
    // 就要 1s 以上；超过 2.5s 还没回来时，用户盯着的已经是「一片黑的启动动画」而不是内容，
    // 先放行进首页（骨架 + 首字占位），数据到了再补，体感上比多等两秒更快。
    var HOME_TIMEOUT_MS = 2500;
    // 进入首页后的预加载顺序（固定，与用户点击习惯无关）
    var PRELOAD_ORDER = ['category', 'history', 'settings', 'about'];

    var authDone = false;
    var homeDone = false;
    var homeStarted = false;
    var entered = false;
    var preloadIndex = 0;

    function ui(): BootUiApi | null {
        return bootWindow.__LELETV_BOOT_UI__ || null;
    }

    function stage(progress: number, text: string): void {
        var api = ui();
        if (api && typeof api.setStage === 'function') api.setStage(progress, text);
    }

    function start(): void {
        stage(0.22, '正在验证身份…');
        waitAuth();
    }

    // ---------- 1. 鉴权 ----------
    function waitAuth(): void {
        var auth = bootWindow.INVITE_AUTH;
        if (!auth || typeof auth.isVerified !== 'function') {
            // 鉴权模块没起来（bundle 异常）：不把用户挡在启动屏后面
            console.warn('[boot] 鉴权模块不可用，跳过门禁');
            authPassed();
            return;
        }

        var verified = false;
        try {
            verified = auth.isVerified();
        } catch (e) {
            // 读状态都可能抛（存储被禁用等）：按未登录处理，让用户还能走登录流程
            console.warn('[boot] 鉴权状态读取失败，按未登录处理:', e);
        }
        if (verified) {
            authPassed();
            return;
        }

        // 未登录：登录框直接盖在启动屏上，进度停在「等待登录」
        stage(0.22, '等待登录…');
        var api = ui();
        if (api && typeof api.waitAuth === 'function') api.waitAuth();
        showLoginGate();

        var onVerified = function (): void {
            document.removeEventListener('inviteVerified', onVerified);
            document.removeEventListener('passwordVerified', onVerified);
            authPassed();
        };
        document.addEventListener('inviteVerified', onVerified);
        document.addEventListener('passwordVerified', onVerified);
    }

    function showLoginGate(): void {
        var modal = document.getElementById('inviteLoginModal');
        if (!modal) return;
        // 启动屏尚未退场：抬高登录框层级（见 index.html 启动层样式）
        if (document.getElementById('bootSplash')) modal.classList.add('is-boot');
        modal.style.display = 'flex';
    }

    function authPassed(): void {
        if (authDone) return;
        authDone = true;

        var modal = document.getElementById('inviteLoginModal');
        if (modal) modal.classList.remove('is-boot');

        stage(0.35, '身份验证通过，正在加载首页…');
        var api = ui();
        if (api) {
            if (typeof api.authReady === 'function') api.authReady();
            if (typeof api.resumeProgress === 'function') api.resumeProgress();
        }
        loadHome();
    }

    // ---------- 2. 首页 ----------
    function loadHome(): void {
        if (homeStarted) return;
        homeStarted = true;
        stage(0.4, '正在加载首页…');

        var jobs: Array<Promise<unknown>> = [];
        var recent: Promise<unknown> | null = null;

        // ensure() 可能同步抛错（本地存储被禁用等）：先取函数包进 then，异常才会落进 catch，
        // 否则 loadHome 会当场中断，连「2.5s 超时放行」的 Promise.race 都来不及建立。
        if (HomeRecent && typeof HomeRecent.ensure === 'function') {
            var ensureRecent = HomeRecent.ensure.bind(HomeRecent);
            recent = Promise.resolve().then(ensureRecent).catch(function (e) {
                console.warn('[boot] 首页最近更新加载失败:', e);
            });
            jobs.push(recent);
        }

        // 继续观看是本地数据；聚合动效的海报属于装饰，不阻塞进入首页
        if (HomeShelves && typeof HomeShelves.ensure === 'function') {
            var ensureShelves = HomeShelves.ensure.bind(HomeShelves);
            Promise.resolve().then(ensureShelves).catch(function (e) {
                console.warn('[boot] 首页聚合内容加载失败:', e);
            });
        }

        if (recent) {
            recent.then(function () {
                if (!homeDone) stage(0.75, '正在整理首页…');
            });
        }

        var timeout = new Promise<void>(function (resolve) {
            setTimeout(resolve, HOME_TIMEOUT_MS);
        });

        Promise.race([Promise.all(jobs), timeout]).then(homeArrived);
    }

    function homeArrived(): void {
        if (homeDone) return;
        homeDone = true;
        stage(0.95, '即将进入…');
        var api = ui();
        if (api && typeof api.homeReady === 'function') api.homeReady();
        // 心跳放到首页就绪之后：既不阻塞进入首页，也不和首页数据请求抢连接
        scheduleHeartbeat();
    }

    function scheduleHeartbeat(): void {
        function run(): void {
            try {
                if (bootWindow.INVITE_AUTH && typeof bootWindow.INVITE_AUTH.ensureHeartbeat === 'function') {
                    bootWindow.INVITE_AUTH.ensureHeartbeat();
                }
            } catch (e) {
                console.warn('[boot] 心跳启动失败:', e);
            }
        }
        if (bootWindow.requestIdleCallback) {
            bootWindow.requestIdleCallback(run, { timeout: 3000 });
        } else {
            setTimeout(run, 800);
        }
    }

    // ---------- 3. 进入首页后后台预加载 ----------
    // 启动屏完全退场后由 index.html 调用。
    function onEntered(): void {
        if (entered) return;
        entered = true;
        // 多等一拍，把首帧渲染和入场动画排在预加载前面
        setTimeout(function () { schedule(preloadNext); }, 400);
    }

    function schedule(fn: () => void): void {
        if (bootWindow.requestIdleCallback) {
            bootWindow.requestIdleCallback(fn, { timeout: 1200 });
        } else {
            setTimeout(fn, 200);
        }
    }

    function preloadNext(): void {
        if (preloadIndex >= PRELOAD_ORDER.length) return;
        var name = PRELOAD_ORDER[preloadIndex++];

        // 私密模式下分类页不可达，跳过它直接继续下一个
        if (name === 'category' && typeof isCategoryPageBlocked === 'function' && isCategoryPageBlocked('category')) {
            schedule(preloadNext);
            return;
        }

        if (!LeLePages || typeof LeLePages.ensure !== 'function'
            || (typeof LeLePages.has === 'function' && !LeLePages.has(name))) {
            schedule(preloadNext);
            return;
        }

        // 串行：上一页的片段 / 样式 / 专属脚本都就绪后，再开始下一页
        var task = LeLePages.ensure(name);
        Promise.resolve(task).then(preloadNext, preloadNext);
    }

    function boot(): void {
        // 此时 DOM 已解析、bundle 已执行，启动屏仍在播入场动画
        start();
    }

    var api: LeLeBootApi = {
        start: start,
        onEntered: onEntered,
        isAuthPassed: function (): boolean { return authDone; },
        isHomeReady: function (): boolean { return homeDone; }
    };

    // 先挂接口再启动：start() 是同步跑的，退场（≥380ms 的定时器）不该依赖「赋值排在 boot() 之后」这种巧合
    bootWindow.LeLeBoot = api;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }

    return api;
})();
