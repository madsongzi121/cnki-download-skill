---
name: cnki-research-suite
description: 合规的知网（CNKI）文献调研、题录合并去重、全学科核心期刊排序审计、知网研学（E-Study）精读笔记导入与主题聚类综述准备（主推路径 B，≤100 篇零下载烦恼），以及可选的官方 PDF 隔离归档下载（遇验证码/登录自动保存断点暂停并通知）。
---

# 知网文献调研、静默下载与综述准备 Skill（v3.0.0）

本 Skill 通过仓库内置 CLI `cnki-research` 驱动全流程，**严禁**手写绕过验证码/风控/DRM 的脚本，**严禁**破解 `.es6`/`.caj`/`.kdh`，**严禁**触碰或删除 `~/Downloads` 下的用户文件。

## 定位 CLI（零硬编码路径）

优先读取环境变量 `CNKI_RESEARCH_HOME`，未设置时以本 Skill 所在目录的上一级目录作为仓库根目录：

```bash
CNKI_HOME="${CNKI_RESEARCH_HOME:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
CLI="$CNKI_HOME/bin/cnki-research.js"
```

## 合规与退出码硬约束（AI 必须严格遵守）

| 退出码 | 含义 | AI 必须采取的动作 |
|---|---|---|
| `0` | 成功 | 继续下一步 |
| `1` | 运行错误 | 读取 stderr / 报告并排查，不盲目死循环重试 |
| `2` | 参数错误 | 修正参数后重跑 |
| `3` | 检测到人机验证 / 滑块 | **立即暂停**，CLI 会自动将隔离 Chrome 窗口置顶弹窗并聚焦到验证标签页（同步发 macOS 通知/提示音）；提示用户手动完成验证后加 `--resume` 续跑。**绝不尝试自动过验证码。** |
| `4` | 未登录 / 登录过期 | **立即暂停**，CLI 会自动将隔离 Chrome 窗口置顶弹窗并聚焦到登录标签页；提示用户用自己的机构账号登录后加 `--resume` 续跑。 |

---

## 主推荐：路径 B — 知网研学精读闭环（≤100 篇，几乎零下载烦恼）

### 1. 环境自检与项目初始化
```bash
node "$CLI" doctor
node "$CLI" init <project-id> \
  --topic "<选题>" \
  --group "词A1,词A2" \
  --group "词B1,词B2"
```

### 2. 导入知网官方批量导出题录（0 滑块，含摘要/关键词/DOI）
用户在知网检索页分批勾选导出 **RefWorks / RIS / NoteExpress / EndNote / CSV / Excel (.xlsx)**：
```bash
node "$CLI" import <project-id> --file /path/to/cnki_export.ris
# 可多次 import 不同检索批次，自动按 CNKI ID / DOI 去重合并
```

### 3. 排序审计并生成「知网研学」导入包
```bash
node "$CLI" rank <project-id> [--journals-file /path/to/core.csv] [--core-only] [--min-year 2020] [--limit 100]
node "$CLI" audit <project-id>
```
`rank` 自动产出专供导入知网研学新建专题的文件：
- `projects/<project-id>/ranked/estudy_import.ris`
- `projects/<project-id>/ranked/estudy_import_refworks.txt`
同时产出 `ranked_catalog.md` / `.csv` / `.json` / `references.bib` / `download_queue.json`。

### 4. 在「知网研学」中在线精读并导出笔记
提示用户将 `estudy_import.ris`（或 `estudy_import_refworks.txt`）导入知网研学专题进行在线精读、划线摘录与批注，建议为笔记打上维度标签以自动归位证据矩阵：
- `#研究问题` / `#方法` / `#结论` / `#局限`
- 以及主题标签（如 `#疼痛管理`、`#服务蓝图`、`#适老化`）

完成后将导出的笔记文件（支持 **`.docx` / `.xlsx` / `.md` / `.txt` / `.html` / `.json`**）交回本地。

### 5. 导入研学笔记并自动关联文献
```bash
node "$CLI" import-notes <project-id> --file /path/to/estudy_notes.docx [--file /path/to/more_notes.xlsx ...]
```
自动按 `CNKI ID` / `DOI` / 精确题名 / 唯一包含匹配关联至项目文献，绝不强行乱绑；重复导入自动去重。

### 6. 生成带溯源锚点的综述准备包
```bash
node "$CLI" review-prep <project-id>
node "$CLI" status <project-id>
```
自动产出：
- `review/evidence_matrix.csv`（自动填入 `research_question` / `methodology` / `key_findings` / `limitations` / `evidence_quotes` 与 `note_tags`）
- `review/reading_cards/*.md`（逐篇内嵌全部研学摘录与批注）
- `review/thematic_clusters.md`（按研学标签自动聚类横向对比）
- `review/review_outline.md`（带引用编号与核心证据的综述写作提纲）
- `review/references_gbt7714.txt`、`review/references.bib`、`review/review_bundle.md`

AI 起草综述时，**每条核心论断必须标注 `[<cnki_id> | note_XXXX | p.<页码>]` 或 `[<cnki_id> | p.<页码>]`**；对 `仅元数据` 或 `未关联笔记` 必须如实预警，不得臆测正文细节。

---

## 补充：路径 A — 官方 PDF 隔离下载与全文提取（含按单本期刊追新）

如少量核心论文或追踪某本期刊最新文献需本地标准 PDF：
- `collect` 与 `download` **默认在后台静默运行**（最小化隔离 Chrome + 同标签页触发 PDF 下载，不跳弹窗、不抢焦点；未启动时自动在后台拉起）；
- 仅在 `open-browser` 首次登录、登录失效（退出码 `4`）或触发滑块/安全验证（退出码 `3`）时**自动弹窗置顶**，并默认进入**被动等待自动续跑**（`--wait-manual`，最长 300s）：用户手动完成滑块/登录后，CLI 自动检测通过状态、自动重新最小化 Chrome 并无感继续剩余队列（若需立即保存断点退出改用 `--no-wait-manual`，全程可见加 `--visible`）。
```bash
node "$CLI" open-browser
# 按指定期刊采集最新 N 篇（自动切「文献来源」并按「发表时间」倒序）：
node "$CLI" collect <project-id> --journal "包装工程" --exact-journal --top-n 30 --max-pages 3 --delay-ms 3000
node "$CLI" rank <project-id>
node "$CLI" download <project-id> --dry-run --limit 10
node "$CLI" download <project-id> --delay-ms 4000
# 如退出码 3/4，Chrome 会自动弹窗置顶；人工处理后加 --resume（自动退回后台静默续跑）
node "$CLI" extract <project-id>
node "$CLI" review-prep <project-id>
```
`caj_only_no_pdf` 绝不尝试破解；`ambiguous_needs_review` 绝不强下第一条；`duplicate_content_suspected` 自动隔离至 `quarantine/`。
