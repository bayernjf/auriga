# Handoff 归档 — auriga — 2026-12-25-v

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（eval 超时显式覆盖）：新增 `caseTimeoutOverrideMs`（`EvalSuiteOptions`/`CaseRunner`/`EvalCommandOptions`），`--eval`、`--improve`、`regression` 仅在显式传 `--eval-timeout` 时把覆盖值传给 runner；单例超时优先级改为 `override ?? case.timeoutMs ?? caseTimeoutMs`，不传 flag 时保持真实用例自带 180 秒行为；`--improve` worst-case 预算按覆盖值计算，帮助文本与 README 同步。`tests/eval-runner-control.test.ts` 新增 2 项；验证门 typecheck + **125 文件 / 1215 项** + build 全绿；详见 `docs/iteration/2026-12-25-eval-timeout-override.md`。
