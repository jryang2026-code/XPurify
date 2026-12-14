# XPurify — X 信息流智能净化器

> **English Overview:** XPurify is an open-source, local-first Chrome MV3 extension (BYOK) that filters clickbait hype, implausible tech claims, recycled old-tech farming, AI reply bots, engagement bait, and promoted ads on X (`x.com`) using Google's zero-output-token **Gemini Decisions API (`gemini-decision-1`)**—while protecting genuine first-person engineering content (`✦ Builder`) and providing an optional on-demand Google Search fact-checker and rate-limited Side Panel staging queue.

---

## 核心解决什么问题？

X 的「为你推荐（For You）」和热门推文回复区充斥着大量低信噪比噪音：夸张焦虑标题党、违背常识的伪硬核吹牛、二手搬运旧闻翻炒、AI 自动回复 Bot、引流诱饵与推广广告——而真正有价值的一线工程师开源分享与技术讨论往往被淹没。

**XPurify** 不依赖僵硬的关键词正则，也不粗暴误杀 AI/蓝标开发者，而是结合 **GraphQL 原生数据拦截 + Gemini Decisions 概率校准 + 真工程师保护机制**，帮你在保持零滚动跳动的原生浏览体验下自动降噪。

## 核心架构与特性

### 1. `gemini-decision-1` 零输出 Token 概率打分（Stage 1）
- 直接在 MV3 Service Worker 内调用 `POST /v1beta/decisions`，**0 output tokens**，单条推理延迟约 150–250ms。
- 返回经过校准的 `noul` 概率（`[0.01, 0.99]`）与置信度，支持多维度在单次前向推理内并行评估：
  - **6 大内置负向维度**（均可独立开关与微调阈值）：
    1. **博眼球 / 夸张标题党**（`clickbait_hype`）
    2. **反智 / 违背技术常识吹牛**（`implausible_tech`）
    3. **旧技术装新发现 / 二手搬运翻炒**（`rehashed_old_tech`）
    4. **AI 自动回复 Bot**（`ai_reply_bot`，结合 Snowflake 回复延迟、账号画像与文本模板，豁免人类玩梗/表情图回复与楼主直接回复的对话）
    5. **互动 / 引流诱饵**（`engagement_bait`）
    6. **情绪挑拨 / 水贴推广**（`toxic_shill_slop`）
  - **正向 `✦ Builder` 真工程师保护**（`genuine_builder`）：识别一线开源发布、真实仓库/基准测试、一手调试权衡复盘，自动提高负向触发门槛，防止误杀高信号技术内容。
  - **自定义自然语言规则**：在设置页用自然语言新增任意规则，直接编译为同一次 `gemini-decision-1` 请求中的额外 `noul` 问题，几乎零额外延迟。
- **多模态低清审图**：默认 `low` 分辨率（280 tokens/图，单推最多 2 张，视频仅取封面帧），可随时切换 `off` / `low` / `medium`。
- **智能批处理**：回复区（`TweetDetail`）将主推文与 5–8 条回复打包同批评估，兼顾原帖语境与 Token 摊薄。

### 2. 无损虚拟滚动体验 & `$0` 本地过滤
- **严格遵守 X 虚拟列表不变量**：绝不对 `cellInnerDiv` / `div[role="article"]` / `li` 施加 `display: none`，杜绝滚动回跳与无限重拉。
- **三种隐藏样式**：默认 **~34px 单行折叠条**（显示中文命中原因与概率，提供 `[展开] [信任] [拉黑] [核查]`），同时支持「模糊遮罩标签」与「极简收起」。
- **推广广告 `$0` 本地拦截**：默认直接本地识别并折叠 X 推广广告（仅保留 `[展开]`），**不消耗任何 Gemini 额度，不进入拉黑队列**。
- **关系保护 & 单人例外**：默认保护已关注/互关账号与主帖作者（OP），同时支持对特定已关注的高噪音账号一键开启独立净化；转推按原推作者独立判定。
- **累犯自动升级**：同一非白名单作者被命中达到设定次数（默认 3 次，可配 2–5 次），自动加入本地静音列表（后续 `$0` 成本秒折叠）并推送至侧边栏待审核队列。

