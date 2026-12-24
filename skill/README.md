# Agent Skill 安装与使用说明

本 Skill 为 **cnki-research-suite** 的便携指令包，不包含任何个人硬编码路径。

## 安装方式

将 `skill/SKILL.md` 复制到对应 AI 客户端的 Skill 目录，并设置环境变量 `CNKI_RESEARCH_HOME` 指向本仓库根目录：

- **Claude Code**：`~/.claude/skills/cnki-research-suite/SKILL.md`
- **Codex**：`~/.codex/skills/cnki-research-suite/SKILL.md`
- **Antigravity**：`~/.gemini/config/skills/cnki-research-suite/SKILL.md`
- **DeepSeek Harness**：`~/.dsh/skills/cnki-research-suite/SKILL.md`

在 shell 环境（如 `~/.zshrc` 或 `~/.bashrc`）中设置：

```bash
export CNKI_RESEARCH_HOME="/path/to/cnki-research-suite"
```

## 无 Skill 系统的大模型

直接复制 [prompt-template.md](./prompt-template.md) 的内容粘贴给 AI，替换仓库路径与选题即可。
