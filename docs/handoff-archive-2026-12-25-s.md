# Handoff 归档 — auriga — 2026-12-25-s

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（AU-91 执行后端抽象）：新增 `src/execution/`（`ExecutionBackend`、`LocalBackend`、`SandboxBackend`、`createExecutionBackend`/`backendForContext`/`resolveBackendKind`）；`LocalBackend` 统一 exec 超时/abort/`cancel(execId)`/`cleanup`/有界输出、工作区与凭据边界及 host/filtered/minimal 环境策略；`SandboxBackend` 包装 sandbox-exec、过滤凭据类环境变量、缺平台 fail closed。内置工具（run_shell/run_skill_script/read/write/edit/read_dir/search_files/read_csv/xlsx/pdf/docx/pptx）与 loop verify 改走后端，`--backend local|sandbox` 与旧 `--sandbox` 冲突退出 2；eval/improve/memory-ab 透传并记录 backend；`query_sqlite`/`run_skill_script` 拒绝非本地文件后端。验证门 typecheck + **125 文件 / 1213 项** + build 全绿；详见 `docs/iteration/2026-12-25-au-91.md`。
