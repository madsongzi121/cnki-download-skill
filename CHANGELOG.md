# 版本记录

以下记录根据保留的 Skill 安装包整理。每个标签下的 `cnki-internal/` 与对应版本安装包的文件内容一致。版本顺序反映功能演进，Git 提交时间为本次归档时间。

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
