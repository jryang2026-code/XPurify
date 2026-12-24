# XPurify 隐私政策 / Privacy Policy

**最后更新 / Last Updated:** 2026-12-20  
**适用版本 / Applies to:** XPurify Chrome Extension (Manifest V3)

---

## 中文版

XPurify 是一款完全在用户本地浏览器运行的开源 Chrome 扩展（BYOK，自带密钥架构）。我们高度重视您的隐私与账号安全：

### 1. 零开发者后端与零遥测

- XPurify **不设任何开发者服务器、后端 API、分析统计、埋点或第三方广告 SDK**。
- 开发者永远无法访问您的 API Key、浏览记录、推文内容、白名单/屏蔽名单或 X 账号凭据。

### 2. 数据流向（BYOK 直连架构）

当您启用扩展并在设置页填入您自己的 Google AI Studio API Key 后：

- **阶段一（实时内容判定）**：扩展仅在浏览器后台 Service Worker 中，将您正在浏览的公开推文正文、精简公开元信息（如账号类型、公开互动数据、回复时间差）及可选的低清配图缩略图（默认 `low` 分辨率，可关闭），直接发送至 Google Gemini Decisions API（`https://generativelanguage.googleapis.com/v1beta/decisions`，默认模型 `gemini-decision-2`，可选回退 `gemini-decision-1`）。
- **阶段二（手动联网核查）**：仅当您主动点击某条推文的「联网核查」按钮时，后台 Service Worker 才会将该条推文内容与扩展链接发送至 `https://generativelanguage.googleapis.com/v1/interactions`（请求固定携带 `store: false`，禁止服务端 55 天对话留存），并调用 Google Search 联网校验。
- **推广广告零外发**：默认本地识别的 X 推广广告（Promoted Ads）在浏览器端直接以 `$0` 成本折叠，**绝不发送至任何外部 AI 接口**。
- **密钥隔离**：您的 Gemini API Key 仅保存在本地 `chrome.storage.local`（不写入 `chrome.storage.sync`，不云端同步），**绝不注入或传递至 `x.com` / `twitter.com` 网页环境或 Content Script**。

### 3. 本地数据存储与一键清除

- **配置与名单**：保存在本地 `chrome.storage.local`（API Key、阈值设置、自定义规则、白名单、本地静音列表、风控配额计数）。配置导出默认自动剔除 API Key。
- **判定缓存与日志**：保存在本地浏览器的 IndexedDB（`xpurify_db`），包含推文判定缓存（默认 72 小时自动过期清理）、联网核查缓存、作者信誉计数、侧边栏待拉黑队列、操作审计日志与每日 Token 费用统计。
- **完全控制权**：您可随时在扩展「设置 -> 数据与维护」中一键清空判定缓存或彻底清除全部本地数据，或直接卸载扩展以移除全部本地存储。

### 4. 关于 Google Gemini API 层级的数据说明

- 请同时参阅 [Google Gemini API 服务条款与隐私说明](https://ai.google.dev/gemini-api/terms)。
- **Paid Tier（付费层级，推荐）**：Google 不会将您的 API 请求数据用于改进其模型产品。
- **Free Tier（免费层级）**：根据 Google 条款，免费层级请求数据可能被用于改进 Google 产品；如果您对此敏感，建议使用 Paid Tier。
- 阶段二联网核查默认开启 `store: false`，避免服务端持久留存交互历史。

### 5. 最小化浏览器权限说明

- `storage`：本地保存您的配置、规则与密钥。
- `sidePanel`：在 X 页面旁提供侧边栏控制台（待拉黑审核队列、净化日志、统计）。
- `alarms`：驱动缓存定时过期清理与批量队列的防风控随机间隔调度。
- `tabs`：将配置变更同步至已打开的 X 标签页，以及在您主动确认执行原生操作时定位页面或打开临时主页标签页。
- Host 权限：仅限于 `x.com`、`twitter.com`（页面净化）、`generativelanguage.googleapis.com`（直连 Gemini API）与 `pbs.twimg.com`（仅在外部 URL 拉图失败时由 Service Worker 兜底转码低清缩略图）。

---

## English Summary

XPurify is a local-first, open-source Chrome MV3 extension using a Bring-Your-Own-Key (BYOK) architecture:

- **Zero Developer Backend or Telemetry**: XPurify operates no developer servers, databases, analytics, crash trackers, or third-party ad SDKs. We never collect, store, sell, or see any user data.
- **Direct User-to-Google API Calls**: Tweet text, compact public metadata, and optional low-resolution media thumbnails (configurable; can be turned off) are sent directly from your browser's MV3 Service Worker to Google's Gemini API (`generativelanguage.googleapis.com`) using your own API key. Promoted ads are handled locally at $0 API cost and never sent externally.
- **Strict Key Isolation**: Your Gemini API key is stored exclusively in local `chrome.storage.local` (never synced via `chrome.storage.sync`) and is never exposed to `x.com` content scripts or page scripts. Configuration exports omit the API key by default.
- **Stage-2 Fact-Check Privacy**: On-demand Google Search fact-checks are triggered strictly on user click and explicitly pass `store: false` to `/v1/interactions` to prevent server-side retention.
- **Local Storage & Deletion**: Cached decisions (TTL-pruned), author reputation counters, staging queue items, audit logs, and usage counters live solely in your browser's local IndexedDB and `chrome.storage.local`. You can wipe caches or all local data in one click from **Options -> Data & Maintenance**, or by uninstalling the extension.
- **Google Gemini API Tier Notice**: Under Google's Gemini API Terms, Paid Tier requests are not used to improve Google products, whereas Free Tier requests may be used by Google per their terms.
