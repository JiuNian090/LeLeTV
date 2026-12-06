/**
 * category 页按需 bundle 的 ESM 入口（阶段 5A-2 垂直试点）。
 *
 * 阶段 2 起 category 页逻辑真正从这里加载：main.ts 不再静态 import，
 * 只有路由第一次进入 #category / 分类页时，page-loader 才会插入本 bundle。
 * 过渡期由 src/services/tmdb.ts 末尾的 window 兼容桥保证未改造模块仍可访问。
 */
import '../../services/tmdb';
import './index';
