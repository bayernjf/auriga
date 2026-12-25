# Handoff 归档 — auriga — 2026-12-25-d

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（CLI 策略回滚命令）：补上 L5 收尾缺口——新增 `--strategy-rollback <version>`，配合 `--strategy <path>` 把策略文件回滚到历史版本（`VersionedStrategy.rollback` 把目标版本 apply 成新版本后 `saveStrategyFile` 落盘，历史可审计）；缺 `--strategy` 或坏版本号退出 2、未知版本退出 1 并列出可用版本。新增 `runStrategyRollbackCommand` + args 解析 + help 文案，测试 4 项（args 1 + CLI 集成 3，覆盖回滚成功/未知版本/缺 `--strategy`）。验证门 typecheck + 106 文件 / 995 项 + build 全绿。
