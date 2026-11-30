# M2 实施方案 · 三护栏（截断 fail / steering 队列 / model-hub 真跑）

> 状态：**已落地**（对应 commit `4a91ba2` / `08d3549` / `fe082f7` / `4bc99c6`）。
> 来源：M0 洞察 1（Pi 截断 tool call 直接 fail）、洞察 2（Pi/DSH steering/follow-up 队列）、M1 后置项（model-hub 直连）。

## 一句话

在 M1「能跑」之上补三条护栏：模型输出被 token 截断时不执行残缺 tool call、交互式中途可注入 steering、模型目录（model-hub）真连上游。目标不是新功能，而是把 M1 的「脚本演示」推进到「真实模型可控地跑」。

## 为什么是这三件

- M1 的 `ADR-0004` 只管「工具输出」的 8K 截断；Pi 指出「模型输出」同样会被 token 限制截断（`stopReason==="length"`），截断消息里的 tool call 参数可能不完整——直接执行会写出残缺副作用，必须先 fail 再让模型重发。
- M1 只有「goal → loop」单层，无法在运行中追加/转向；Pi/DSH 都有 steering/follow-up 队列，是交互式 harness 的基本件。
- M1 的 ModelAdapter 只有 mock + 手写 OpenAI 兼容直连，尚未打通本机 model-hub 目录；不打通就永远是脚本演示。

## 三个改动

### 1. 截断 fail（Pi 式护栏）

- `Message` 增加 `finishReason?: string`；`openai.ts` 解析上游 `finish_reason`。
- loop 中当 `finishReason === "length"` 时，遍历该轮 `toolCalls`，逐个回喂 `tool_error`（不执行、提示「模型输出达 token 上限、参数可能截断、请重发」），随后 `continue` 重发；`turns >= maxTurns` 仍强停。

### 2. steering 队列

- `LoopDeps` 增加 `getSteeringMessages?: () => Promise<Message[]>`。
- loop 在「无 tool call」时先 drain steering 队列再决定是否 completed——让运行中的指令优先于结束判定。
- CLI 交互式升级：readline 后台把输入喂进队列；agent 完成后剩余行作为下一个 follow-up goal（运行中注入 + 跑完追加）。

### 3. model-hub 真跑

- `ModelHubAdapter`：带 project token 拉 `GET /pub/v1/models` → 按 model code/alias 或 `role=primary` 选模型 → 解析上游 `base_url` / `api_key` / `endpoints.chat`（`/chat/completions`）→ 委托 `OpenAIAdapter` 直连上游。
- CLI env 三档：① `MODEL_HUB_URL`+`MODEL_HUB_TOKEN`（目录优先）；② `MODEL_HUB_BASE_URL`+`MODEL_HUB_API_KEY`+`MODEL_NAME`（直连）；③ 都没有 → mock 兜底。

## 分步（英文原子 commit）

1. **M2-1 截断 fail**（`4a91ba2`）
2. **M2-2 steering 队列**（`08d3549` + `fe082f7`）
3. **M2-3 model-hub 真跑**（`4bc99c6`）

## 验收

- `npm run typecheck && npm test && npm run build` 全绿（21 测试）。
- 真跑 `doubao-seed-evolving`：`-p "Reply with exactly: OK"` → 输出 `OK`、1 轮 completed。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-01 | 补记：三护栏已落地并提交（此前只落在 handoff/iteration，未单独立 design 文档） |
