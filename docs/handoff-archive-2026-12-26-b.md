# Handoff 归档 — auriga — 2026-12-26-b

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（流式空闲超时）：新增 `streamIdleTimeoutMs`（hub/直连配置、`ModelKitConfig`、CLI 透传），流式请求每次收到非 done chunk 重置空闲定时器；超时抛 `ModelTimeoutError(phase: "stream_idle")`（`model stream idle timed out after Nms`），已有部分输出时不重试/fallback、只快速失败；非流式和缺省行为不变。`model-config` +3、`openai-timeout` +2；验证门 typecheck + **125 文件 / 1228 项** + build 全绿；详见 `docs/iteration/2026-12-25-stream-idle-timeout.md`。