### 3. Stage-2 按需联网核查（Google Search Grounding）
- 每条推文（悬停条、折叠条、侧边栏净化日志）均支持手动点击 **「联网核查」**。
- 调用 `POST /v1/interactions`（固定 `store: false` + `google_search` + 可选 `url_context`，可选 `gemini-4-hydrogen` 或 `gemini-3.5-flash-lite`），输出结构化中文结论（基本属实 / 旧闻翻炒 / 夸大失实 / 暂无法证实）、时间线溯源与可点击引用链接。

### 4. 侧边栏控制台 & 账号防风控体系
- **默认零静默风控**：默认只做本地视觉折叠；高置信度 AI 回复机与高频累犯统一进入 **侧边栏「待拉黑队列」** 由用户自主审查。
- **渐进式安全执行**：支持「仅本地屏蔽（0 风控）」、「原生静音（Mute）」与「原生拉黑（Block）」；原生操作通过模拟可见 DOM 菜单或受控临时主页标签页由 X 前端自行签名，内置 **8–20 秒随机抖动**、**15 分钟（5 次）/ 24 小时（25 次）硬上限** 与 **429 / 403 / 挑战页自动熔断器**，附完整操作审计日志。

---

## 本地构建与加载安装

### 环境要求
- Node.js `>= 20`（推荐 Node 22+）
- Chrome / Edge / Brave（支持 Chrome Manifest V3 与 `chrome.sidePanel`）

### 构建步骤
```bash
git clone <your-repo-url>
cd xpurify
npm install
npm run build
```

### 加载到 Chrome
1. 打开浏览器地址栏输入 `chrome://extensions/`。
2. 打开右上角 **「开发者模式（Developer mode）」**。
3. 点击 **「加载已解压的扩展程序（Load unpacked）」**，选择项目根目录下的 **`dist/`** 文件夹。
4. 点击扩展图标 -> **「打开完整设置」**，填入您的 Google AI Studio API Key 并点击 **「测试连接」**。

### 开发与测试命令
```bash
npm run typecheck   # TypeScript 严格类型检查
npm test            # 运行全部 Vitest 单元测试
npm run build       # 构建完整 MV3 dist/ 产物并校验清单与零内联脚本约束
```

---

## BYOK Gemini API 配置与费用估算

1. **获取 Key**：前往 [Google AI Studio](https://aistudio.google.com/) 创建 API Key。
   > **2026 Key 注意事项**：Gemini Decisions API 拒绝无限制的标准 Key，请使用 AI Studio **Authorization Key**，或在 GCP 控制台中将标准 API Key 限制为仅访问 **Generative Language API**。
2. **隐私与隔离**：Key 仅保存在您本地的 `chrome.storage.local`，绝不会发送给任何第三方服务器，也不会注入 `x.com` 页面脚本。详情请参阅 [PRIVACY.md](./PRIVACY.md)。
3. **费用参考**：
   - **Paid Tier（默认推荐）**：`gemini-decision-1` 计费为 **$0.10 / 1M input tokens**（`$0` output tokens）。按每天浏览 ~1,000 条推文（含 `low` 低清缩略图约 500 tokens/条）估算，约 **$0.05/天（~$1.50/月）**；IndexedDB 缓存与本地静音会进一步减少重复调用。
   - **Free Tier（免费模式）**：可在设置页切换至 Free Tier（自动启用纯文本优先与 3–5 条微批处理以适配 50K TPM / 200 RPM 限额）。注意：Stage-2 Google Search 联网核查仅支持 Paid Tier。

---

## 免责声明与商标声明 / Disclaimer & Trademark Notice

- **独立开源项目**：XPurify 为独立开源社区工具，与 **X Corp.（X / Twitter）** 或 **Google LLC（Google / Gemini）** **无任何隶属、合作、背书或赞助关系**。文中提及的 X、Twitter、Google、Gemini 及 Chrome 均为其各自权利人的注册商标。
- **账号风控与使用风险**：本扩展默认仅在本地对页面内容进行视觉折叠与标注，不向 X 发起写操作。侧边栏中提供的可选 X 原生拉黑/静音队列属于实验性辅助功能，仅在用户主动确认后按限速策略执行；任何自动化交互均存在受目标平台风控策略或服务条款（Terms of Service）影响的潜在风险，请审慎使用并自行承担相应责任。
- **AI 判定局限性**：模型概率打分与联网核查结果仅供参考，可能存在误判或漏判，请以原始一手信源与您自身判断为准。

---

## License

Released under the [MIT License](./LICENSE).
