# LeLeTV

<div align="center">
  <img src="image/logo.png" alt="LeLeTV Logo" width="180">
  <br>
  <p><strong>开源学习项目 · 禁止商业用途</strong></p>
</div>

<p align="center">
  <a href="https://leletv.776645.xyz" target="_blank">在线访问</a> ·
  <a href="#-项目简介">项目简介</a> ·
  <a href="#-功能特性">功能特性</a> ·
  <a href="#-邀请码验证系统">邀请码验证</a> ·
  <a href="#-架构说明">架构说明</a> ·
  <a href="#-部署指南">部署指南</a> ·
  <a href="#-更新日志">更新日志</a>
</p>

---

## 📖 项目简介

LeLeTV 是一个自用的在线视频搜索与观看平台，仅用于个人学习与技术研究。核心是一个**纯前端单页应用（SPA）**：聚合 21 个第三方视频采集站 API 完成搜索与播放，通过 **TMDB** 提供分类浏览、影片详情与智能筛选。

部署采用 **Cloudflare Pages + Pages Functions + Workers + D1** 的纯静态 + 无服务器架构，无需自建后端。

### 项目规模

| 指标 | 数据 |
|------|------|
| 源码 | 70 个 TypeScript 模块（`src/`，core / services / ui / pages / router） |
| 第三方库 | 5 个（`libs/`：ArtPlayer / HLS.js / marked / sha256 / JSZip）+ Geist 字体 |
| 样式 | 6 个手写 CSS（`src/styles/` + 页面级样式，无构建步骤） |
| 构建产物 | 5 个 esbuild bundle（core / app / category / settings / player，ESM splitting + 内容哈希） |
| 主题配色 | 11 套预设方案 + 自定义配色 |
| 搜索源 | 21 个内置采集站（11 公开 + 10 隐藏）+ 最多 5 个自定义源，另支持云端下发 |
| 页面 | `src/index.html`（SPA，1220 行）+ `src/pages/player/index.html`（独立播放页，325 行） |
| 数据库 | Cloudflare D1（`invitation_codes` + `devices` + `api_sites`） |
| 代码图谱 | CodeGraph 218 文件 / 6,239 节点 / 23,374 边 |

## ⚠️ 重要声明

- 本项目**仅供个人学习使用**，禁止用于任何商业用途
- 本项目访问控制依赖邀请码系统（Cloudflare D1 + Worker）：**线上部署必须配置**，否则会退化为本地预览模式（邀请码弹窗仅作展示，可直接进入）
- 本项目不存储、上传或分发任何视频内容，所有结果均来自第三方接口
- 如因违反上述规定导致的任何法律问题，使用者需自行承担责任

## ✨ 功能特性

### 首页
- **聚合动效**：收藏影片在首屏流动展示，画布按视口宽度自适应铺满
- **内容板块**：继续观看 + 最近更新的电影 / 电视剧 / 动漫 / 综艺四行，可跳转分类页查看更多
- **简化首页**：设置里可分别关掉聚合动效与内容板块，关掉后首页只剩字标与搜索框并居中
- **导航搜索**：桌面端在导航栏直接展开输入框（导航项不位移），手机端点开搜索层
- 手机端导航入口收在顶栏右侧、只显示图标，把空间留给内容

### 视频搜索
- 聚合 21 个第三方采集站 API，多源并发搜索
- **m3u8 直链播放**：搜索框可直接粘贴 m3u8 播放列表地址，自动识别标题并跳转播放页，跳过聚合搜索
- 搜索结果内存缓存（30 分钟），减少重复请求；切换数据域时自动清空，两个域的搜索结果不会互相命中
- **搜索历史下拉菜单**：点击搜索框展开，输入实时过滤，支持逐条删除与清空
- **搜索框一键清空**：快速清空关键词，兼顾输入法联想与键盘操作
- **结果源过滤标签**：按来源切换结果，标签带实时计数
- **智能排序**：解析片名中的季/部/集序号做数值排序（含「第十二季」等中文数字）
- **结果页分组**：自动分为全部 / 正片 / 其他版本 / 衍生作品 / 相关影片，最佳匹配置顶展示海报、季切换、线路与简介
- **智能负载均衡**：动态评分算法自动选源与故障转移（详见下文）
- **私密内容过滤**：可选开关，密码保护；切换时熄灯后原地换域，页面状态不丢，不重载

### 分类浏览（TMDB）
- **TMDB 元数据**：分类、详情、简介、演员与海报统一来自 TMDB
- 支持 **电影 / 电视剧 / 动漫 / 综艺** 四大类型
- **多维筛选**：类型流派、年份（可折叠）、评分、语言、地区、剧集状态，整块筛选区亦可一键收起
- 8 种排序方式；智能分页（省略号逻辑）+ 响应式网格
- 分类页会记住上次选择的标签，`hidden` 数据域下另存一套

