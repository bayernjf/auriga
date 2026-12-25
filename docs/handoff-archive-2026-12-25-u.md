# Handoff 归档 — auriga — 2026-12-25-u

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（v0.8.0 全量真实 eval 复测）：用 v0.8.0 harness + 直连 `agnes-3.0-flash` 重跑 `evals/real` 六例，**0/6**（与 AU-92 同通过率）；报告口径 `totalTurns=13`、`totalElapsedMs=947,550`、`totalUsage=319,088`，日志口径含超时用例合计 3,925,682 tokens。5/6 撞 180s 单例上限：`usage-gaps`/`zip-bomb-bound` 无 assistant 事件（上游延迟），`usage-swallow` 仅 1 轮后停滞；`credential-paths`（48 轮/13 次写）与 `usage-drain`（44 轮/0 编辑）属预算+能力边界；`package-model-kit` 13 轮完整跑完但 hidden test 失败。`~/.auriga/model.json` hub alias `agnes-flash` 上游 `apihub.agnes-ai.com` 超时，hub `code`/`evolving` 返回 `InvalidSubscription`。repo-map 多任务 A/B 两次探针均因首轮 100–120s 无响应中止，无新 A/B 数据；LSP 真实 A/B 仍缺 `typescript-language-server`。详见 `docs/iteration/2026-12-25-real-eval-v080.md`。
