/**
 * 导航栏配套：状态栏颜色跟随导航栏（阶段 2 从 index.html 内联脚本抽出的模块）。
 *
 * 导航栏底色是实色 --v2-nav-bg（src/styles/variables.css 单一真源）。
 * 手机装到桌面后（standalone）：Android 用 <meta name="theme-color"> 给状态栏上色，
 * iOS 的 black-translucent 则让状态栏透明叠在页面顶部、直接透出导航栏的底色。
 * 注意：Chrome Android 以及部分安卓安装壳（如 Aira）对「已存在 meta 的 setAttribute」
 * 不会重新取色，只有节点被重新插入才会刷新状态栏。所以这里每次都是删旧建新，
 * 而不是改 content；启动时同步一次，从后台 / bfcache 回来时再同步一次。
 *
 * Aira（鸿蒙）的安装壳在页面开始加载时会清空上一页的取色状态，等加载结束再延迟重采，
 * 这段时间状态栏会回到浏览器默认的浅色。它有一个注入到页面的内部桥
 * __airaUserScriptNativeBridge.pageChromeThemeSignal，可以让它提前重新采样
 * （非公开接口：不存在或改名时静默跳过，不影响其他浏览器）。
 */

interface AiraThemeSignalBridge {
    pageChromeThemeSignal?: (payloadJson: string) => void;
}

function notifyAiraThemeChanged(): void {
    try {
        const bridge = (window as unknown as { __airaUserScriptNativeBridge?: AiraThemeSignalBridge })
            .__airaUserScriptNativeBridge;
        if (bridge && typeof bridge.pageChromeThemeSignal === 'function') {
            bridge.pageChromeThemeSignal('{"reason":"theme-change"}');
        }
    } catch {
        /* Aira 不存在或桥不可用：忽略 */
    }
}

export function syncThemeColor(): void {
    const old = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const navBg = getComputedStyle(document.documentElement).getPropertyValue('--v2-nav-bg').trim()
        || old?.getAttribute('content')
        || '#0D0D0E';
    old?.remove();
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = navBg;
    document.head.appendChild(meta);
    notifyAiraThemeChanged();
}

syncThemeColor();
window.addEventListener('pageshow', syncThemeColor);
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncThemeColor();
});
