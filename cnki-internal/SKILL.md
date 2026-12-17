---
name: cnki-internal
description: 通过 T3 Code 内置浏览器在中国知网官方网页批量下载和核验中文论文。适用于从 RIS 清单连续下载、学校 IP 或机构登录后自动转后台、暂停或断点续传、补齐知网原文。识别到登录或人机验证时交还用户，禁止自动代验。
---

# 知网官网连续下载

只走知网官网的检索、详情和下载按钮。适用于有权下载的文献。使用内置浏览器现有配置，用户自行完成 IP 登录、校外访问和人机验证。不要读取或复制 Cookie、账号、密码、验证内容，不代点提交、不支付、不使用代理、其他来源或知网研学。遇限流整批停止。无需安装油猴、启动调试端口或常驻服务。

## 选择清单

在 macOS 或 Linux 使用 Python 3.10+ 和 pypdf。新任务先准备含 TI、AU、JO 或 JF、PY、LA 的 RIS。语言用 Chinese 或 zh，也可写入知网题录链接或在 N1 标注知网编号。核实题名、第一作者及刊名。导入时按知网编号、DOI 和无冲突的题录去重。

以用户指定文件夹为准。已有任务继续用该文件夹。新清单使用独立目录，勿覆盖旧队列或混入其他来源的 PDF。只有新任务执行 init，已有任务直接进入下一节。设置 RIS 和 OUT 的绝对路径。

```sh
DIR="${CODEX_HOME:-$HOME/.codex}/skills/cnki-internal"
PY=python3
if ! "$PY" -c 'import sys,pypdf;assert sys.version_info >= (3,10)' 2>/dev/null; then
  PY="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3"
fi
"$PY" -B "$DIR/scripts/queue.py" init --out "$OUT" --ris "$RIS"
```

## 运行和自动恢复

仅在用户要求下载时使用下列 functions.exec 模板，按实际环境修改 out 和 python。只读取本技能目录内已核对的固定脚本。使用者说“已登录”时，若原 cell 仍在等待，先 functions.wait 接着等原任务。只在原任务已退出时用同一目录重新启动，并将 afterManual 改为 true。后台工作依赖本次运行，关闭会话后可断点继续。

```js
// @exec: {"yield_time_ms": 500}
const pathOf=async cmd=>(await tools.exec_command({cmd})).output.trim()
const dir=await pathOf('printf "%s" "${CODEX_HOME:-$HOME/.codex}/skills/cnki-internal"')
const python=await pathOf('if python3 -c "import sys,pypdf;assert sys.version_info >= (3,10)" 2>/dev/null; then command -v python3; else printf "%s" "$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3"; fi')
const out=await pathOf('printf "%s" "$PWD/outputs/知网官方渠道/国内文献"')
const q=s=>"'"+s.replace(/'/g,"'\\''")+"'"
const src=await tools.exec_command({cmd:'cat '+q(dir+'/scripts/runner.js'),max_output_tokens:16000})
if(src.exit_code!==0)throw Error('未找到下载驱动')
const run=eval(src.output)
const afterManual=false
const onEvent=async e=>{
    if(e.state==='login_required'||e.state==='captcha_required'){
        text({state:e.state,code:e.code,uncertain:e.uncertain})
        await yield_control()
    }else if(e.state==='rechecking'||(e.state==='progress'&&e.completed>0&&e.completed%5===0&&e.status==='ok')){
        notify(e)
    }
}
const r=await run({tools,dir,python,out,onEvent,afterManual})
text(r)
```

运行中的 cell 用 functions.wait 续等。收到 login_required 或 captcha_required 事件时，及时告诉用户在本会话的浏览器面板完成操作。无需另发“已登录”即可在等待期内继续。只输出必要的状态和计数，勿输出完整网页、临时链接或身份信息。

- 默认处理整个现有队列，直到没有可执行项。用户明确限定数量时传 limit。预检之前先复核本地原件，已完成队列不打开浏览器。
- 有任务时先以 preview_status 检查环境，再独立打开隐藏的知网检索首页，不提交题名。只接受可见的机构授权标志，个人登录、普通 PDF 按钮或弹窗消失都不能证明已获机构授权。无法确认时显示页面，由用户完成机构或 IP 登录。网页没有区分认证方式时，只能确认机构会话。
- 任务每次处理一篇，默认间隔 4 秒。等待登录或验证期间仅观察当前页，每 5 秒一次，默认最多 600 秒，可设置 manualTimeoutSeconds。提示变化后在同一配置的隐藏标签复查机构权限，不接管用户控制的标签。原登录页如果仍由用户控制，将保留。验证由本人完成，拼图和点选均不调用拖动或识图脚本。
- 已点击下载后若出现验证，先查原标签的新增下载回执。没有确切文件时保留待核对状态和原标签，不自动重按。每篇同一种提示最多自动等待一次。遇到 rate_limited，遵守网站提示停止。确认可恢复且无文件后才对该条执行 retry。
- busy 表示同一个队列正在运行，不另起驱动。用户说停止时，另用 shell 执行 `"$PY" -B "$DIR/scripts/queue.py" stop --out "$OUT"`，并收回原 cell 结果。停止请求在下一次检查时生效。异常退出后本地任务锁最迟约 3 分钟过期。进度随时查看 `下载进度.md` 或用 `summary --out "$OUT"`。

## 核验

只接收浏览器新增的知网 HTTPS 下载记录，核对文件大小、格式、页数、题名、作者并保存 SHA-256。脚本在无文本时尝试本机离线 OCR。遇到 waiting_download 或 download_not_confirmed 先检查原标签的下载记录，T3 关闭标签可能清除临时文件。只有确认未收到原件后才用 `retry --code 编号 --out "$OUT"`。手动恢复回执时，用真实记录向 accept 传入 --file、--source cnki、--host、--received、--bytes、--code、--out，禁止按文件名补造来源。

CAJ 和需复核的 PDF 保留在待核对目录。只有目视核实过的扫描件可调用 confirm-visual，传入 --code、--out、--title、--author、--doi、--pages 和 --sha256，不得从题录直接回填。最终报告新增、总核验数、待处理原因和 stats 中的检索、提交、登录与验证弹窗次数。文件核验不代表已阅读论文。
