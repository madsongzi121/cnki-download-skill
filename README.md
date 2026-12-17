# cnki-download-skill

**机构登录预检与后台连续下载 · v2.2.0**

先检查机构授权。未确认时显示内置浏览器，用户完成登录后，脚本重新检查授权并在后台连续处理清单。

[下载 v2.2.0 安装包](https://github.com/madsongzi121/cnki-download-skill/releases/download/v2.2.0/cnki-internal_2.2.0.zip) · [所有版本](https://github.com/madsongzi121/cnki-download-skill/releases) · [更新记录](CHANGELOG.md)

## 安装和使用

1. 在对应版本的 Release 中下载带版本号的 Skill ZIP。解压后把 `cnki-internal` 文件夹放到 `${CODEX_HOME:-$HOME/.codex}/skills/` 下。若旧版已存在，先备份旧目录，再替换整个文件夹，以免保留旧脚本。
2. 运行环境需要 T3 Code 的内置浏览器工具、Codex、Python 3.10 以上和 `pypdf`。可在使用的 Python 环境中执行 `python3 -m pip install pypdf`。macOS 可以使用本机 Swift 和 Vision 辅助核对扫描件。
3. 在 T3 Code 里附上 RIS 文件，输入下方请求。仓库名为 `cnki-download-skill`，安装后调用的技能名保留为 `$cnki-internal`。

> 用 $cnki-internal 下载这份 RIS 清单里已获授权的中文论文，需要登录时请打开内置浏览器让我操作。

题录应包含题名、第一作者、期刊、年份及语言。中文语言可以写 `LA  - zh`，也可在 `N1` 中提供知网编号。不同清单使用独立输出目录。具体命令见 [SKILL.md](cnki-internal/SKILL.md)。

## 暂停和恢复

- 已核验的论文会跳过。授权信号不明确时，由用户在浏览器中完成机构或 IP 登录。网页可能只显示所属机构，无法区分具体的登录方式。
- 正常情况下逐篇串行处理，默认间隔 4 秒。等待登录或人工验证时，默认 10 分钟后保存进度并暂停。后台运行依赖当前 T3 任务。重新打开项目后可以说“继续知网下载”。
- 如果提交后没有确切的下载回执，先核对原标签中的下载记录。限流时遵循网站提示。脚本不会代为完成人机验证或确认付费。
- 进度记录在输出目录的 `下载进度.md` 和 `queue.json`。收到文件后核对 PDF 结构、页数、题名、作者和 SHA-256。论文内容仍需阅读确认。

## 版本索引

- [v2.2.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v2.2.0)　机构登录预检与后台连续下载
- [v2.1.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v2.1.0)　知网官方渠道与下载回执
- [v2.0.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v2.0.0)　后台队列与 PDF 核验

## 本地复测

在仓库根目录运行以下命令。测试使用模拟网页、本地队列和合成 PDF，无需知网账号。复测环境为 macOS、Node.js 22 和 Python 3.12。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install pypdf==6.21.4
npm install --no-save --package-lock=false jsdom@26.1.0
export CNKI_TEST_PYTHON="$PWD/.venv/bin/python"
"$CNKI_TEST_PYTHON" -B cnki-internal/tests/queue_test.py
node --test cnki-internal/tests/*.cjs
```

本次归档复测通过 64 项，其中 JavaScript 47 项、Python 17 项。测试在离线环境中完成，未实测当前知网网页的登录和验证流程。

## 来源

网页适配代码基于 HUST HuangZhenbin 的《知网批量下载助手》v1.5.0。原作的版权声明与 MIT 许可见[第三方代码说明](THIRD_PARTY_NOTICES.md)。使用时请遵守所属机构和数据库的授权范围。
