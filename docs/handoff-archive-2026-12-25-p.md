# Handoff 归档 — auriga — 2026-12-25-p

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（AU-88 Skill 2.0 能力包）：`SKILL.md` frontmatter 增加可选 `version` / `source` / `permissions`；`src/skill/resources.ts` 对 `scripts/`、`references/`、`assets/` 做 canonical 前缀与符号链接拒绝，`read_skill` 支持 `path` 读取资源；新增 D3 工具 `run_skill_script`（需 Skill 声明 `permissions: shell`，可执行位或 shebang 启动，超时/进程树清理/有界输出，`ctx.sandbox` 走 `sandbox-exec`；统一走 `DefaultToolExecutor` 权限门与审批）；`SkillCatalog` 支持交互式 `/skill:name [input]` 显式调用、`/skill` 列表与热重载；旧 `SKILL.md` 完全兼容。验证门 typecheck + **120 文件 / 1144 项** + build 全绿；详见 `docs/iteration/2026-12-25-au-88.md`。