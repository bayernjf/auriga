# M3 实施方案 · session-log 驱动 loop + effect sandwich

> 状态：草案，待 owner 拍板。
> 来源：M0 洞察 3（Agnes effect sandwich）、洞察 4（DSH session-log 驱动 loop）。
> 目标：为 auriga 长期定位 RSI（可审计的自优化闭环）打地基——事件日志是唯一事实来源，loop 可替换、工具执行可追溯可恢复。

## 一句话

把 loop 从「内存 session 驱动」升级为「append-only 事件日志驱动」，并在工具执行两侧加 intent/settled 成对事件（effect sandwich）；M1/M2 行为不回归。

## 为什么现在做

- M1/M2 已可运行（mock + 真模型 + 截断 fail + steering），但 `runAgentLoop` 内部维护内存 `session.messages` 数组，loop 是**有状态 driver**——DSH 洞察指出「loop 可替换」的真相是：事件日志是唯一事实来源，loop 只是无状态 driver。
- RSI 四门槛要求「证据独立 + 回滚可执行 + 审批有人 + 预算有上限」；effect sandwich 的 intent/settled 成对是「工具执行可追溯、进程中断后可 reconcile」的最小证据单元。
- 两件事都属架构演进，趁 loop 还小（约 90 行）重构成本最低。

## 两个核心改动

### 1. session-log 驱动 loop（DSH）

现状：`runAgentLoop` 维护 `session.messages`，每轮 `push` 模型输出和工具结果。

M3：新增 append-only 事件日志（`src/log/`），loop 改为无状态 driver——每轮从日志 `replayMessages()` 重建上下文，模型输出/工具结果/steering/终止作为事件 `append` 回日志。

事件类型（初版）：

| 事件 | 载荷 | 说明 |
|---|---|---|
| `goal` | `message` | 初始 goal（user role） |
| `assistant` | `message` | 模型输出（含 toolCalls/finishReason） |
| `steering` | `message` | 交互式注入的 user 消息 |
| `tool_intent` | `call` + `effectId` | 工具执行前 |
| `tool_settled` | `call` + `effectId` + `result` | 工具执行后 |
| `tool_error` | `call` + `effectId` + `error` | 执行异常（含工具拒绝） |
| `termination` | `term` | 终止原因与结果 |

`EventLog` 接口：`append(event)` / `replayMessages()` / `pendingEffects()`（未 settle 的 intent）。

**M3 只做内存实现**（`InMemoryEventLog`），落盘（SQLite/WAL，Hermes compression rotation 前置）后置到 M4。

### 2. effect sandwich（Agnes）

现状：`ToolResult` 只有 `ok/output/truncated/error`，工具执行无成对记录。

M3：`ToolResult` 加 `effectId?: string`；loop 在调用 executor 前 append `tool_intent`，执行后 append `tool_settled`（或 `tool_error`）。effectId 由 loop 分配（初版直接复用 `call.id`，简单可靠），`pendingEffects()` 暴露未 settle 的 intent，供 resume reconcile（M4 接）。

价值：工具执行可追溯；进程中途挂掉后能识别「哪些工具已 settle、哪些只有 intent 未 settle」。

## 分步（边写边提交，英文原子 commit）

1. **M3-1 事件日志抽象**：`src/log/events.ts` + `src/log/event-log.ts`（`InMemoryEventLog` + `replayMessages` + `pendingEffects`）+ 单测。
2. **M3-2 loop 重构为无状态 driver**：`runAgentLoop` 用日志替代内存 `session.messages`，行为签名不变；M1/M2 测试全部不回归。
3. **M3-3 effect sandwich**：`ToolResult.effectId` + loop 加 `tool_intent`/`tool_settled`/`tool_error` 事件 + `pendingEffects` 单测。
4. **M3-4 验证 + 文档**：typecheck/test/build 全绿；handoff + iteration 登记。

## 验收

- `npm run typecheck && npm test && npm run build` 全绿。
- M1 空目录闭环（读 README→写文件→跑命令→完成）不回归。
- M2 三护栏不回归：截断 fail、steering 队列、model-hub 真跑。
- `replayMessages()` 重建的消息序列与当前 `session.messages` 语义一致（现有测试断言 turns/reason 不变）。

## 后置（本次不做）

- 日志落盘（SQLite/WAL）→ M4（会话恢复前置）。
- compression rotation（Hermes）→ M4+。
- resume reconcile（用 `pendingEffects` 重启未 settle effect）→ M4。
- Dream 离线记忆巩固 → M3 之后（已定）。

## 待拍板

1. **顺序**：建议 M3-1 → M3-2 → M3-3（日志先行，effect 建立在日志之上）。是否同意？
2. **持久化**：M3 只做内存日志、落盘留 M4。是否同意？
3. **effectId 来源**：初版复用 `call.id`，不引入独立 effect 标识层。是否同意？