### 视频播放
- 基于 **ArtPlayer + HLS.js**，支持 M3U8 流媒体
- **折叠式线路切换面板**：播放页内展开即可切换资源，标题显示当前播放源名称，渐进式并发测速并显示各线路延迟，不必离开当前页面
- **起播前线路预检**：结果显示最佳匹配时并行探测前几条线路，不可用线路标注并排到最后，默认选线路最多的版本
- **起播失败自动换线**：清单或分片加载失败、长时间没起播时，自动切到同一部片的其他可用线路
- **关灯模式**：侧栏一键把整页压黑只留播放器，点黑色区域或 Esc 开灯，偏好本地记忆
- **上下集切换 / 自动连播**：剧集导航 + 快捷键（Alt + ←/→）
- **相关推荐**：右栏按「同系列其他季 / 续集 → 同版本 → 同类型」推荐当前源里可播的条目，点一下直接换片；宽屏限高内部滚动，竖屏跟随整页下翻
- **广告过滤**：自定义 HLS.js Loader 拦截 M3U8 分片广告
- **手机横屏自动全屏**、**长按二倍速**（鼠标与触摸均支持）
- **进度恢复**：自动保存播放进度，返回时续播
- **Media Session API**：接入系统媒体控制中心
- **Window Controls Overlay**：PWA 模式下的原生窗口控制栏

### 主题与外观
- **主题配色系统**：11 套预设配色方案（主色 + 辅助色，每套自带深色底），支持自定义配色与一键恢复默认，正常/私密模式各保存一套；换色时整套颜色平滑溶合，新色从色盘位置泛出
- **默认方案「霓虹夜场」**：深色底 + 霓虹粉（`#ec4899`）主色
- **首页字标与玻璃材质**：字标高光跟随指针，搜索框与按钮为薄玻璃质感
- **动效可关闭**：全站动画尊重系统「减少动态效果」，设置里另有三档开关；播放中或页面后台时自动暂停以省电
- **设置页自适应排布**：宽屏分栏（数据源占左列、播放与数据管理在右列上下排），窄屏按常用顺序单列堆叠
- 响应式设计、按压反馈、骨架屏、Toast 队列

### 历史与设备
- **观看历史**：自动记录集数与进度（30 秒防抖），今天/昨天/本周/更早分组，最多 50 条
- **设备管理**：显示本邀请码与设备数，查看设备列表并标出当前设备（其他设备只显示所在网段），支持重命名本设备、刷新、退出登录、剔除其他设备，点邀请码即可复制
- **分享**：移动端调起系统分享面板，桌面端复制「站点地址 + 邀请码」文案

### 数据源与缓存
- 设置页可勾选/重置数据源配置，支持导入/导出源列表（文件选择、拖拽或粘贴订阅链接，兼容 LibreTV、TVBOX 等格式，导入自动去重合并），最多添加 5 个自定义采集站
- 数据源列表带状态圆点与来源统计，区分普通 / 私密源以及云端 / 导入来源
- 云端数据源：采集源存放在 D1，可在 `/admin` 面板在线增删改，也能导入源列表（粘贴内容 / 选文件 / 填订阅地址，兼容 LibreTV、TVBOX 等格式，按接口地址合并去重，可标记为私密源），前端启动时自动同步并缓存；内置源也已迁到云端，前端不再硬编码。面板可把任意源「设为默认」，前端按该配置初始化默认选中（未配置时仍取前 6 个普通源；已手动选过源的用户不受影响，点「重置」会重新应用）
- 海报代理：配置了 Worker 时海报统一走 Worker 的 `/img/*` 代理（形状校验 + 边缘缓存 30 天，回访直接命中浏览器缓存），省掉连 `image.tmdb.org` 的跨境握手
- 智能缓存管理：24 小时清理临时数据，保护用户设置与历史
- **首页与导航偏好**：可关闭首页聚合动效、首页内容板块，导航可只显示图标（手机端始终只显示图标）；私密模式下聚合动效与内容板块默认关闭，仍可在设置里手动打开
- PWA 可安装（安卓 Chrome 安装后以 `fullscreen` 沉浸全屏启动，桌面 Chrome 用 `window-controls-overlay`，其余回退 `standalone` / `minimal-ui`），检测到可安装时弹出提示条（iOS / 局域网 http 给出手动步骤）；安装到桌面后状态栏颜色跟随顶部导航栏（同一个实色 `--v2-nav-bg`，运行时以「删旧建新」的方式重插 `theme-color` 节点同步取色，manifest 的 `theme_color` 同值；在 Aira 的桌面安装壳里解析期还会通过其注入桥请求提前重采，缩短刷新时状态栏回到默认浅色的窗口）；页面首帧前就声明 `color-scheme: dark`，安卓系统底部导航栏在支持的浏览器里也会按深色显示；全屏/刘海屏下导航与页脚让出系统安全区、首页各档高度计算扣掉顶部安全区；简洁首页（关闭聚合动效与内容板块）改为按实测「视口 − 导航 − 页脚」动态撑满、页脚直接贴住底边（不再叠加底部安全区留白）；横屏矮屏（高 ≤ 500px）的简洁首页自动收紧字标与间距，不再多出一截滚动
- 启动体验：冷启动全程黑底无白屏，首帧即最终背景，随后字标沿字形一笔书写出来，笔画里带真实加载进度；切换私密模式时复用同一套字标动画（熄灯 → 书写 → 开灯），不再整页重载；添加到主屏后由网页直接接管为同一套动画，不再依赖静态启动图
- 版本更新自动检测，提示后重载生效

