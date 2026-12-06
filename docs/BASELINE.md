# 构建体积基线

> 生成命令：`node scripts/analyze.js`
>
> 版本：`v4.3.1`
>
> 生成时间：2026-12-06

## 口径说明

- **入口**：esbuild 入口文件体积（不含 import 的共享 chunk）。
- **闭包**：入口及其静态 import 的全部 chunk（按 metafile 递归、去重）。
- **首屏**：`leletv-core` + `leletv-app` 闭包并集，共享 chunk 只计一次。

## 总览

| bundle | 首屏 | 入口 | 闭包 | 产物 |
|---|---|---|---|---|
| `leletv-core` | 是 | 27.3 KB | 49.0 KB | dist/leletv-core.3T6TZC3E.js |
| `leletv-app` | 是 | 139.8 KB | 211.8 KB | dist/leletv-app.ADQLBXAF.js |
| `leletv-category` | 否 | 22.9 KB | 49.6 KB | dist/leletv-category.34VID2HC.js |
| `leletv-settings` | 否 | 45.0 KB | 45.2 KB | dist/leletv-settings.VMF44BHR.js |
| `leletv-player` | 否 | 68.1 KB | 117.9 KB | dist/leletv-player.TZQT3V24.js |
| **首屏 core + app** | 是 | — | **242.9 KB** | 共享 chunk 去重 |

## 共享 chunk

| chunk | 体积 |
|---|---|
| `dist/chunks/chunk-WCZOBEC4.js` | 6.9 KB |
| `dist/chunks/chunk-LFBVMO3B.js` | 19.1 KB |
| `dist/chunks/chunk-Z7URRTGG.js` | 3.8 KB |
| `dist/chunks/chunk-YUKXFEII.js` | 31.3 KB |
| `dist/chunks/chunk-LCJJCGIV.js` | 7.1 KB |
| `dist/chunks/chunk-NQPQKJZW.js` | 3.6 KB |
| `dist/chunks/chunk-MGHVVJIA.js` | 3.8 KB |
| `dist/chunks/chunk-DWOYCZYJ.js` | 0.2 KB |
