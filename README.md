# ArcGIS Vue

Vue 3 + TypeScript + Vite + `@arcgis/core`（ESM 方式，无需 esri-loader / webpack）。

## 功能

- **2D 地图**（`/`）：基于 `MapView` 的二维底图浏览
- **3D 飞行动画**（`/flight-3d`）：`SceneView` 三维场景，北京 → 上海飞行动画、行政区划高亮（呼吸灯脉冲效果）

## 快速开始

```bash
pnpm install
pnpm dev      # 启动开发服务器 http://localhost:5173
pnpm build    # 类型检查 + 生产构建
pnpm preview  # 预览构建产物
pnpm lint     # ESLint 检查
pnpm format   # Prettier 格式化
pnpm audit    # 依赖漏洞审计（走官方 registry）
```

要求 Node.js ≥ 22。

## 环境变量

复制 `.env.example` 为 `.env` 并配置（免费申请：https://console.tianditu.gov.cn）：

```ini
VITE_TIANDITU_KEY=你的天地图Key
```

- 配置后：3D 页面加载天地图影像底图 + 中文地名注记；建议在天地图控制台绑定部署域名
- 未配置时：3D 页面回退到 ArcGIS 卫星底图

> ⚠️ `VITE_` 前缀的变量会被编译进前端产物，天地图 Key 属于公开的客户端 Key，
> 不能当作服务端密钥。请在天地图控制台设置域名白名单；一旦 Key 曾提交到仓库或公开产物中，应立即重置。

## 安全加固

- **依赖审计**：`pnpm audit` 默认走 npm 官方 registry（本项目全局 registry 可能是镜像站，镜像站不提供 audit 接口）。
  CI 会在每次推送时执行 `--audit-level=high` 审计。
- **传递依赖覆盖**：见 `pnpm-workspace.yaml` 的 `overrides`，用于修复上游未及时发版的传递依赖漏洞。
- **第三方数据**：行政区划 GeoJSON 来自 `geo.datav.aliyun.com`，已做超时、响应体大小上限、经纬度范围与几何结构校验，
  异常数据会被丢弃而不是进入渲染流程。
- **部署响应头**：建议在网关层补充以下响应头（ArcGIS SDK 依赖 Worker / wasm，CSP 需按实际资源调整）：

```nginx
add_header X-Content-Type-Options nosniff always;
add_header X-Frame-Options SAMEORIGIN always;
add_header Referrer-Policy strict-origin-when-cross-origin always;
add_header Permissions-Policy "geolocation=(), microphone=(), camera=()" always;
```

## 技术栈

| 依赖 | 用途 |
| --- | --- |
| Vue 3.5 + vue-router 5 | UI 框架与路由（视图级懒加载） |
| @arcgis/core 5.x | ArcGIS Maps SDK（本地 ESM 引入，主题样式与 SDK 版本一致，勿用 CDN 旧版 CSS） |
| Vite 8 | 构建工具，ArcGIS SDK 按模块拆 chunk + gzip/brotli 预压缩 |
| ESLint 9 + Prettier | 代码规范（flat config） |

## 项目结构

```
src/
├── composables/useEsriView.ts   # 地图/场景视图初始化与销毁的 composable
├── map/geojson.ts               # 行政区划 GeoJSON 类型与工具
├── map/tianditu.ts              # 天地图 WMTS 底图图层构建
├── views/Map2D.vue              # 2D 地图页
├── views/Map3D.vue              # 3D 场景页（飞行/高亮）
├── router/index.ts              # 路由
└── main.ts                      # 入口（含 ArcGIS 主题 CSS 导入）
```

### 鸣谢

感谢 [JetBrains](https://www.jetbrains.com/?from=arcgis-vue) 对该项目的大力支持，特别感谢。

<img src="https://resources.jetbrains.com/storage/products/company/brand/logos/jb_beam.png" alt="JetBrains 徽标（主要） logo." style="width: 200px;">
