# Handoff 归档 — auriga — 2026-12-25-i

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（AU-92 可配置预算 + `evals/real` 六例真实基线）：`634f3b4` 给 `--improve` 加 `--improve-budget-runs/turns/time/tokens`、总 token 上限（只对报告 usage 的运行有效，不报的按 `runsWithoutUsage` 如实计数）、超时样本计费与开始前预检（`reviewBudgetPlan`：runs/turns 放不下即退出 2 且不产生模型调用，时间最坏情况只警告），`--eval-set` 同时接受真实 eval 目录；`f9db480` 让 check 可返回失败原因，真实用例区分「越权改路径 / 工作区未改动 / 隐藏测试仍失败」，报告 `settings.model` 记录模型身份（无凭证）。随后用 `~/.auriga/model.agnes-cn.json` 跑 `evals/real` 六例真实基线（50 轮 / 每例 180s，16:19:43→16:34:55，0 次 429）：**0/6**、totalTurns 164、7,540,086 tokens；失败分类为 2 例超时（子进程当时在跑 typecheck+test）、2 例隐藏测试仍失败、1 例未改动、1 例越权改 `tests/tools.test.ts`。验证门 typecheck + **109 文件 / 1023 项** + build 全绿；过程、逐例表与限制见 `docs/iteration/2026-12-25-au-92.md`（报告与逐例日志留在 `.auriga/`，未提交）。
