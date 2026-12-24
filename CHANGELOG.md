# 版本记录

以下记录按时间倒序整理了本仓库从 `v2.0.0` 到 `v3.0.0` 的完整演进。`v2.0.0`–`v2.2.0` 的历史 `cnki-internal/` 安装包代码保留在对应 Git 标签与 Release 中。

## [v3.0.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v3.0.0)　静默后台下载、验证自动续跑与知网研学综述闭环（2026-12-24）

### 重大架构升级
- **全新独立 Node.js + Python 混合 CLI & 可移植 Agent Skill**：彻底重写为完全自包含架构，**零第三方 npm 依赖**（Node.js >= 20 原生 `WebSocket` 与 `node:test` + Python 3.9+），不再依赖外部油猴脚本或固定目录硬编码路径；提供统一命令行入口 `bin/cnki-research.js` 与跨工具可移植 Skill（`skill/SKILL.md`）。

### 静默后台下载与人机协作体验
- **后台静默最小化运行 + 同标签防弹窗**：`collect` 与 `download` 默认以最小化方式运行独立隔离 Chrome（`.cnki-profile`）；点击 `#pdfDown` 时临时使用 `target="_self"` 同标签页触发官方 PDF 下载（完整保留 `WriteKrsDownLog()`、`Referer` 与机构会话），彻底解决 macOS 下每下载一篇便弹出新标签并抢占焦点的问题；若隔离浏览器尚未运行则自动在后台拉起。
- **仅在需要登录或滑块时自动弹窗置顶**：当命中首次 `open-browser`、滑块/点选验证（退出码 `3`）或登录拦截/过期（退出码 `4`）时，自动通过 CDP 恢复窗口、切换到验证/登录标签页，并在 macOS 上按 CDP 监听端口精准置顶该隔离 Chrome 进程（不误切日常个人 Chrome），同时发送桌面通知与提示音；如需全程观察可附加 `--visible`。
- **纯被动检测人工通过并自动继续**：新增 `waitForManualCompletion`（默认开启 `--wait-manual`，最长 300s，可用 `--wait-timeout` 调整或 `--no-wait-manual` 关闭）。严守合规底线，绝不触碰或跳过滑块/登录；在用户手动完成后，通过被动观测 `verifySuccess.html`、下载启动事件、验证弹窗关闭、页内验证消失及知网真实登录态徽标，自动将 Chrome 退回最小化并无感续跑剩余队列。

### 单刊追新、严格校验与合规隔离
- **单本期刊最新论文追踪**：`collect` 新增 `--journal`（自动切 `korder=LY` 文献来源并按发表时间 `#PT` 倒序）、`--exact-journal`、`--field`、`--sort`，修复 AJAX 翻页竞态与 `(中英文)` 刊名核心表回退匹配。
- **彻底隔离 `~/Downloads` + 防错配三重核验**：所有下载通过 CDP `Browser.setDownloadBehavior` 隔离至 `projects/<id>/downloads_staging/`；落盘后校验 `%PDF-` 文件头、`pypdf` 有效页数 `> 0` 与**跨篇 SHA-256 重复内容隔离**（疑似重复或加密/损坏 PDF 移入 `quarantine/`，意外非 PDF 原样归档至 `raw_other/`，绝不破解 CAJ/KDH/DRM）。
- **知网真实 DOM 全面加固**：修复预埋隐藏腾讯验证码 `#tcaptcha_transform_dy` 误报、详情页双 `h3.author` 作者与机构混排、`<h1>` 隐藏“附视频”徽标、期刊名尾随点、双 `#pdfDown` 链接、跨标签 `bar.cnki.net/bar/verify` 滑块及页内登录窗识别。

### 知网研学（E-Study）精读与综述准备闭环（路径 B）
- **7 格式题录导入去重**：支持 RefWorks / RIS / NoteExpress / EndNote / CSV / Excel (`.xlsx`) / JSON 自动识别与按 CNKI ID / DOI 合并补全。
- **多学科核心期刊排序与覆盖度审计**：内置北大核心 / CSSCI / CSCD 多学科核心期刊表（支持 `--journals-file` 扩展），按核心级别、主题相关性与日期严格倒序排列，自动生成 `ranked/estudy_import.ris` 与 `estudy_import_refworks.txt`。
- **6 格式研学笔记关联去重**：`import-notes` 支持解析知网研学导出的 `.docx`（表格/段落）、`.xlsx`、`.md`、`.txt`、`.html`、`.json`，严格按 ID / DOI / 精确题名 / 唯一包含匹配，绝不乱绑。
- **一键生成综述准备包**：`review-prep` 产出 `evidence_matrix.csv`（自动回填研究问题/方法/结论/局限/摘录）、逐篇精读卡 `reading_cards/`、按标签聚类的 `thematic_clusters.md`、带溯源锚点 `[cnki_id | note_XXXX | p.N]` 的 `review_outline.md`、GB/T 7714 参考文献与 BibTeX。

### 测试与实测记录
- 全套自动化测试通过 **39 项**（Node.js 21 项含本地 RFC 6455 Mock CDP 服务与自动等待续跑 E2E + Python 18 项），`cnki-research doctor` 7/7 全部通过。
- 已在真实登录知网环境下完成多轮实操验证（含多模态录屏核查、单刊《包装工程》30/30 篇批量下载、《南越木简》20/20 篇多 Agent 核心期刊后台静默下载与滑块自动弹窗测试），详见 [docs/real-scenario-verification-log.md](docs/real-scenario-verification-log.md)。

---

## [v2.2.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v2.2.0)　机构登录预检与后台连续下载

- 用可见的机构授权标志检查会话，排除隐藏控件、选校列表和个人账号登录。
- 同一队列只允许一个下载任务。逐篇处理到队列结束，验证此前已收到的文件，避免重复提交。
- 遇到人机验证交给用户。网站明确限流时暂停整批。记录检索次数、提交尝试、登录和验证弹窗次数。

离线复测通过 64 项。安装包 SHA-256 为 `f7214f54dc53e337eeef48ba940ce5204e708d2f0d580cb9f0e2a14230edece4`。

## [v2.1.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v2.1.0)　知网官方渠道与下载回执

- 移除期刊站点下载模块，使用独立的知网队列。旧的多来源队列保留在原目录。
- 增加题录交叉核对，处理网络首发日期与正式刊期不一致的情况。
- 检查知网 HTTPS 下载域名、收件时间和字节数，再核对文件内容。

离线复测通过 40 项。安装包 SHA-256 为 `d6295ebfcdf1f10ebcd5ca8cad9d0c44fbf241cee66bf46dc3751cf84a65c6e4`。

## [v2.0.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v2.0.0)　后台队列与 PDF 核验

- 用内置浏览器逐篇匹配题名和作者。遇到登录或安全验证时，保留当前任务。
- 保留同名原件，检查 PDF 结构、页数、题录和 SHA-256。
- 分别记录知网、期刊官网和本地文件来源。需要限定知网官网时请使用 v2.1.0 或更新版本。

离线复测通过 35 项。安装包 SHA-256 为 `98cb4e90db196b2af41acb1ad9cfce227dfbf8aae79b01b773dd835960d1c02f`。
