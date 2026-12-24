/**
 * 导航栏配套：状态栏颜色跟随导航栏（阶段 2 从 index.html 内联脚本抽出的模块）。
 *
 * 导航栏底色是实色 --v2-nav-bg（src/styles/variables.css 单一真源）。
 * 手机装到桌面后（standalone）：Android 用 <meta name="theme-color"> 给状态栏上色，
 * iOS 的 black-translucent 则让状态栏透明叠在页面顶部、直接透出导航栏的底色。
 * 启动时把 CSS 变量写进 meta，以后改 CSS 就能让状态栏跟着导航栏走。
 */

export function syncThemeColor(): void {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) return;
    const navBg = getComputedStyle(document.documentElement).getPropertyValue('--v2-nav-bg').trim();
    if (navBg) meta.content = navBg;
}

syncThemeColor();
