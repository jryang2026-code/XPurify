<div align="center">

<img src="public/icons/icon128.png" width="72" height="72" alt="XPurify" />

# XPurify

**给 X (Twitter) 信息流降噪：把吹牛、搬运和 AI 复读机安静折起来，把认真写代码的人留下来。**

[![Release](https://img.shields.io/github/v/release/jryang2026-code/XPurify?style=flat-square&color=1d9bf0)](https://github.com/jryang2026-code/XPurify/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/jryang2026-code/XPurify/ci.yml?style=flat-square&label=CI)](https://github.com/jryang2026-code/XPurify/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981?style=flat-square)](LICENSE)
[![Chrome MV3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285f4?style=flat-square)](public/manifest.json)
[![Gemini Decision 2](https://img.shields.io/badge/Engine-gemini--decision--2-8b5cf6?style=flat-square)](https://ai.google.dev/)

<sub>Local-first, BYOK Chrome extension powered by <b>Gemini Decision 2</b> — collapses clickbait, implausible AI hype, recycled posts, promoted ads ($0), and reply bots on X while protecting genuine builders.</sub>

<br />

<img src="docs/assets/demo.gif" width="900" alt="XPurify 实战演示" />

</div>

---

刷 X 首页越来越累了：满屏都是震惊体标题党、违背常识的 AI 吹牛、把几个月前的开源项目包装成“刚刚发现”，点进评论区还有一堆秒回的 AI 复读机。但时间线上依然有很多认真写代码、做产品、发一手调试复盘的实干派。

不想靠死板的关键词正则一刀切，于是借着零输出 token 的 `gemini-decision-2` 做了这个纯本地运行的 Chrome 插件——帮我把噪音安静折成一行，把真正的干货留下来。

## 它到底能帮你干嘛？

- **折掉噪音，不伤干货（3 档一键切换）**：单次 `gemini-decision-2` 推理（0 output token，约 120–170ms，设置页也保留 `gemini-decision-1` 兼容回退）并行判别 6 类噪音——**反智吹牛、夸张标题党、旧闻新炒/二手搬运、引流诱饵、AI 回复机、情绪引战/喊单**；内置 **轻度 / 平衡 / 洁癖** 3 档一键净化强度，靠 **`✦ Builder`** 正向保护护住真实开源与调试复盘，也专门豁免评论区正常玩梗、表情图和楼主直接回复的对话。
- **低刺激静默灰阶折叠条，绝不跳屏**：不破坏 X 的虚拟滚动列表，命中后压成一条低存在感灰阶单行条，**默认安静隐藏操作按钮、悬停才浮现**（随时点 **展开 / 信任 / 拉黑 / 核查**），不劫持注意力；已关注的人默认自动保护，遇到画风变味的大 V 也能在悬停栏一键 **开启净化**。
- **遇事不决，一键 `🔍 联网核查`**：怀疑某条“史诗级新突破”其实是半年前的旧项目翻炒？随手点一下，按需调用 Gemini Helium + Google Search 查出原始发布时间、一手仓库与可点击引用链接。
- **用大白话写自己的规则 + `$0` 折广告**：不想看“卖提示词付费课”或“独立开发焦虑贴”？在设置页直接写一句中文，零额外延迟编译进同一次判定；顺手在本地以 **`$0` API 成本**折掉 X 官方推广广告，不花一分钱。
- **侧边栏待拉黑队列（零红点打扰 & 安全克制）**：默认**绝不静默自动拉黑**，且**默认关闭扩展图标红点计数**避免数字焦虑（仅熔断异常时提示）。只有累犯或极高置信度 Bot 会进入侧边栏审核队列，勾选后可选 **本地永久屏蔽（0 风控）**，或开启带 8–20 秒随机抖动、15 分钟 / 每日配额硬上限与 429/403 自动熔断的限速原生处理。

## 界面一览

**信息流实景** — `✦ Builder` 干货徽章、34px 折叠条、`$0` 推广广告折叠，以及随时展开的行内联网核查卡片：

<img src="docs/assets/timeline-preview.png" width="900" alt="XPurify 信息流实景" />

**侧边栏控制台** — 左边集中审核高频累犯与待拉黑队列，右边透明查看每条推文的实时判定明细与概率：

<img src="docs/assets/sidepanel-preview.png" width="900" alt="XPurify 侧边栏控制台" />

**设置工作室** — 6 大维度概率滑块、`✦ Builder` 保护权重、自然语言自定义规则与安全风控参数全可微调：

<img src="docs/assets/options-preview.png" width="900" alt="XPurify 设置工作室" />

## 3 步上手

1. 前往 [**Releases**](https://github.com/jryang2026-code/XPurify/releases/latest) 下载 `XPurify-v0.5.0-chrome.zip` 并解压。
2. Chrome 打开 `chrome://extensions/` → 打开右上角 **开发者模式** → 点 **加载已解压的扩展程序**，选中刚解压出来的文件夹。
3. 点扩展图标 → **打开完整设置** → 填入你的 [Google AI Studio](https://aistudio.google.com/api-keys) API Key 点「测试连接」，刷新 `x.com` 即可生效。

> **费用与 Key 提示**：Paid Tier 每天刷 ~1,000 条（含低清审图）约 **`$0.05/天`**（一个月约 `$1.5`，不到半杯咖啡），IndexedDB 缓存和本地静音还会进一步省钱；也支持在设置里切换 **Free Tier** 免费试跑（Stage-2 联网核查仅支持 Paid Tier）。建议使用 AI Studio 默认生成的 **Authorization Key**，或在 GCP 中把标准 Key 限制为 Generative Language API。

<details>
<summary><b>从源码构建 & 架构一览</b></summary>

```bash
git clone https://github.com/jryang2026-code/XPurify.git
cd XPurify
npm install
npm run build      # 生成可直接加载的 MV3 产物到 dist/
```

其他常用命令：`npm run check:version`（校验 `package.json`、`package-lock.json` 与 `public/manifest.json` 版本一致）、`npm run typecheck`（TS 严格检查）、`npm test`（Vitest 全套单测）。

**发布与校验流程（Maintainer / Release）**：

1. 同步更新 `package.json`、`package-lock.json` 与 `public/manifest.json` 到同一 SemVer 版本（例如 `0.4.3`）。
2. 本地执行发布前校验：
   ```bash
   npm run check:version -- v0.4.3
   npm run typecheck
   npm test
   npm run build
   ```
3. 合并到 `main` 后推送对应标签 `git tag v0.4.3 && git push origin v0.4.3`（或在 GitHub Actions 手动触发 **Release** 工作流并填写 `tag`）。工作流会自动校验版本与标签一致性、构建打包 `XPurify-v0.4.3-chrome.zip` 与 `XPurify-v0.4.3-chrome.zip.sha256`、生成 Sigstore Build Provenance 证明并发布 GitHub Release（不会覆盖已发布的 Release）。
4. 下载产物后可用以下方式校验完整性与来源：
   ```bash
   sha256sum -c XPurify-v0.4.3-chrome.zip.sha256
   gh attestation verify XPurify-v0.4.3-chrome.zip --repo jryang2026-code/XPurify
   ```

- **MAIN World Hook (`src/content/main-hook.ts`)**：无侵入拦截 X GraphQL（兼容 Nov 2026 模块化 User Schema、复数转推解包与 Snowflake 时间戳），通过会话 nonce 桥接至隔离脚本。
- **ISOLATED Purifier (`src/content/`)**：虚拟列表安全 DOM 追踪与 34px 折叠渲染（零 `display: none`、零 `.innerHTML`），并在需要时通过可见 DOM 菜单签名执行原生操作。
- **MV3 Service Worker (`src/background/`)**：独占持 Key 直连 `POST /v1beta/decisions` 与 `POST /v1/interactions`（`store: false`），负责批处理、累犯升级、IndexedDB 缓存与 `chrome.alarms` 限速熔断调度。
- **React + Tailwind UI (`src/ui/`)**：Popup 快捷开关、Side Panel 审核控制台与 Options 规则工作室。

</details>

## 隐私与免责

- **纯本地 + BYOK 直连**：没有任何开发者后端、统计埋点或云端存储；API Key 仅保存在本地 `chrome.storage.local`，绝不注入 `x.com` 页面；详见 [PRIVACY.md](PRIVACY.md)。
- **API 层级数据说明**：按 Google 条款，Paid Tier 请求不用于改进模型，Free Tier 可能被用于改进产品；Stage-2 联网核查固定携带 `store: false` 不留存服务端历史。
- **独立开源项目**：与 X Corp. 或 Google LLC 无任何隶属、合作、背书或赞助关系；AI 判定与联网核查仅供参考，请以一手信源为准。
- **风控提示**：默认仅做本地视觉折叠；侧边栏原生拉黑/静音为可选实验功能，仅在用户主动触发时限速执行，请合理使用并遵守平台规则。

Released under the [MIT License](LICENSE).
