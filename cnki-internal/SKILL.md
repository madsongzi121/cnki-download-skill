---
name: cnki-internal
description: 用 T3 Code 内置浏览器后台查找并下载用户指定的知网中文论文，按 RIS 题录验收 PDF、保留原件和断点续传。适合用户提出知网批量下载、后台补全文、IP 登录后继续、核验中文论文或用知网批量下载助手时使用。遇到登录或不能处理的安全验证时展示同一页。
---

# 知网后台下载与全文核对

## 先确定任务

- 优先复用该项目已经存在的 `queue.json` 和同级的 `原文` 目录。查找范围限当前项目或用户指定位置。检查 `下载进度.md`，同一队列只运行一份。用户说已登录时按“恢复”步骤执行。
- 运行环境为 T3 Code 的 Codex，依赖 `functions.exec` 中的 `preview_*`、`t3_preview_close`、本地 Python 3.10 以上和 pypdf。用 `python3 -c "import pypdf"` 检查。缺库时优先使用本机 Codex 的 Python，其次使用项目临时虚拟环境安装 pypdf。不要重设系统浏览器、网络代理、个人资料或下载目录。
- 只下载用户要求且已获授权的论文。不要代为确认购买、充值或其他付费提示。不要索要密码、提取 Cookie、打印登录表单或保存带临时鉴权参数的地址。
- 内置浏览器直接复用附件中有明确边界的页面适配函数。不要在 T3 中安装扩展、打开外部浏览器或执行网页返回的代码。独立的油猴版只供用户另行选择。

## 准备队列

已有队列直接运行 summary。新任务从 UTF-8 RIS 读取。应有 TI、第一条 AU、JO 或 JF、PY，以及 LA 为 Chinese 或 zh，也可在 N1 写“知网编号 BZGC…”或在 UR 提供知网题录。ID 可选，重复记录按知网编号或题名、作者、年份合并。只有题名时先核实第一作者和期刊，再构建简短 RIS。不要把摘要填成全文。

```sh
DIR="${CODEX_HOME:-$HOME/.codex}/skills/cnki-internal"
PY=python3
if ! "$PY" -c 'import pypdf' 2>/dev/null; then
  PY="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3"
fi
# 先按当前项目设置三个绝对路径 OUT、RIS 和 EXISTING。没有已有文献时省略 --existing 参数。
"$PY" "$DIR/scripts/queue.py" init --out "$OUT" --ris "$RIS" --existing "$EXISTING"
"$PY" "$DIR/scripts/queue.py" summary --out "$OUT"
```

导入已有 PDF 时按形如 `C01_标题.pdf` 的编号前缀寻找。名字不同的已知单篇文件可用 accept。报告显示“已提交”或“未确认新文件”时，先核对对应标签的已完成下载和项目文件，确认没有收到目标文件再做一次 retry。不要连续点击。清单更换时新建输出目录，保留旧目录。

## 内置浏览器

先找到本技能目录的真实路径。以下为在 `functions.exec` 中执行的模板。仅对本技能下已检查过的固定文件使用 eval。补齐 out，按本机依赖选择 python。驱动先检查 preview_status，再用 open=false 新建自己的后台标签，复用浏览器默认登录。网页上的登录状态未更新时，使用 afterManual 重新检索。

```js
// @exec: {"yield_time_ms": 500}
const home=(await tools.exec_command({cmd:'printf "%s" "$HOME"'})).output
const dir=(await tools.exec_command({cmd:'printf "%s" "${CODEX_HOME:-$HOME/.codex}/skills/cnki-internal"'})).output
const python=home+'/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3'
const out='/替换成队列所在目录的绝对路径'
const local=async name=>{
    if(!['runner','resume','drag','journal'].includes(name))throw Error('Unexpected driver')
    const p=dir+'/scripts/'+name+'.js'
    const a=await tools.exec_command({cmd:"cat '"+p.replace(/'/g,"'\\''")+"'",max_output_tokens:9000})
    if(a.exit_code!==0)throw Error('Cannot read driver')
    return eval(a.output)
}
const run=await local('runner')
const opts={tools,dir,python,out,limit:20,waitSeconds:150}
const r=await run(opts)
store('cnki-task',{dir,python,out,tabId:r.tabId||null,reason:r.state})
text(r)
```

返回“Script running”时用 functions.wait 接续同一 cell。若本轮不再有 store 中的参数，依据当前队列和浏览器实际状态重建参数。处理大 PDF 可提高 waitSeconds。下载完成仅接受知网域下的单个新下载记录，并在本机核对，未拿到文件时不得推断成功。

## 登录、验证和恢复