## 🔐 邀请码验证系统

项目内置基于 **Cloudflare D1** 的邀请码验证系统，是线上环境的**唯一**访问控制方式：设备指纹 + 心跳机制管理访问权限。登录成功后由 Worker 签发设备令牌，前端所有代理请求凭它放行，令牌随心跳续签，设备被移除后不再续签、到期自然失效。

私密模式另有一把独立口令（`HIDDENKEY`）：首次开启私密模式时输入，换取短时令牌；它与邀请码相互独立，管理员不给口令，用户就进不了私密域。

> **两种模式**：配置了 `TMDB_WORKER_URL` 走线上模式，邀请码校验与设备管理全部生效；未配置时进入**本地预览模式**，邀请码弹窗仅作展示、点「进入」即可，不发送心跳，设置页也不渲染设备与邀请码管理面板。

### 工作原理

```
用户打开页面
    │
    ├── 已登录 ───── 自动校验设备心跳，进入首页
    │
    └── 未登录 ───── 弹出邀请码登录界面
            │
            ├── 普通用户：输入设备名 + 邀请码
            │       │
            │       └── POST /invite/verify
            │               ├── 邀请码无效 ──── 拒绝访问
            │               ├── 邀请码已禁用 ── 拒绝访问
            │               └── 验证成功
            │                       ├── 已有指纹记录 ── 更新活跃时间
            │                       └── 新设备
            │                               ├── 未超上限 ── 注册新设备
            │                               └── 超上限 ──── 移除最久未活跃设备
            │
            ├── 管理员：输入 ADMINUSER + ADMINKEY
            │       │
            │       └── POST /invite/verify
            │               └── 匹配管理员凭证 ── 跳过数据库校验，进入管理员模式
            │
            └── 启动心跳（每 5 分钟）── 更新设备最后活跃时间
```

### 核心机制

| 机制 | 说明 |
|------|------|
| **设备指纹** | 本地随机生成的设备实例 ID 作为主标识；浏览器特征（UA、screen、时区、语言等）叠加设备名生成的软指纹，用于本地数据被清后找回设备身份 |
| **心跳** | 每 5 分钟上报一次，页面 `pagehide` 时补发，维持设备活跃状态；管理员心跳凭滚动管理员令牌续签代理令牌，持续使用不会掉线 |
| **设备上限** | 每个邀请码默认最多 5 台设备，超限自动剔除最久未活跃设备 |
| **持久登录** | 验证信息存入 localStorage，关闭页面无需重新登录 |
| **代理设备令牌** | 登录成功时签发，随心跳续签；代理与私密源接口凭它放行，设备被移除后不再续签 |
| **登录过期处理** | 代理请求返回 401、令牌过期且续签失败、或管理员令牌失效时，统一清除本机会话并弹出登录框提示重新登录，不再停留在“看似已登录”的状态 |
| **私密模式口令** | 与邀请码相互独立的口令；在设置里开启私密模式时输入，换取短时令牌，不写入页面、不落本地磁盘；连续输错 5 次锁定 10 分钟 |
| **邀请码格式** | `LELE-XXXX-XXXX`（排除易混淆字符 O/0/I/1） |
| **管理员登录** | 用环境变量 `ADMINUSER` + `ADMINKEY` 登录，无需额外密码弹窗 |

### 相关文件

| 文件 | 说明 |
|------|------|
| `src/services/invitation.ts` | 指纹生成、验证、心跳、登录状态、管理员 token 计算 |
| `src/services/privacy.ts` | 私密模式口令解锁、隐私令牌存取与过期判断 |
| `src/pages/settings/admin-panel.ts` | 管理员面板：生成/启停/删除邀请码、统计、备注、设备管理 |
| `src/pages/settings/user-devices.ts` | 普通用户设备面板：查看邀请码与设备、重命名、剔除设备 |
| `workers/tmdb-worker.js` | Worker 端 `/invite/*` API（verify / heartbeat / generate / list / toggle / stats / my-devices / remove-device / set-remark / rename-device / delete-code）、`/api-sites` 数据源下发（含 `/api-sites/privacy/unlock` 私密口令解锁）、`/img/*` 海报代理（边缘缓存 30 天）、`/admin` 管理面板 |
| `migrations/001_create_tables.sql` | D1 表结构（`invitation_codes` + `devices`） |
| `migrations/002_add_remark.sql` | 邀请码备注字段 |
| `migrations/003_add_device_signature.sql` | 设备签名字段（同型号设备区分） |
| `migrations/004_add_api_sites.sql` | 云端数据源表 `api_sites`（源名称、接口、私密、启停、排序） |
| `migrations/005_add_api_site_default.sql` | 数据源默认选中标记（`is_default`，面板「设为默认」使用） |

