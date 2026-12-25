# Handoff 归档 — auriga — 2026-12-25-j

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（AU-87 `auriga trace` 与持续回归）：`79b0714` 给会话日志加 sha-256 哈希链（`src/log/hash-chain.ts`，`FileEventLog.append`/`writeAll` 封链，旧无链日志仍可读并报 `unchained`）；`1fe080a` 新增 `auriga trace <session>`（文本 / `--json`，首问题行直接标 `← first problem`；实测 `credential-paths` 日志 254 事件、turns 50、tokens 1993270，`first problem: line 12 (+2.80s) [tool_error]`）与 `auriga sessions verify`（本机 151 个旧会话 151 ok / 0 failed）；`9988bb2` 新增回归历史索引 `--eval-history <path>`、`auriga history`（默认 `.auriga/eval-history.jsonl`，噪声带内 rerun 判 equal）、`auriga regression` 与固定回归集 `evals/regression.json`（`auriga-hard` + `real`）。验证门 typecheck + **114 文件 / 1076 项** + build 全绿；过程、验收对照与限制见 `docs/iteration/2026-12-25-au-87.md`。
