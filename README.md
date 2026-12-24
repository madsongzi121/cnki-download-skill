# cnki-download-skill

**静默后台下载、验证自动续跑与知网研学综述闭环 · v3.0.0**

完全自包含、**零第三方 npm 依赖**（Node.js >= 20 原生 + Python 3.9+）的合规知网（CNKI）文献调研、**后台静默官方 PDF 隔离归档（登录/滑块自动弹窗 + 人工通过后自动继续）**、**知网研学（CNKI E-Study）精读笔记闭环**与综述准备 CLI 及可移植 Agent Skill。

[下载 v3.0.0 发行包](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v3.0.0) · [所有版本](https://github.com/madsongzi121/cnki-download-skill/releases) · [更新日志](CHANGELOG.md) · [Agent Skill 说明](skill/SKILL.md) · [真实知网实测日志](docs/real-scenario-verification-log.md)

---

## 核心特性（v3.0.0）

- **后台静默下载，零弹窗不抢焦点**：`collect` 与 `download` 默认最小化运行独立隔离 Chrome（`.cnki-profile`），通过同标签页触发官方 PDF 下载（不新开标签页、不抢占屏幕焦点；未启动时自动后台拉起）；如需全程观看可附加 `--visible`。
- **仅在登录或滑块时自动弹窗，通过后自动继续**：遇到首次 `open-browser`、滑块/点选验证（退出码 `3`）或登录拦截/失效（退出码 `4`）时，自动将隔离 Chrome 置顶并聚焦至对应标签页 + 发送 macOS 桌面通知与提示音；默认开启**纯被动检测等待（最长 300s）**，你手动完成验证或登录后，CLI 自动检测通过状态、把 Chrome 退回最小化并无感续跑（绝不绕过或触碰验证码；加 `--no-wait-manual` 可改为立即保存断点退出）。
- **单本期刊最新论文追新**：支持 `--journal "包装工程" --exact-journal --top-n 30`，自动切换「文献来源」并按「发表时间」倒序采集。
- **彻底隔离 `~/Downloads` + 三重 PDF 校验**：下载隔离至 `projects/<id>/downloads_staging/`；校验 `%PDF-` 文件头、`pypdf` 页数 `> 0` 与**跨篇 SHA-256 重复内容隔离**（疑似重复或加密 PDF 移入 `quarantine/`，非 PDF 归档至 `raw_other/`，绝不破解 CAJ/KDH/DRM）。
- **路径 B — 知网研学精读与综述闭环（≤100 篇几乎零下载烦恼）**：支持 7 种题录导入去重（RefWorks / RIS / NoteExpress / EndNote / CSV / XLSX / JSON）、全学科核心期刊倒序排序与审计、一键导出知网研学导入包、6 种研学笔记格式（`.docx` / `.xlsx` / `.md` / `.txt` / `.html` / `.json`）高置信度关联去重，以及一键生成证据矩阵、逐篇精读卡、主题聚类、写作提纲与 GB/T 7714 / BibTeX 参考文献。

---

## 环境要求

- **Node.js >= 20**（使用原生 `WebSocket` 与 `node:test`，无需 `npm install`）
- **Python >= 3.9**，安装依赖：`pip install -r requirements.txt`（`pypdf`, `python-docx`, `openpyxl`, `beautifulsoup4`）
- **Google Chrome**（路径 A 浏览器采集/下载时需要；路径 B 纯题录+研学笔记模式无需 Chrome）

---

## 快速开始

### 1. 环境自检
```bash
node bin/cnki-research.js doctor
```

### 2. 路径 A — 后台静默采集、单刊追新与官方 PDF 隔离下载
```bash
# 首次登录机构账号（弹出独立隔离 Chrome；已登录可直接跳过）
node bin/cnki-research.js open-browser

# 初始化项目
node bin/cnki-research.js init bzg_latest --topic "包装工程最新论文追踪"

# 后台静默按指定期刊采集最新 30 篇（自动切文献来源并按发表时间倒序）
node bin/cnki-research.js collect bzg_latest --journal "包装工程" --exact-journal --top-n 30 --max-pages 3 --delay-ms 3000

# 核心期刊排序与下载队列生成
node bin/cnki-research.js rank bzg_latest

# 后台静默下载（全程不跳弹窗；遇滑块/登录自动弹窗置顶，人工通过后自动退回后台续跑）
node bin/cnki-research.js download bzg_latest --delay-ms 4000

# 提取逐页带 [p.N] 锚点的 Markdown 正文并生成综述准备包
node bin/cnki-research.js extract bzg_latest
node bin/cnki-research.js review-prep bzg_latest
node bin/cnki-research.js status bzg_latest
```

### 3. 路径 B — 知网研学精读与综述闭环（≤100 篇主推）
```bash
node bin/cnki-research.js init demo --topic "疼痛管理服务设计" --group "服务设计,交互设计" --group "疼痛,护理"
node bin/cnki-research.js import demo --file /path/to/export.ris
node bin/cnki-research.js rank demo --core-only --min-year 2020 --limit 100
node bin/cnki-research.js audit demo
# 将 projects/demo/ranked/estudy_import.ris 导入知网研学精读做笔记，导出后导入本地：
node bin/cnki-research.js import-notes demo --file /path/to/estudy_notes.docx
node bin/cnki-research.js review-prep demo
```

---

## 作为 Agent Skill 使用（T3 Code / Codex / Claude Code 等）

仓库内 [skill/SKILL.md](skill/SKILL.md) 与 [skill/prompt-template.md](skill/prompt-template.md) 零硬编码路径，直接将仓库目录配置为 `CNKI_RESEARCH_HOME` 或把 `skill/` 挂载至你的 Agent Skills 目录即可使用。

---

## 目录结构

```text
├── bin/cnki-research.js            # 可执行 CLI 入口
├── requirements.txt                # Python 依赖（pypdf / python-docx / openpyxl / beautifulsoup4）
├── config/
│   ├── default.config.json         # 默认安全配置（支持环境变量覆盖）
│   └── journals/core_journals.json # 多学科代表性核心期刊表（可扩展）
├── python/cnki_tools/              # schema / citations / estudy_notes / ranker / auditor / pdf_tools / review_prep
├── src/                            # config / notify / cli / bridges / cdp / cnki / storage
├── skill/                          # 可移植 Agent Skill 与通用提示词模板
├── docs/                           # 真实知网场景实测与修复记录
├── tests/                          # Node（含本地 Mock CDP）与 Python 自动化测试
└── CHANGELOG.md                    # 完整版本演进记录（v2.0.0 – v3.0.0）
```

---

## 版本索引

- [v3.0.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v3.0.0)　静默后台下载、验证自动续跑与知网研学综述闭环（Node.js + Python 独立重构）
- [v2.2.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v2.2.0)　机构登录预检与后台连续下载（历史 `cnki-internal` 架构）
- [v2.1.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v2.1.0)　知网官方渠道与下载回执
- [v2.0.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v2.0.0)　后台队列与 PDF 核验

## 运行测试

```bash
npm test
# 分别运行：
npm run test:node
npm run test:python
```

当前全套自动化测试通过 **39 项**（Node.js 21 项 + Python 18 项），全程基于本地 Mock CDP 与合成 PDF，不访问外网。使用时请严格遵守所属机构和知网数据库授权范围。
