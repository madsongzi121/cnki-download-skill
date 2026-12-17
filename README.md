# cnki-download-skill

**知网官方渠道与下载回执 · v2.1.0**

限定中国知网官方检索、详情和下载入口。用浏览器的下载回执与本地 PDF 共同确认收件。

[下载 v2.1.0 安装包](https://github.com/madsongzi121/cnki-download-skill/releases/download/v2.1.0/cnki-internal_2.1.0.zip) · [所有版本](https://github.com/madsongzi121/cnki-download-skill/releases) · [更新记录](CHANGELOG.md)

## 安装和使用

1. 在对应版本的 Release 中下载带版本号的 Skill ZIP。解压后把 `cnki-internal` 文件夹放到 `${CODEX_HOME:-$HOME/.codex}/skills/` 下。若旧版已存在，先备份旧目录，再替换整个文件夹，以免保留旧脚本。
2. 运行环境需要 T3 Code 的内置浏览器工具、Codex、Python 3.10 以上和 `pypdf`。可在使用的 Python 环境中执行 `python3 -m pip install pypdf`。macOS 可以使用本机 Swift 和 Vision 辅助核对扫描件。
3. 在 T3 Code 里附上 RIS 文件，输入下方请求。仓库名为 `cnki-download-skill`，安装后调用的技能名保留为 `$cnki-internal`。

> 用 $cnki-internal 下载这份 RIS 清单里已获授权的中文论文，需要登录时请打开内置浏览器让我操作。

题录应包含题名、第一作者、期刊、年份及语言。中文语言可以写 `LA  - zh`，也可在 `N1` 中提供知网编号。不同清单使用独立输出目录。具体命令见 [SKILL.md](cnki-internal/SKILL.md)。

## 版本索引

- [v2.1.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v2.1.0)　知网官方渠道与下载回执
- [v2.0.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v2.0.0)　后台队列与 PDF 核验

本次归档复测通过 40 项，其中 JavaScript 28 项、Python 12 项。测试在离线环境中完成，未实测当前知网网页的登录和验证流程。

## 来源

网页适配代码基于 HUST HuangZhenbin 的《知网批量下载助手》v1.5.0。原作的版权声明与 MIT 许可见[第三方代码说明](THIRD_PARTY_NOTICES.md)。使用时请遵守所属机构和数据库的授权范围。
