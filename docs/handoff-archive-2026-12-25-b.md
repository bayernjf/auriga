# handoff 归档（2026-12-25 第二次）

> 从 [`../handoff.md`](../handoff.md) 的「最近变更」滚出（v0.4.0 发布记录写入后保持 5 条上限），冻结只读，不再追加。

- 2026-12-25（记忆 P2–P3 完成、P4 实现完成但基线待跑）：AU-74（Dream 2.0 提案/采纳分离，`967f3b5`+`2f5ddf5`）与 AU-75（版本快照/回滚 `--memory-rollback`，`7f3d8f2`+`7edd593`）已推送 `dev`；AU-76 的评估集与运行器/CLI 已落地，验证门 typecheck + **106 文件 / 989 项** + build 全绿，但本机 model-hub 三个上游实测均不可用（agnes-flash 连接超时、Ark Plan 订阅过期、Ark 按量欠费），真实基线未跑出、未伪造数字。另修一处 `--mock` bug：`modelSource` 忽略 `args.mock` 导致有 `model.json` 时 `--mock` 静默走真实模型，已改为 `--mock` 强制 mock 并补 CLI 回归测试。详见 `docs/iteration/2026-12-25-memory-ab-baseline.md`。
