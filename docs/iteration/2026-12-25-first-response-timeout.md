# 2026-12-25 模型首响超时（`firstResponseTimeoutMs`）

## 1. 问题

`requestTimeoutMs` 默认 600000ms（600 秒），且连接、等待响应头和流式响应体共用一个截止信号。v0.8.0 真实 eval 复测中，直连 `agnes-3.0-flash` 首轮冷启动 30–42 秒，并出现多次超过 100–180 秒无 assistant 响应；`evals/real` 单例 180 秒上限会在请求超时/fallback 触发前直接杀掉子进程，AU-90 的 fallback 也因此没有机会接管首响停滞。

## 2. 实现

- `src/model/resilience.ts`：`ModelTimeoutError` 新增可选 `phase`（`"request"` 默认 / `"first_response"`）；首响阶段超时消息为 `model first response timed out after Nms`，仍归类为 `timeout`（可重试、可 fallback）。
- `src/model/openai.ts`：
  - `OpenAIConfig` 新增可选 `firstResponseTimeoutMs`。
  - 每次尝试创建 `attemptWatch`：组合调用方 abort、整体 `requestTimeoutMs`（默认 600 秒，0 关闭）与首响定时器；首响定时器触发时 abort 当前请求。
  - 流式请求在收到首个输出增量（文本 delta、tool-call 增量）或结束标记时清除首响定时器；非流式请求在完整 JSON 响应解析后清除。每次成功/失败/重试前都清理定时器。
  - 不配置 `firstResponseTimeoutMs` 时行为与原来完全一致，仍由 `requestTimeoutMs` 单独兜底。
- `src/model/config.ts`：hub 与直连配置都接受可选正整数 `firstResponseTimeoutMs`，非法值报错。
- `src/model/kit.ts` / `src/cli.ts`：`ModelKitConfig` 与 CLI 的单适配器构建链透传 `firstResponseTimeoutMs`；fallback 链每个目标自动使用同一配置。
- README 模型配置小节补充说明。

配置示例（直连 `~/.auriga/model.agnes-cn.json`，不要把密钥写进仓库）：

```json
{
  "baseUrl": "https://api.agnes-ai.cn/v1",
  "apiKey": "...",
  "model": "agnes-3.0-flash",
  "requestTimeoutMs": 600000,
  "firstResponseTimeoutMs": 45000
}
```

`firstResponseTimeoutMs` 是单次尝试从发请求到首个输出/完整响应的上限；超时后按 AU-90 策略重试（超时默认最多 3 次尝试），仍失败且配置了 `fallbackModels` 时切换到备用模型。注意 3 次尝试会叠加首响等待时间，给 `evals/real` 的 180 秒单例留预算时应选更小的值（例如 30–45 秒）。

## 3. 测试与验证

- `tests/model-config.test.ts`：+3 项（两种配置形态接受、缺省不出现、非法值拒绝）。
- `tests/openai-timeout.test.ts`：+5 项（流式首响前停滞在首响期限中止、已输出后仍受整体期限约束、非流式首响期限、fallback 在主模型首响超时后接管、ModelKitAdapter 透传首响期限）。
- 相关测试 4 文件 / 61 项通过。
- 验证门：`npm run typecheck` 通过；`npm test` **125 文件 / 1223 项**全通过；`npm run build` 通过；`git diff --check` 通过。

## 4. 限制与后续

- 首响定时器只在第一个输出/完整响应前生效；已输出部分内容后的停滞仍由整体 `requestTimeoutMs` 兜底，且按 AU-90 语义一旦有部分输出就不再重试/fallback，避免重复输出与重复工具调用。
- 直连形态的 `fallbackModels` 仍复用同一 `baseUrl`/`apiKey`；跨 provider 独立 endpoint 仍需要后续设计。
- 本次未重跑真实模型 eval；后续可以先给直连配置加 `firstResponseTimeoutMs`，再配合 `--eval-timeout` 放宽单例上限复测。
