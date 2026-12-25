# Handoff 归档 — auriga — 2026-12-25-o

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（AU-86 编辑后 LSP diagnostics）：新增 `src/lsp/` 最小 LSP 客户端与诊断服务（`initialize`/`initialized`/`didOpen`/`didChange`/`publishDiagnostics`/`shutdown`/`exit`，按 UTF-8 字节分帧，回答服务端 `workspace/configuration` 请求）；`--lsp` 内置 TypeScript/JavaScript profile，`--lsp-config <path>` 追加其他语言 server（优先于内置）；`write_file`/`edit_file` 成功后生成 `diagnostics` 事件并在回放里变成 `[diagnostics]` system 消息（下一轮请求前可见）；启动/诊断等待/关闭都有超时，崩溃或超时只记错误不阻断编辑与主 loop；只诊断工作区内路径（`..` 与符号链接逃逸拒绝）；CLI/ACP/eval/improve 接线，eval 报告记录 `settings.lsp`。`tests/lsp.test.ts` 15 项 + 构建产物冒烟；验证门 typecheck + **119 文件 / 1129 项** + build 全绿。详见 `docs/iteration/2026-12-25-au-86.md`。
