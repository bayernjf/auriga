# Handoff 归档 — auriga — 2026-12-26

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（模型首响超时）：`OpenAIConfig` 新增 `firstResponseTimeoutMs`，`attemptWatch` 组合整体 `requestTimeoutMs`、首响定时器与调用方 abort；流式在首个输出/结束标记、非流式在完整响应解析后清除首响定时器；`ModelTimeoutError` 增加 `phase`（首响消息 `model first response timed out after Nms`），仍为 timeout/可重试/可 fallback；hub/直连配置解析与 `ModelKitAdapter`/CLI 透传该字段；不配置时行为不变。`model-config` +3、`openai-timeout` +5；验证门 typecheck + **125 文件 / 1223 项** + build 全绿；详见 `docs/iteration/2026-12-25-first-response-timeout.md`。
