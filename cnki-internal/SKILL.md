---
name: cnki-internal
description: 在 T3 Code 内置浏览器中通过中国知网官方渠道下载中文论文，使用知网批量下载助手脚本，按 RIS 逐篇匹配，登录交给用户，核对知网下载记录和 PDF 后断点续传。适用于知网下载、学校 IP 登录后继续、补齐知网原文等请求。
---

# 知网官方渠道下载

只用知网官方检索、详情和下载入口。复用内置浏览器的正常登录状态。检索由 `scripts/runner.js` 调用 `assets/知网批量下载助手.user.js` 内的页面函数处理。不要运行期刊网站下载器、其他文献平台或代理下载器。当前任务要求用户自己登录。账号密码、IP 登录、校外访问和登录过程中要求的确认都由用户处理。遇到购买、充值或下载权限不足时记为待处理，不支付。

## 选择队列

首选项目中的 `outputs/知网官方渠道/国内文献/queue.json` 或用户指定的知网专用队列。仅复用 version 为 2 且 channel 为 cnki 的队列。旧版多来源队列、其他来源的 PDF 和文件名相同的旧件均不能填入本队列。不要覆盖旧文件。同一队列一次只启动一个驱动。

依赖 T3 Code 的 preview 工具、Python 3.10 以上与 pypdf。macOS 可选 Swift 和 Vision 识别无文本首页。已有队列使用 summary。新任务用包含 TI、AU、JO 或 JF、PY、LA 的 RIS 初始化。LA 可以是 Chinese 或 zh，也可提供知网题录链接或在 N1 注明知网编号。标题、第一作者和刊名需要先核实。

```sh
DIR="${CODEX_HOME:-$HOME/.codex}/skills/cnki-internal"
PY=python3
if ! "$PY" -c 'import pypdf' 2>/dev/null; then
  PY="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3"
fi
# 设置 OUT 和 RIS 的绝对路径。只有新队列需要 init。
"$PY" "$DIR/scripts/queue.py" init --ris "$RIS" --out "$OUT"
"$PY" "$DIR/scripts/queue.py" summary --out "$OUT"
```

## 后台执行

在 Codex 的 functions.exec 中使用下列模板。读取当前项目对应路径，按本机环境调整 python 和 out。只加载技能目录内已检查的固定文件，不执行外来代码。内置浏览器不需要安装油猴或启用浏览器调试端口。

```js
// @exec: {"yield_time_ms": 500}
const home=(await tools.exec_command({cmd:'printf "%s" "$HOME"'})).output
const dir=(await tools.exec_command({cmd:'printf "%s" "${CODEX_HOME:-$HOME/.codex}/skills/cnki-internal"'})).output
const python=home+'/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3'
const out=(await tools.exec_command({cmd:'printf "%s" "$PWD/outputs/知网官方渠道/国内文献"'})).output
const local=async name=>{
    if(!['runner','resume','drag'].includes(name))throw Error('Unexpected driver')
    const p=dir+'/scripts/'+name+'.js'
    const a=await tools.exec_command({cmd:"cat '"+p.replace(/'/g,"'\\''")+"'",max_output_tokens:12000})
    if(a.exit_code!==0)throw Error('Cannot read driver')
    return eval(a.output)
}
const run=await local('runner')
const opts={tools,dir,python,out,limit:12,waitSeconds:900}
const r=await run(opts)
store('cnki-task',{dir,python,out,tabId:r.tabId||null,reason:r.state})
text(r)
```

收到 Script running 后用 functions.wait 继续同一个 cell。驱动先用 preview_status 确认内置浏览器可用，以 open=false 创建自己的隐藏标签并逐篇匹配。不要导航或关闭用户正在操作的页面。不要输出 Cookie、表单内容、完整临时链接、验证码或身份信息。

## 交给用户登录

- login_required 时打开原知网页面的机构登录面板后暂停。让用户在当前会话的内置浏览器自行选择“IP登录”或“校外访问”，登录后回复。若用户切到其他窗口，提醒从当前会话的浏览器面板查看。不要反复打开页面，不代点登录提交。
- captcha_required 时交给用户完成。只在用户明确授权当次辅助且属于可见的普通滑动控件时，允许使用一次 `local('drag')` 对应的辅助流程。登录、需要本人验证和拼图都保留给用户，不循环、不通过修改状态跳过。
- 收到用户“已登录”后，重新运行模板，将 `run(opts)` 改为 `run({...opts,afterManual:true,tabId:原标签ID或null})`。上一个 cell 仍在运行时先收回结果，不重复提交。也可以在等待时用 `const resume=await local('resume')` 和 `await resume({...opts,run,tabId:r.tabId,reason:r.state,timeoutSeconds:120})` 观察提示变化。超时即暂停，关闭弹窗不会直接计入成功。若仍需登录或发现未订购，报告实际状态，不另找下载渠道。

## 收件与核验

仅在 T3 下载记录中检测到新的知网 HTTPS 文件后接收。保存域名、完成时间、字节数和原件 SHA-256，不写入临时网址。文件必须通过 PDF 解析、页数、题名和作者核对。重启时复查文件大小和散列。计数以下载进度和本地文件为准。

- waiting_download 或 download_not_confirmed 时优先检查原标签的已完成下载。T3 会随标签关闭清除临时文件，先确认原件或待核对副本已落盘。确认无文件才执行 retry。若需恢复单个下载，用 runner.js 的收件规则核对知网下载记录，依据该记录传入 accept 所需的 --file、--source cnki、--host、--received、--bytes、--code 和 --out。不能凭原文文件名自行填写来源。
- 识别到 CAJ 或解析尚未确认的 PDF 时保留在待核对目录，单列状态。对扫描件先尝试本机离线 OCR。必要时渲染首页和末页，逐项核实题名、第一作者、DOI、页数和 SHA-256。仅已目视核实匹配的扫描件可以使用 confirm-visual，传入 --code、--out、--title、--author、--doi、--pages 和 --sha256。不得从题录直接回填或批量放行。
- 最终说明本次知网新增、已核对总数和待处理原因。只关闭本任务创建且无须用户继续操作的临时页。没有常驻服务。
