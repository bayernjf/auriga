# Handoff 归档 — auriga — 2026-12-25-e

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（429 退避重试 + AU-76 正式基线跑出）：`263f243` 给 `OpenAIAdapter` 加上只对 429 的退避重试（最多 5 次尝试，`Retry-After` 优先否则 2s→16s 指数退避，400/5xx 仍立即失败，`tests/openai-retry.test.ts` 4 项），解决 Agnes 中国站免费档令牌桶限流导致基线子进程中断的问题。用 `~/.auriga/model.agnes-cn.json` 跑 `--eval-memory-ab --eval-runs 3`（03:42:20→03:59:14，72 采样）**全程 0 次 429 跑完**：with 31/36（86.1%）vs without 2/36（5.6%）、meanTurns 1.97 / 7.08、`read_memory` 29、misuse 0/36、default-branch 3/3 vs 0/3。已回填 `docs/iteration/2026-12-25-memory-ab-baseline.md`、补 `CHANGELOG.md`（含 `90f6c43` 预算透传、`ea18542` `--strategy-rollback` 与 `263f243` 429 重试），AU-76 转 `done`（文档随本次 docs 提交推送 `dev`）。验证门（`263f243` 后）：typecheck + **107 文件 / 999 项** + build 全绿。
