# Handoff 归档 — auriga — 2026-12-25-q

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（AU-90 模型请求韧性与 fallback）：新增 `src/model/resilience.ts`（`classifyModelFailure`、`ModelTimeoutError`/`StreamInterruptedError`/`ModelFallbackError`）与 `src/model/fallback.ts`（`FallbackModelAdapter`，粘性切换、临时失败才 fallback、保留全部原始错误）；`OpenAIAdapter` 每尝试独立 `requestTimeoutMs` deadline、429 保持 5 次预算、408/5xx/连接/超时 3 次有界重试、400/401/403/404 立即失败；流式响应未输出前重试，已输出后断流或缺 `finish_reason`/`[DONE]` 显式失败；模型配置 `fallbackModels` 与 CLI `--fallback-models` 接线到 CLI/ACP/eval/improve/memory-ab；loop 记录 `model_switch`（from/to/reason/失败尝试 usage）并在 `model_call`/`usage` 写入最终 `model`，trace 展示。验证门 typecheck + **122 文件 / 1169 项** + build 全绿；详见 `docs/iteration/2026-12-25-au-90.md`。
