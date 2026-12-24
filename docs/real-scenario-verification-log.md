# 真实知网（CNKI）场景实操与多模态录屏检查记录

- **实操时间**：2026-12-24
- **测试工具**：T3 Code 共享预览浏览器（`preview_*` + `preview_recording_start/stop`）+ 本地 CLI `bin/cnki-research.js`
- **合规声明**：全程在可见浏览器内正常交互，未进行任何验证码绕过、反爬对抗或 DRM/加密格式破解；遇到未登录拦截时立即如实记录并停止。

---

## 一、真实场景操作步骤与录屏时间轴（经多模态逐帧核查）

| 录屏时间 | 实操步骤 | 页面/系统观测结果 |
|---|---|---|
| `00:00–00:33` | 打开 `https://www.cnki.net/`，检查登录态并在主题框输入 `疼痛管理 服务设计` | 首页正常加载；右上角显示 `机构登录 / 个人登录`（T3 预览独立 Profile 未登录）。 |
| `00:46–01:26` | 点击「检索」进入 `kns.cnki.net` 结果页，实时运行 `src/cnki/selectors.js` 探测 DOM | 页面正常渲染 2 条硕士论文结果，**但旧版选择器误报 `hasVerify: true`**（见问题 #1）。 |
| `01:33–02:06` | 导航至 `服务设计 医疗` 结果页（共 1,395 条，首屏 20 篇含 7 篇核心期刊） | 应用修复后的 `isTrulyVisible` 验证：`hasVerify: false`、`rowsCount: 20`、`hasNextPage: true`，20 篇的 `database`/`filename`/`detailUrl` 全部精准提取。 |
| `02:13–03:53` | 进入第 11 篇《装饰》真实详情页（`CJFQ:ZSHI202608016`），实时运行详情页选择器 | 现场暴露出 **4 处详情页真实 DOM 偏差**（见问题 #2～#5）；现场修复 `selectors.js` 后复测，所有字段 100% 精准提取（含 `issue: "08"`, `pages: "109-115"`, `doi`, `fund`, `keywords`, `abstract`）。 |
| `04:00–04:46` | 返回结果页点击 `#selectCheckAll1`（全选） | 工具栏正确变为 `已选 20`。 |
| `05:06–05:33` | 悬停「导出与分析」→「导出文献」二级菜单 | 菜单正常展开，确认官方提供 `知网研学（原E-Study）`、`Refworks`、`EndNote`、`NoteExpress`、`BibTex`、`自定义` 等导出项。 |
| `06:06–06:26` | 点击 `Refworks` 触发官方导出 | 因当前浏览器 Profile 未登录，知网在右上角弹出**页内登录窗**（`账号登录 / 短信登录 / 登录即同意中国知网使用协议`），未跳转 `login.cnki.net`（见问题 #6）。 |
| 后续终端步骤 | 将采集到的 20 篇真实知网数据 + 《装饰》详情元数据与研学笔记样例输入 `cnki-research` CLI | 完整跑通 `init` → `import` → `rank` → `audit` → `import-notes` → `review-prep` → `status`，所有产物落盘至 `projects/live_demo_service_design/`。 |

---

## 二、真实场景暴露并现场修复的 6 个问题

| # | 严重度 | 真实场景暴露的问题 | 根因分析 | 已落地的修复 |
|---|---|---|---|---|
| 1 | **致命** | 正常无验证码的检索页与详情页均被误判为 `hasVerify: true` | 知网页面默认在 DOM 预埋 `#tcaptcha_transform_dy`（`opacity: 0; top: -1000000px`），旧版 `isVisible` 未检查祖先 `opacity` 与 `checkVisibility()`，且 `body.innerText` 含其隐藏文案 | 重写 [selectors.js](../src/cnki/selectors.js) 的 `isTrulyVisible`（`checkVisibility` + 祖先链 `display/visibility/opacity` + 视口范围检查），活页复测 `hasVerify: false`。 |
| 2 | **高** | 详情页作者混入机构名且带数字上标，机构数组为空 `[]` | 知网把作者（`h3#authorpart`，含 `<sup>1</sup>`）和机构（第二个 `h3.author`）都标为 `class="author"` | 改用 `#authorpart` 与其余 `.wx-tit h3` 分离提取，并移除 `<sup>` 与 `1.` 编号前缀；活页复测 `authors: ["陆祥熠","方晓风"]`，`institutions: ["上海大学上海美术学院","清华大学美术学院"]`。 |
| 3 | **中** | 详情页标题尾随隐藏徽标 `"附视频"` | `<h1>` 内嵌 `<span id="corr-video" class="type" style="display:none">附视频</span>`，`textContent` 会一并读出 | 提取前克隆节点并移除 `.type` 及隐藏子节点，活页复测标题干净。 |
| 4 | **中** | 详情页期刊名带尾随点 `"装饰 ."`，导致核心期刊表漏匹配 | `.top-tip a.publication-name` 文本为 `"装饰 ."` | 优先读 `title` 属性并剥离尾部 `[.·。\s]+`，同步从 `.top-tip` 解析 `volume/issue/pages`；Python `normalize_journal_name` 也加尾点清洗。 |
| 5 | **高** | 详情页存在两个 `#pdfDown`（一显一隐） | 浮动顶栏与正文栏各有同 ID 链接，`querySelector('#pdfDown')` 可能点到隐藏元素 | 改为优先选取 `isTrulyVisible(el)` 为真的 `#pdfDown` / PDF 下载链接。 |
| 6 | **中** | 未登录点击导出/下载时知网弹**页内登录框**而非跳转 `login.cnki.net` | 旧版 `needsLogin` 仅检查 URL 和 `请先登录` 文案，未识别页内 `账号登录/短信登录/登录即同意中国知网使用协议` 弹窗 | 在 [selectors.js](../src/cnki/selectors.js) 新增 `detectVisibleLoginModal()` 捕获可见页内登录弹窗。 |

