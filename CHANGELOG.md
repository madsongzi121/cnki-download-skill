# 版本记录

以下记录根据保留的 Skill 安装包整理。每个标签下的 `cnki-internal/` 与对应版本安装包的文件内容一致。版本顺序反映功能演进，Git 提交时间为本次归档时间。

## [v2.0.0](https://github.com/madsongzi121/cnki-download-skill/releases/tag/v2.0.0)　后台队列与 PDF 核验

- 用内置浏览器逐篇匹配题名和作者。遇到登录或安全验证时，保留当前任务。
- 保留同名原件，检查 PDF 结构、页数、题录和 SHA-256。
- 分别记录知网、期刊官网和本地文件来源。需要限定知网官网时请使用 v2.1.0 或更新版本。

离线复测通过 35 项。安装包 SHA-256 为 `98cb4e90db196b2af41acb1ad9cfce227dfbf8aae79b01b773dd835960d1c02f`。
