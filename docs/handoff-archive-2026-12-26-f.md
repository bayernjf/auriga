# Handoff 归档 — auriga — 2026-12-26-f

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-26（real eval 判分可信度，AU-98）：六例 `evals/real/*/case.json` 新增 `goldenCommit`；隐藏测试改为读取 golden 提交版本（修复 `credential-paths`、`usage-gaps` 用 HEAD 未来测试判旧修复的漂移）；新增 `runRealGoldenCheck` 与 `tests/eval-real-golden.test.ts`（6/6 PASS）；新增 `src/eval/workspace.ts`，eval worktree 物化 `node_modules` 并给旧提交补 `@model-hub/model-kit` 别名（不写宿主仓库）；`runHiddenTest` 新增结构化 `detail`（exit/signal/超时 + 输出尾部）并贯穿 `EvalResult`/`EvalSample`/JSON 报告；验证门 typecheck + **128 文件 / 1244 项** + build 全绿；详见 `docs/iteration/2026-12-26-au-98.md`。