> 本地开发无需自建邀请码服务：`server.mjs` 只提供静态资源、视频代理与 TMDB 代理，邀请码相关请求统一由 `.env` 中的 `TMDB_WORKER_URL` 指向的线上 Worker 处理。

## 🧰 技术栈

| 层 | 技术 | 说明 |
|------|------|------|
| 前端 | HTML5 + CSS3 + TypeScript / JavaScript (ES6+) | 无框架，纯原生 |
| 样式 | 原生 CSS（`src/styles/` 的 variables → base → views，加页面级样式） | CSS 变量驱动主题配色 |
| 播放器 | ArtPlayer + HLS.js | M3U8 播放 + 广告过滤 |
| 构建 | esbuild + Node 脚本 | 5 个 ESM bundle + 版本注入 |
| 本地服务 | Node.js + Express 5 | 静态服务 + 视频代理 + TMDB 代理 |
| 托管 | Cloudflare Pages | 静态资源 |
| 边缘函数 | Pages Functions | HTML 注入 + 视频/图片代理 |
| 无服务器 | Cloudflare Workers | TMDB 元数据代理 + 邀请码 API |
| 数据库 | Cloudflare D1 | 邀请码与设备数据 |
| PWA | Web App Manifest | 可安装为独立应用 |

### 运行时依赖

| 包名 | 版本 | 用途 |
|------|------|------|
| axios | ^1.9.0 | HTTP 请求（服务端代理） |
| cors | ^2.8.5 | CORS 中间件 |
| dotenv | ^16.5.0 | 环境变量加载 |
| express | ^5.1.0 | 本地 Web 服务器 |
| node-fetch | ^3.3.2 | 服务端 fetch |

开发依赖：`esbuild`（打包）、`nodemon`（热重载）、`better-sqlite3`（本地脚本）。

### 第三方前端库

| 文件 | 说明 |
|------|------|
| `libs/artplayer.min.js` | ArtPlayer 播放器核心 |
| `libs/hls.min.js` | HLS.js 流媒体引擎 |
| `libs/marked.min.js` | Markdown 渲染（项目说明页） |
| `libs/sha256.min.js` | js-sha256（HTTP 环境下的 Web Crypto 备用） |

## 🏗️ 架构说明

### 生产部署架构（Cloudflare）

```
用户浏览器
    │
    ├── Cloudflare Pages ─────────── 静态资源（HTML / CSS / JS / 图片）
    │       ├── Pages Functions ──── HTML 注入（HIDDENKEY 哈希、Worker 地址、版本号）+ 首屏模块预加载头（Early Hints）
    │       ├── Pages Functions ──── 视频/图片代理（/proxy/*，鉴权 + 内容类型白名单 + 缓存）
    │       └── Cloudflare D1 ───── 邀请码 + 数据源配置（经 Worker 访问）
    │               ├── invitation_codes ── 邀请码、状态、备注、设备上限
    │               ├── devices ─────────── 指纹、设备名、浏览器、IP、活跃时间
    │               └── api_sites ───────── 云端采集源配置（名称、接口、私密、启停、排序、默认标记）
    │
    ├── Cloudflare Worker ────────── 元数据代理（TMDB）+ 海报代理 + 邀请码 API + 数据源下发
    │       ├── TMDB API v3（首页/分类/详情边缘缓存 24h，搜索缓存 1h）
    │       ├── GET / ────────────── 部署状态控制台（自检密钥与绑定）
    │       ├── /invite/* ────────── 邀请码 API 路由
    │       ├── /api-sites ───────── 云端数据源下发（含默认选中列表；私密源走 /api-sites/hidden）
    │       ├── /img/* ───────────── 海报代理（形状校验 + 边缘缓存 30 天，回访直接命中浏览器缓存）
    │       ├── /sources.json ────── 数据源分享 / 订阅地址（scope=public|hidden|all）
    │       └── /admin ───────────── 数据源管理面板（登录后在线增删改查、导入源列表、设为默认）
    │
    └── 第三方采集站 API ─────────── 视频搜索与播放源（经 Functions 代理）
```

### 本地开发架构

```
用户浏览器
    │
    ├── Node.js + Express（server.mjs，366 行）
    │       ├── express.static ───── 静态资源
    │       ├── GET / ────────────── HTML 注入（版本号、Worker 地址等）
    │       ├── GET /s=:keyword ──── 搜索直达路由
    │       ├── GET /proxy/:url ──── 视频源代理
    │       ├── GET /api/tmdb ────── TMDB 代理（无 Worker 时的回退）
    │       └── GET /api/version ─── 版本号 API
    │
    └── 邀请码 API ───────────────── 由 .env 的 TMDB_WORKER_URL 指向线上 Worker
```

