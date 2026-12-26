# Handoff 归档 — auriga — 2026-12-26-k

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-26（读隔离临时目录收紧，AU-103）：`isolateReads` 模式显式 deny `/tmp`、`/private/tmp` 的 `file-read-data`，读写白名单只保留工作区/合成 HOME/Node 运行时/显式 readableDirs；普通 sandbox 行为不变；sandbox 测试覆盖 /tmp 读写拒绝与工具链可用；验证门 typecheck + **128 文件 / 1250 项** + build 全绿，golden 6/6；详见 `docs/iteration/2026-12-26-au-103.md`。