---

## 三、真实数据 CLI 运行结果（`projects/live_demo_service_design/`）

- 采集与入库：`20` 篇真实 2026 年知网文献（含 18 篇期刊 + 2 篇硕士论文）
- 排序分级：命中核心期刊 **7 篇**（《包装工程》2、《机械设计》2、《家具与室内装饰》1、《装饰》1、《中国医院管理》1），自动生成 `ranked/estudy_import.ris` 与 `ranked/estudy_import_refworks.txt`
- 笔记关联与综述准备：`import-notes` 精准关联 2 条笔记至《装饰》论文（`matched: 2, unmatched: 0`），`review-prep` 完整生成 `evidence_matrix.csv`、`reading_cards/`、`thematic_clusters.md`、`review_outline.md`、`references_gbt7714.txt`、`references.bib`、`review_bundle.md`。
- 自动化回归：`npm test`（Node 18/18 + Python 17/17）全量通过。

---

## 四、后台静默下载 + 登录/滑块自动弹窗实测记录

- **需求背景**：在独立隔离 Chrome（`.cnki-profile`）批量下载时，原本点击 `#pdfDown`（自带 `target="_blank"`）会为每篇论文打开新前台标签页，导致 macOS Chrome 不断从最小化状态被拉起、抢占屏幕焦点。
- **核心改进**：
  1. [browser.js](../src/cdp/browser.js)：新增 `minimizeBrowserWindow`（CDP `Browser.setWindowBounds({ windowState: "minimized" })`）、`revealBrowserWindow`（还原 `windowState: "normal"` + `Target.activateTarget` + macOS 按 CDP 端口精准定位 PID 并用 `NSRunningApplication.activateWithOptions` 置顶，不误切日常个人 Chrome），以及未启动时自动在后台拉起隔离 Chrome。
  2. [selectors.js](../src/cnki/selectors.js) & [downloader.js](../src/cnki/downloader.js)：点击 `#pdfDown` 时临时切换 `target="_self"` 同标签页触发官方下载（不新开标签页、不触发窗口激活，仍完整保留 `WriteKrsDownLog()` 与 `Referer`）；同步监听 `Target.targetCreated/InfoChanged`、`Page.frameNavigated` 与周期性页内 DOM 探测（覆盖新标签滑块 `bar.cnki.net/bar/verify`、同标签跳转 `kns.cnki.net/verify/home` / `login.cnki.net` / `fsso.cnki.net` / `passport.cnki.net` 以及页内登录弹窗）。
  3. [cli.js](../src/cli.js) & [default.config.json](../config/default.config.json)：`collect` 与 `download` 默认启用 `backgroundMode: true`（静默最小化运行，支持 `--visible` 覆盖），仅在 `open-browser`、退出码 `3`（滑块/验证）或退出码 `4`（登录）时自动弹窗置顶并发送桌面通知。
- **真实 Chrome 实测结果**：
  1. **静默连续下载 2 篇真实期刊 PDF**（`CJFQ:XXDL202624032`、`CJFQ:SDDZ202611035`）：2/2 `ok`（3 页、4 页），下载前后标签数均为 `4`（未新增标签页），窗口状态全程保持 `minimized`，应用状态 `active: false`（零弹窗、零抢焦点），`windowRevealed: false`。
  2. **`open-browser` 唤醒最小化窗口**：对已最小化的 Chrome 运行 `open-browser` 返回 `alreadyRunning: true, revealed: true`，窗口状态由 `minimized` 切换为 `normal` 且 `active: true`；再次运行默认后台模式即自动退回 `minimized`。
  3. **全新未登录 Profile 自动拉起 + 真实知网验证自动弹窗**（临时隔离端口）：CLI 自动后台拉起 Chrome 访问详情页，触发知网真实 `kns.cnki.net/verify/home` 验证拦截，立即保存断点、返回退出码 `3`、`windowRevealed: true`，窗口自动恢复为 `normal` 并 `active: true` 置顶聚焦到验证页。
- **全套自动化回归**：`npm test`（Node 20/20 + Python 18/18 = 38/38）与 `npm run doctor`（7/7 `[PASS]`）全量通过。
