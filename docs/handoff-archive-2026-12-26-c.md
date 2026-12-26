# Handoff 归档 — auriga — 2026-12-26-c

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（fallback 独立端点，AU-96）：`fallbackModels` 支持字符串或对象 `{ model, baseUrl?, apiKey?, requestTimeoutMs?, firstResponseTimeoutMs?, streamIdleTimeoutMs? }`；对象端点/密钥必须成对提供否则 fail-closed，提供时构成独立直连 fallback（可跨 provider，含 hub 主模型），不提供时沿用主配置 provider 只覆盖模型/超时；`singleAdapterFor` overrides 与 `adapterFor` 去重/审计 label 已接线；CLI `--fallback-models` 仍只收字符串。`model-config` +2、`cli-model-fallback` +1，验证门 typecheck + **125 文件 / 1231 项** + build 全绿；详见 `docs/iteration/2026-12-25-fallback-endpoints.md`。
