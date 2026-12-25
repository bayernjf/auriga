# Handoff 归档 — auriga — 2026-12-25-m

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（AU-85 Repo map 上下文装配）：新增 `RepositoryMap` 零运行时依赖符号索引与 `RepoMapAssembler`，支持 TS/JS、Python、Go、Rust、JVM、C/C++，按最新用户目标排序并受 2048 tokens / 250 symbols 预算约束；CLI `--repo-map` / `--repo-map-tokens` / `--repo-map-symbols`、ACP 与 eval 子进程全部接线，默认关闭不改旧装配器。auriga 自身索引 257 文件 / 5968 符号 / 预算内 175 符号；单次真实模型只读 A/B 无 map 2 工具/3 轮、有 map 1 工具/2 轮（非统计结论）。验证门 typecheck + **115 文件 / 1094 项** + build 全绿；详见 `docs/iteration/2026-12-25-au-85.md`。
