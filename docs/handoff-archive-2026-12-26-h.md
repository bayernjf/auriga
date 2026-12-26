# Handoff 归档 — auriga — 2026-12-26-h

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-26（eval 工作区依赖物化与环境清理，AU-100）：eval 工作区 `node_modules` 从宿主软链改为完整复制，旧 `@model-hub/model-kit` 别名真实复制；eval 子进程以工作区为 cwd，`evalChildEnv` 清理 `PWD`/`OLDPWD`/`INIT_CWD`、宿主路径环境变量与 PATH 条目；`--model-config`/`--lsp-config`/`cliEntry`/日志目录转绝对路径；six golden 6/6 仍过；验证门 typecheck + **128 文件 / 1247 项** + build 全绿；详见 `docs/iteration/2026-12-26-au-100.md`。