### 构建流程

```bash
npm run build
# ├─ node scripts/generate-version.mjs   # 读取 VERSION.txt，注入 {{LELETV_VERSION}} 与 ?v= 缓存参数
# └─ node scripts/build-bundles.mjs      # 多入口 esbuild.build（splitting）→ dist/，并装配根 index.html
```

打包分组：

| Bundle | 内容 | 引用方 |
|--------|------|--------|
| `leletv-core.*.js` | `src/core-entry.ts`：core 配置/状态/存储、远端源、邀请码、Toast、动效偏好、线路预检 | `index.html` + 播放页 |
| `leletv-app.*.js` | `src/main.ts` + `src/boot.ts`：路由、搜索、首页、UI 与 services | `index.html` |
| `leletv-player.*.js` | `src/ui/player/*` 与播放页依赖 | 播放页 |
| `leletv-category.*.js` | `src/pages/category/entry.ts` | 首次进入分类页时按需加载 |
| `leletv-settings.*.js` | `src/pages/settings/entry.ts` | 首次进入设置页时按需加载 |

> `dist/` 内的文件名带内容哈希，由构建生成（`.gitignore` 已忽略）。入口与共享 chunk 由 metafile 写入根 `index.html` / `src/pages/player/index.html` 的 `modulepreload`；内页片段（`src/pages/*/template.html`）与页面样式（`src/styles/views.css`、`src/pages/settings/style.css`）由 `src/router/page-loader.ts` 在首次进入对应页面时再拉取。

### SPA 页面路由

首页与共享外壳在 `src/index.html` 中（构建装配为根 `index.html`）；其余页面拆为 `src/pages/*/template.html` 片段，首次进入时由 `src/router/page-loader.ts` 按需拉取片段、专属样式与脚本。

| 页面 | 路由 | DOM 容器 |
|------|------|----------|
| 首页（搜索） | `/`、`/s=关键词` | `#page-home` |
| 分类浏览 | JS 切换 | `#page-category` |
| 观看历史 | JS 切换 | `#page-history` |
| 设置 | JS 切换 | `#page-settings` |
| 关于 | JS 切换 | `#page-about` |
| 项目说明 / README | JS 切换 | 独立视图 |
| 播放器 | `/src/pages/player/index.html` | 独立页面 |

### 目录结构

```
LeLeTV/
├── index.html                  # 构建产物：由 src/index.html 装配生成
├── DESIGN.md                   # 设计语言：动效节奏、配色与材质、排版约定
├── PRODUCT.md                  # 产品定位、体验原则与内容边界
├── src/                        # 前端源码（TypeScript + CSS + HTML 片段）
│   ├── index.html              #   SPA 源码（手工编辑）
│   ├── main.ts                 #   应用入口（app bundle）
│   ├── boot.ts                 #   启动编排（鉴权 → 首页 → 进入）
│   ├── core-entry.ts           #   core bundle 入口
│   ├── core/                   #   配置、共享状态、存储、HTTP、加密、时序
│   ├── services/               #   采集站 API、搜索、负载均衡、TMDB 元数据、邀请码、私密口令、主题、观看记录、源导入导出、相关推荐
│   ├── ui/                     #   Toast/模态框、导航、品牌画布、PWA、播放器（ui/player）
│   ├── pages/                  #   首页/分类/历史/设置/关于/项目说明片段、播放页、页面脚本与样式
│   ├── router/                 #   路由、页面按需加载、预取
│   └── styles/                 #   variables / base / views
├── server.mjs                  # 本地开发服务器（Express）
├── service-worker.js           # 已退役的 SW（仅用于注销旧缓存，勿添加逻辑）
├── manifest.json               # PWA Manifest
├── _headers                    # Pages 响应头（缓存策略 + CSP）
├── _routes.json                # Pages Functions 路由排除规则
├── wrangler.toml               # Cloudflare Workers 配置
├── dist/                       # esbuild 构建产物（构建生成，不提交）
├── libs/                       # 第三方库
├── functions/                  # Cloudflare Pages Functions
│   ├── _middleware.js          #   HTML 注入 + modulepreload 预加载响应头
│   └── proxy/[[path]].js       #   视频/图片代理
├── workers/
│   ├── tmdb-worker.js          #   Worker 入口：TMDB 代理 + 邀请码 API + 数据源下发 + /admin 面板
│   └── builtin-sources.json    #   内置采集源种子（汇入 D1 api_sites，前端不再硬编码）
├── migrations/                 # D1 迁移脚本（001 表结构 → 005 默认源标记）
├── scripts/                    # 版本生成、打包、品牌图与启动图生成（scripts/brand）、钩子安装、技能索引同步脚本、测试（scripts/test）
├── image/                      # 品牌 Logo 与图标、启动图（当前启动由页面首帧动画接管，启动图未启用）
├── .agents/                    # AI 技能与规则（技能正文、规则文档、注册表，跨 Agent 共用）
└── .github/                    # Issue 模板与工作流
```

