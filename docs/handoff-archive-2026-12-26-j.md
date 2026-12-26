# Handoff 归档 — auriga — 2026-12-26-j

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-26（eval 快照隐藏评测规格，AU-102）：repo eval 的 `git archive` 快照增加 `-- . :!evals`，agent 工作区不再包含 `evals/` 目录与 case.json（隐藏测试路径、goldenCommit、allowPaths 等尺子信息）；隐藏测试仍从宿主 golden 提交读取；隔离快照回归测试覆盖 evals 不存在且未跟踪；验证门 typecheck + **128 文件 / 1250 项** + build 全绿，golden 6/6；详见 `docs/iteration/2026-12-26-au-102.md`。