1. login_required 或 captcha_required 时，驱动保留原标签并尝试打开它。告知用户在当前会话的浏览器面板完成“机构登录 → IP登录”或“校外访问”。用户已经在操作时不抢回控制，不干扰其他标签。面板标为未显示时说明从当前会话打开即可，不反复唤起。
2. 如果用户已明确要求当次辅助拖动，且当前只出现可直接识别的普通滑动控件，可以在上述模板的同一作用域调用一次 `await (await local('drag'))({tools,tabId:r.tabId,requested:true})`。只支持页面提供明确可访问手柄和终点的控件。遇到拼图、本人验证、支付、密码、控件不确定或返回 manual 时交给用户。禁止重复拖动、模拟通过或绕开验证。返回 recheck 只表示可以重新检查。
3. 可用 `const resume=await local('resume')` 后调用 `await resume({...opts,run,tabId:r.tabId,reason:r.state,timeoutSeconds:120})`。它只观察知网页面的登录或验证提示变化，超时保持暂停。等待期间不发新的论文请求。运行结果仍需回读。不要同时启动第二个驱动。
4. 用户已经明确回复完成，或单次拖动返回 recheck 时，将示例最后的 `run(opts)` 改成 `run({...opts,afterManual:true,tabId:原任务标签ID或null})`。它会先查看是否刚收到文件，再在新的后台页重新匹配。再遇到相同提示则保留进度，说明仍需用户操作。用户关闭页面或超时不表示登录成功。此技能没有常驻进程。
5. 只关闭本任务创建且仍由本次调用控制的临时标签。用户正在使用的标签和仍需用户操作的验证页要保留。

## 《包装工程》公开全文

知网需登录或不提供全文时，如果用户没有限定来源，先看期刊网站。同一批次按顺序下载，避免多次触发同一篇。已为设计栏目和技术栏目提供 T3 适配器。仅支持核实过 DOI、第一作者和期刊官网文章地址的题录。新清单须在 RIS 的 DO、UR 两栏分别填写 DOI 和期刊页全址，知网编号可以放在 N1。两个网站的原文入口可能使用 HTTP，不在这些页面提交个人信息。不得通过猜测 URL、重放参数或关闭安全防护下载。

复用前面模板的 local 与 opts，按实际编号执行以下表达式。期刊入口与知网入口分开记录。

```js
const journal=await local('journal')
const receipt=await journal({...opts,code:'C02',waitSeconds:7200,intervalMs:15000})
text(receipt)
```

只在 state 为 ok 或 already_verified 后处理下一篇。waiting_download 时保留原标签，使用相同编号和返回的 tabId 再调用 journal，只查已提交下载。出现 review_previous_download、download_not_confirmed 或中断时，先看浏览器对应页的下载记录，不要自动重提。已收到文件时可用 accept。若遇页面安全验证，交给用户处理。收完时用 t3_preview_close 关闭本次任务的临时后台标签。实际下载时间可能较长，等待中用 functions.wait 恢复同一任务。不要在其他已打开的浏览器重复发起请求。

## 验收

```sh
"$PY" "$DIR/scripts/queue.py" accept --out "$OUT" --code "$ID" --file "$PDF" --source journal
"$PY" "$DIR/scripts/queue.py" retry --out "$OUT" --code "$ID"
"$PY" "$DIR/scripts/queue.py" summary --out "$OUT"
```

三条命令对应不同场景，按需使用。来源选 journal、cnki 或 local。期刊官网有公开全文时，按题名、作者、DOI 核实，再通过官网正常的 PDF 入口下载到浏览器，按实际来源入库。不要以其他来源冒充知网。

成功项须有 PDF 文件头、文件尾、可读页、至少两页、题名、第一作者（题录提供时）和 SHA-256。无字首页先在 macOS 上调用本机 Swift、PDFKit 与 Vision，OCR 结果还需匹配已有 DOI。没有识别结果则尝试第 2 页。单页、缺字、CAJ、HTML 和题录冲突不直接计入全文。文件名冲突保留原件。重新运行时检查文件散列变化。最终报告列出新增、已有、待处理数量、需人工步骤及可打开的文件。页数和题录匹配不能证明每一页的图文都完整。

T3 关闭标签会清理临时下载。只在确认原文副本或待核对副本已经写入项目后关闭。review 且可解析时先复制到待核对目录。遇到 OCR 错字时，渲染原 PDF 的首页和末页，逐项读取题名、第一作者、DOI，独立检查页数和文件 SHA-256。仅限已经目视确认完全匹配的扫描件，用 confirm-visual 子命令传入 --code、--out、--title、--author、--doi、--pages 和 --sha256。不要从题录机械回填复核参数或批量放行。