## 🚀 快速开始（本地开发）

```bash
# 克隆项目
git clone https://github.com/JiuNian090/leletv.git
cd leletv

# 安装依赖
npm install

# 配置环境变量
cp .env.example .env
# 编辑 .env：至少填写 TMDB_WORKER_URL（线上 Worker 地址）

# 构建（版本注入 + esbuild 打包）
npm run build

# 启动开发服务器（热重载）
npm run dev
# 访问 http://localhost:8080
```

> 本地开发时邀请码校验、设备管理、TMDB 数据全部由线上 Worker 处理，请确认 `TMDB_WORKER_URL` 指向已部署且配置好环境变量的 Worker。若只想看界面，可以不配该变量：此时进入本地预览模式，免邀请码直接进入，TMDB 数据走本机 `/api/tmdb`（需要 `TMDB_API_KEY`）。

### npm 脚本

| 命令 | 说明 |
|------|------|
| `npm run dev` | nodemon 热重载开发服务器 |
| `npm start` | 生产模式启动 |
| `npm run build` | 版本注入 + esbuild 打包 |
| `npm test` | 运行 `node --test` 单元测试（esbuild 打包测试入口） |
| `npm run typecheck` | TypeScript 类型检查（strict） |
| `npm run check` | 分层 / 体积 / 规则 / 覆盖 / 类型全量校验 |
| `npm run setup:hooks` | 安装 Git 钩子 |

## 📦 部署指南

### 第一步：获取 TMDB API 密钥

