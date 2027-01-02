# 2027-01-02 AU-163 MCP sampling 内建支持（opt-in）

> 状态：done（commit `e0fd2b3`）
> 最后核对：2027-01-02
> 事实源：本文档 + `src/mcp/sampling.ts` + `src/mcp/client.ts` + `src/cli.ts` + `src/host/acp/server.ts` + `tests/mcp-sampling.test.ts` + `tests/mcp-modern.test.ts` + `tests/acp-server.test.ts`

## 1. 背景

- AU-137 / AU-140 / AU-152 记录了同一处 MCP 缺口：客户端只内建了 `roots/list`，没有内建 `sampling/createMessage`（与 `elicitation/create`）语义；服务端发起的 sampling 请求只能由调用方通过 `setRequestHandler()` 自行扩展，且 2026-07-28 MRTR 的 `inputRequests` 也不会自动处理 sampling。
- 期望：把 `sampling/createMessage` 做成 harness 内建能力并**默认关闭**，只有显式 opt-in 时才在握手/现代 `_meta` 中声明 `sampling` capability，避免 MCP server 对未同意的会话消耗模型调用；同时保持 `setRequestHandler()` 扩展点，不破坏既有调用方。

## 2. 实现

- `src/mcp/types.ts`：新增 `McpSamplingTextBlock` / `McpSamplingMessage` / `McpSamplingRequest` / `McpSamplingResult` / `McpSamplingHandler`。
- `src/mcp/sampling.ts`（新增）：
  - `parseSamplingRequest()`：只接受 `role` 为 `user`/`assistant`、`content` 为 text block 或其非空数组；`maxTokens` 必须为正整数；`systemPrompt` / `temperature` / `stopSequences` / `modelPreferences` / `includeContext` / `metadata` 类型校验；拒绝非空 `tools` 与任意 `toolChoice`；非法参数抛 `McpSamplingRequestError`（`-32602`）。
  - `validateSamplingResult()`：要求 `role: "assistant"`、text content block、非空 `model` 字符串、可选字符串 `stopReason`，返回规范化结果；非法结果抛普通 `Error`（由 client 映射 `-32603`）。
  - `createModelSamplingHandler()`：把 systemPrompt + 文本消息转成内部 `Message[]`，以空工具列表调用会话 `model.generate(messages, [], signal)`；返回 `{role: "assistant", content: text, model, stopReason}`（`finishReason === "length"` → `maxTokens`，否则 `endTurn`）；默认每个 handler 最多 16 次 sampling 请求；调用期间把 `model.feature` 设为 `mcp-sampling` 并在 finally 恢复；通过 `onUsage` 回传 usage、通过 `onSwitchEvents` 回传 fallback 审计事件；支持 `AbortSignal`。
- `src/mcp/client.ts`：`McpClientOptions.sampling?: McpSamplingHandler`；仅当提供 handler 时 capability 加入 `sampling: {}`（与 `roots: {}` 并存）；`handleServerRequest` 在 `roots/list` 之后处理 `sampling/createMessage`（参数解析 → handler → 结果校验），异常按 `error.code` 或 `-32603` 返回；未提供 handler 时仍回落到 `setRequestHandler()` 或 `-32601`。该路径同时覆盖 legacy 服务端请求与 2026-07-28 MRTR 的 `inputRequests`。
- `src/mcp/load.ts`：`loadMcpServer()` 增加 `options: { sampling?: McpSamplingHandler }`；`connectMcpServers()` 第 4 参数接收同样选项并透传各 server。
- `src/cli/args.ts` + `src/cli.ts`：新增 `--mcp-sampling`（默认缺省/关闭）；启用时以当前会话 `model` 创建 sampling handler，把 sampling 调用产生的 `usage` 事件与 `model_switch` 事件追加到当前会话日志（在日志 / stream-json tap / 交互 `/new` 切换日志时同步更新引用）；`acp` 子命令透传 `mcpSampling: true`；`--help` 补充 `--mcp-config` 与 `--mcp-sampling` 说明。
- `src/host/acp/server.ts`：`AcpOptions.mcpSampling?: boolean`；`session/new|load|resume` 开启时为每个 session 用 `runtime.model` 创建 handler 并写入该 session 的日志；`attachMcpServers()` 把 handler 传给 `connectMcpServers()`。
- `tests/fixtures/mcp-mock-server.mjs`：新增 `MCP_MOCK_SAMPLING_ON_CALL=1` 分支，`echo` 调用时向客户端发 `sampling/createMessage`，把返回结果拼成 `sampling:<text>|model=<model>|role=<role>|stop=<stopReason>`，错误则返回 `sampling-error:<code>:<message>`。

## 3. 测试与验证

- `tests/mcp-sampling.test.ts`（新增 8 项）：`parseSamplingRequest` 正反例、`validateSamplingResult`、`createModelSamplingHandler`（系统/消息转换、空工具列表、AbortSignal、feature 设置/恢复、usage/model_switch 回调、16 次上限与取消）、`McpClient` capability 仅在配置 handler 时声明、legacy 请求正常/错误/无 handler 回落、stdio 端到端 mock sampling、`loadMcpServer` 透传 handler。
- `tests/mcp-modern.test.ts`（+1，共 21 项）：MRTR `input_required` 中的 `sampling/createMessage` 经 `inputRequests` 计算并回填 `inputResponses`，且 `_meta["io.modelcontextprotocol/clientCapabilities"]` 为 `{ sampling: {} }`。
- `tests/acp-server.test.ts`（+2）：`mcpSampling: true` 时 ACP 会话用自身模型回答 MCP sampling（断言模型收到 systemPrompt + 采样消息，工具结果带回采样文本）；默认关闭时不广告能力并返回 `-32601`。
- `tests/cli-args.test.ts`（+1，共 45 项）：`--mcp-sampling` 默认 undefined、显式传入为 true。
- 验证门：`npm run typecheck` 通过；`npm test` **138 文件 / 1504 passed / 3 skipped（1507 项）** 全绿；`npm run build` 通过。

## 4. 限制

- 当前模型适配器不支持按请求覆盖 `maxTokens`、`temperature`、`stopSequences`；这些字段完成类型校验后会被接受但不强制，实际使用会话自身的输出上限与采样参数。
- sampling 的 token 用量作为额外的 `usage` 事件写入会话日志（`auriga stats` 可统计），但主 loop 的 `Termination.usage` 不包含 sampling 消耗；`model` 为 `unknown` 时不写入 usage 事件的 `model` 字段。
- 模型适配器若没有 `lastModel`，采样结果中的 `model` 为 `unknown`。
- 未实现 `elicitation/create` 内建支持，仍由 `setRequestHandler()` 自定义处理；`mcp-modern` 的 MRTR sampling 覆盖走 fake transport 单测，真实现代服务端端到端由后续按需补充。
