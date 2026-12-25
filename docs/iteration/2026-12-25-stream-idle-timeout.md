# 2026-12-25 模型流式空闲超时（`streamIdleTimeoutMs`）

## 1. 背景与发现

在 AU-94 首响超时之后，用临时配置 `firstResponseTimeoutMs=60000` + `--eval-timeout 300000` 重跑了 `evals/real`：

- `credential-paths` 完成第一轮（1 次 model_call、1 次 assistant、1 次 `read_dir`/工具错误）后，日志停止增长超过 4 分钟；
- 由于首响定时器在收到首个输出增量/结束标记时已清除，后续流式中段停滞不再受首响超时约束，只能等整体 `requestTimeoutMs`（600 秒）或外层 eval 超时（300 秒）；
- 为避免六个用例各挂 5 分钟，手工中止了本次重跑并清理了临时 worktree；没有产生新的全量基线结果。

因此补充一个独立的**流式空闲超时**：首响之后，只要模型流式响应在 `streamIdleTimeoutMs` 内没有收到任何响应 chunk，就主动失败，避免中段停滞把整个回合拖到整体超时。由于此时已经产生部分输出，按 AU-90 语义不会再重试/fallback（避免重复输出和重复工具调用），但会快速报错并终止回合。

## 2. 实现

- `src/model/resilience.ts`：`ModelTimeoutError.phase` 扩展为 `"request" | "first_response" | "stream_idle"`；`stream_idle` 消息为 `model stream idle timed out after Nms`，仍归类为 `timeout`。
- `src/model/openai.ts`：
  - `OpenAIConfig` 新增可选 `streamIdleTimeoutMs`。
  - `attemptWatch(caller, streamIdleMs)` 为流式请求维护空闲定时器：请求开始时启动，每次 `reader.read()` 收到非 done chunk 时通过 `noteActivity()` 重置；首响定时器与空闲定时器独立，首响后只消除首响定时器，空闲定时器继续工作。
  - 空闲超时触发时 abort 当前请求；若已经输出部分内容，`generateStream` 外层 `partialOutput` 语义禁止重试/fallback，直接抛出 `ModelTimeoutError(phase: "stream_idle")`。
  - 非流式 `generate` 不启用空闲定时器（仍由 `firstResponseTimeoutMs` 与 `requestTimeoutMs` 约束）。
- `src/model/config.ts`、`src/model/kit.ts`、`src/cli.ts`：hub 与直连配置都接受可选正整数 `streamIdleTimeoutMs`，并透传到适配器；不配置时行为不变。

配置示例：

```json
{
  "baseUrl": "https://api.agnes-ai.cn/v1",
  "apiKey": "...",
  "model": "agnes-3.0-flash",
  "requestTimeoutMs": 600000,
  "firstResponseTimeoutMs": 45000,
  "streamIdleTimeoutMs": 45000
}
```

## 3. 测试与验证

- `tests/model-config.test.ts`：+3 项（两种配置形态接受、缺省不出现、非法值拒绝）。
- `tests/openai-timeout.test.ts`：+2 项（首响之后流式中段停滞在空闲期限中止且 phase=`stream_idle`；`ModelKitAdapter` 透传空闲期限）。
- 相关测试 3 文件 / 58 项通过。
- 验证门：`npm run typecheck` 通过；`npm test` **125 文件 / 1228 项**全通过；`npm run build` 通过；`git diff --check` 通过。

## 4. 限制与后续

- 空闲超时只覆盖流式响应；非流式响应没有逐 chunk 活动，仍由 `firstResponseTimeoutMs` / `requestTimeoutMs` 约束。
- 一旦输出过部分内容，空闲超时不会重试或 fallback（AU-90 语义），只把挂死变成快速失败；如何安全恢复中段断流需要另行设计（例如只对工具调用前阶段做保守重试）。
- 尚未在真实模型端点重新跑完整 `evals/real`；需要模型端点稳定后再验证。