1. 访问 [TMDB](https://www.themoviedb.org/) 注册账号并验证邮箱
2. 右上角头像 → **账户设置** → 左侧 **API** → **请求 API 密钥**
3. 选择 **Developer**（免费），填写用途与应用 URL 后提交
4. 复制得到的 **API 密钥 (v3 auth)** 备用

### 第二步：部署 Cloudflare Worker（TMDB 代理 + 邀请码 API）

1. 进入 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **创建 Worker**
2. 命名（例如 `leletv-tmdb-proxy`）并部署
3. **编辑代码**，用 `workers/tmdb-worker.js` 的内容覆盖默认代码，保存并部署
4. 进入 Worker **设置** → **变量**，添加加密变量：

   | 变量名 | 必填 | 说明 |
   |--------|------|------|
   | `TMDB_API_KEY` | 是 | 第一步获取的 TMDB 密钥 |
   | `ADMINUSER` | 是 | 管理员登录设备名（例如 `admin`） |
   | `ADMINKEY` | 是 | 管理员登录邀请码 |
   | `HIDDENKEY` | 否 | 私密模式口令（加密）；同时是代理设备令牌、隐私令牌、分享凭证的签发密钥 |

   也可用 CLI：`npx wrangler secret put TMDB_API_KEY` 等。

5. 绑定 D1 数据库（见下），并将数据库绑定名设为 `INVITE_DB`
6. 记录 Worker 地址（自定义域名或 `*.workers.dev`）

> 验证：浏览器访问 Worker 根路径 `https://你的worker域名/`，会打开「LeLeTV TMDB Proxy」状态控制台，页面会自检 TMDB 密钥与 D1 绑定；也可请求 `https://你的worker域名/?endpoint=configuration`，能返回 TMDB 配置 JSON 即代理正常。

### 第二步（可选）：创建 D1 数据库

1. Cloudflare Dashboard → **Workers & Pages** → **D1** → **创建数据库**（例如 `leletv-invite-db`）
2. 在 D1 控制台按顺序执行 `migrations/` 下的脚本：`001_create_tables.sql`、`002_add_remark.sql`、`003_add_device_signature.sql`、`004_add_api_sites.sql`、`005_add_api_site_default.sql`（`004` 为云端数据源表，未执行时前端自动回退内置源；`005` 为默认源标记，未执行时 Worker 自动降级）
3. 回到 Worker → **设置** → **绑定** → 添加 D1 绑定，**变量名填 `INVITE_DB`**
4. 在 `wrangler.toml` 中补上对应的 `[[d1_databases]]` 配置后重新部署

### 第三步：部署 Cloudflare Pages（前端）

1. Fork 或克隆本仓库到你的 GitHub 账号
2. Cloudflare Dashboard → **Workers & Pages** → **创建应用程序** → **Pages** → **连接到 Git**，选择仓库
3. 构建设置：

   | 项 | 值 |
   |------|------|
   | 构建命令 | `npm run build` |
   | 输出目录 | `/`（项目根目录，`dist/` 是其子目录） |
   | 根目录 | `/`（默认） |

4. 部署完成后，进入 Pages **设置** → **环境变量** → **生产环境**，添加：

   | 变量名 | 必填 | 说明 |
   |--------|------|------|
   | `TMDB_WORKER_URL` | 是 | Worker 地址，**不要带末尾斜杠** |
   | `HIDDENKEY` | 否 | 与 Worker 保持一致；用于校验代理设备令牌，不再注入任何页面 |
   | `CACHE_TTL` / `MAX_RECURSION` / `USER_AGENTS_JSON` / `DEBUG` | 否 | 视频代理行为调优 |

5. 回到 **部署** 列表，对最新部署执行 **重试部署** 让变量生效

> **注意**：`ADMINUSER`、`ADMINKEY`、`TMDB_API_KEY` 属于 **Worker** 的环境变量，不要填到 Pages。

### 验证整个流程

1. 访问 Pages 域名，应弹出邀请码登录界面
2. 用有效邀请码（或 `ADMINUSER` / `ADMINKEY`）登录进入首页
3. 打开 **分类** 页，应能看到 TMDB 分类数据
4. 若分类页空白，先看 Worker 根路径状态控制台是否显示密钥已就绪 → Pages 的 `TMDB_WORKER_URL` 是否填写正确 → Worker 的 `TMDB_API_KEY` 是否生效

## ⚙️ 环境变量

### Worker（生产）

| 变量名 | 必填 | 说明 |
|--------|------|------|
| `TMDB_API_KEY` | 是 | TMDB 密钥（加密） |
| `ADMINUSER` | 是 | 管理员登录设备名（加密） |
| `ADMINKEY` | 是 | 管理员登录邀请码（加密） |
| `HIDDENKEY` | 否 | 私密内容过滤密码（加密） |
| `INVITE_DB` | 是 | D1 数据库绑定名 |

> `ADMINUSER` / `ADMINKEY` 同时用于 Worker `/admin` 数据源管理面板的登录鉴权。

### Pages Functions（生产）

| 变量名 | 必填 | 说明 |
|--------|------|------|
| `TMDB_WORKER_URL` | 是 | Worker 地址 |
| `HIDDENKEY` | 否 | 与 Worker 一致，用于 HTML 注入哈希 |
| `CACHE_TTL` | 否 | 代理缓存秒数（例如 `86400`） |
| `MAX_RECURSION` | 否 | 代理重定向跟随上限 |
| `USER_AGENTS_JSON` | 否 | 代理轮换 UA 列表（JSON 数组字符串） |
| `DEBUG` | 否 | 代理调试日志 |
| `LELETV_PROXY_KV` | 否 | 代理用 KV 绑定（如启用） |

### 本地开发（`.env`）

| 变量名 | 必填 | 说明 |
|--------|------|------|
| `TMDB_WORKER_URL` | 是 | Worker 地址，所有邀请码与 TMDB 请求都走它 |
| `TMDB_API_KEY` | 否 | 仅在使用本地 `/api/tmdb` 回退时需要 |
| `PORT` | 否 | 本地端口（默认 8080） |
| `CORS_ORIGIN` | 否 | CORS 允许源（默认 `*`） |
| `REQUEST_TIMEOUT` | 否 | 请求超时毫秒（默认 5000） |
| `MAX_RETRIES` | 否 | 最大重试次数（默认 2） |
| `CACHE_MAX_AGE` | 否 | 静态资源缓存时间（默认 1d） |
| `USER_AGENT` | 否 | 代理请求 UA |
| `DEBUG` | 否 | 调试模式 |

> 本地**不需要**设置 `ADMINUSER`、`ADMINKEY`、`HIDDENKEY`，这些都在 Worker 端。

## 🗂️ 缓存与版本管理

### 响应头缓存策略（`_headers`）

| 路径 | 策略 | 说明 |
|------|------|------|
| `/*.html`、`/` | `no-cache` | 每次回源校验 |
| `/service-worker.js`、`/CHANGELOG.md`、`/VERSION.txt` | `no-cache` | 必须实时更新 |
| `/manifest.json` | `no-cache` | PWA 启动屏配色更新后需及时生效 |
| `/image/*`、`/libs/*` | `public, max-age=604800, immutable` | 缓存 7 天，配合 `?v=` 失效 |
| `/dist/*` | `public, max-age=31536000, immutable` | 文件名带内容哈希，缓存 1 年 |
| `/src/styles/*`、`/src/pages/*/style.css` | `public, max-age=604800, immutable` | 页面样式，缓存 7 天 |
| `/src/pages/*.html` | `no-cache` | 页面模板，需及时更新 |
| `/*` | CSP | 见 `_headers` 中的 `Content-Security-Policy` |

> `/proxy/*` 与 `/api/*` 不匹配上述规则，走 Cloudflare 默认行为。

### 应用层缓存

| 缓存 | 存储位置 | 有效期 |
|------|----------|--------|
| 搜索结果缓存 | 内存 Map | 30 分钟 |
| 搜索历史 | localStorage | 2 个月 |
| 观看历史 | localStorage | 永久（最多 50 条） |
| 负载均衡统计 | localStorage | 永久 |
| 云端数据源配置 | localStorage | 保留上次成功拉取的结果（首屏先用缓存，随后后台同步最新） |
| 界面偏好（主题配色 / 动态效果 / 首页与导航布局 / 关灯） | localStorage | 永久（正常与私密模式各存一套） |
| 线路预检结论 | sessionStorage | 可用结论 10 分钟，失败结论 1 分钟（失败不长期缓存） |
| 首页「最近更新」 | sessionStorage | 30 分钟（加载失败不写入缓存） |
| 起播换线记录 | sessionStorage | 会话内（最多换 3 次） |
| 临时播放进度 | localStorage | 24 小时自动清理 |
| TMDB 边缘缓存 | Cloudflare 边缘 | 首页/分类/详情 24h，搜索 1h |
| 海报图片（`/img/*`） | Cloudflare 边缘 + 浏览器 | 30 天（immutable，回访不再回源） |

### 版本管理

版本号保存在 `VERSION.txt`（当前 `v4.4.9`），`npm run build` 时由 `scripts/generate-version.mjs` 完成：

1. 替换 HTML 中的 `{{LELETV_VERSION}}` 占位符
2. 为所有 CSS/JS 引用追加 `?v=<版本号>` 缓存参数
3. 更新 `window.__LELETV_VERSION__`

关于页面的更新日志从 `/CHANGELOG.md` 实时拉取渲染。

## 📝 更新日志

> 最近 3 条，完整历史见 [CHANGELOG.md](CHANGELOG.md) 或站内「关于」页面。

### v4.4.9 (2026-12-25)
- 🔧 修复 手机上关闭首页「聚合动效」与「内容板块」后，页脚文字离屏幕底边太远的问题：页脚现在直接贴住底边，标题区按「视口 − 导航 − 页脚」实测动态撑满，其他机型/安全区/地址栏变化下也不会溢出

### v4.4.8 (2026-12-25)
- 🔧 修复 关闭首页「聚合动效」与「内容板块」后，全屏打开（系统状态栏/手势条区域）时首页底部仍会超出屏幕、需要下滑才能看全并出现滚动条的问题
- 🔧 修复 手机横屏时，关闭聚合动效与内容板块的首页底部超出屏幕、出现滚动条的问题

### v4.4.7 (2026-12-24)
- ✨ 新增 安装到桌面的应用在安卓 Chrome 上改为全屏启动：系统状态栏和导航栏收起，从屏幕边缘滑动可临时呼出；桌面端仍保持原来的窗口形态

<p align="center"><a href="CHANGELOG.md"><strong>更多更新日志 →</strong></a></p>

## 🤖 代码图谱与 AI 集成

项目已建立代码知识图谱（CodeGraph），便于人（和 AI）快速理解与安全改动：

| 工具 | 能力 | 规模 |
|------|------|------|
| **CodeGraph** | 符号查询、调用链、影响范围 | 117 文件 / 3,452 节点 / 14,493 边 |

常用命令：

```bash
codegraph query search          # 搜索符号
codegraph callers searchByAPIAndKeyWord
codegraph impact shareInviteInfo
codegraph sync                  # 刷新索引（发版前先跑）
```

相关说明文件：`AGENTS.md`、`CLAUDE.md`，以及 `.agents/skills/`、`.agents/rules/` 下的技能与规则。

## 📄 免责声明

本项目仅作为学习工具，不存储、上传或分发任何视频内容，所有视频均来自第三方 API 接口提供的搜索结果，如有侵权请联系相应内容提供方。

本项目开发者不对使用本项目产生的任何后果负责，使用时请遵守当地法律法规。

## 📮 联系方式

如有功能建议或问题，欢迎[联系作者](mailto:jiunian090@gmail.com)。

## 📜 许可证

本项目采用 [PolyForm Noncommercial License 1.0.0](LICENSE)。

**一句话说明：源码公开，任何人都可以自由阅读、学习、修改、分享，但不得用于任何商业用途。**

| | |
|---|---|
| ✅ 允许 | 个人学习、研究、实验、私人娱乐、业余项目；慈善机构、教育机构、公共研究机构、公共安全与卫生机构、环保组织、政府机构内部使用（无论资金来源） |
| ❌ 禁止 | 任何商业用途：对外提供收费服务、靠广告或引流变现、作为商业产品的一部分、为客户部署交付等 |
| 📎 分发要求 | 分发任何副本或其修改版时，必须一并提供本许可证全文或它的 URL，并保留版权声明 |
| ⚠️ 说明 | 非商业许可**不符合 OSI 对"开源"的定义**（OSI 要求不限制使用领域），因此本项目属于**源码公开（source-available）**项目 |

版权归原作者所有。若你需要商业授权，请先联系作者取得书面许可。
