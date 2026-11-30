# ADR-0005：插件化边界（薄内核 + 扩展点，loop 内核一等公民）

- 状态：Accepted
- 日期：2026-11-30
- 决策人：owner

## 背景

用户核心要求："可扩展，后期可通过插件增强功能，还可以 RSI"。参考开源有两种路线：DeepSeek Harness 的"全插件化"（连 agent loop 都可替换），与 pi / Gemini CLI / Codex 的"薄内核 + 固定 loop"。

## 决策

auriga 采用**薄内核 + 扩展点注册表**：

- loop（调模型 → 执行 → 回喂 → 判终止）是**内核一等公民，不插件化**。
- 扩展点五类：`Tool`（工具注册）、`Hook`（生命周期钩子：run 前/后、每轮前/后）、`ModelAdapter`（模型接入）、`ContextAssembler`（上下文装配）、`Store`（会话/证据存储）。
- 落点：M1 落 Tool + ModelAdapter；M2 落 Hook；M3 落 Store/证据。
- 实现细则（Plugin/PluginHost 接口、三层分层、加载发现、安全边界）见 [`docs/design/plugin-system.md`](../design/plugin-system.md)。

## 护栏

- 扩展点接口稳定、版本化；内核不依赖任何具体扩展实现。
- 插件加载 fail-closed：坏插件报错隔离，不拖垮内核。

## 后果

- 得：内核稳定、可观测、可审计——这是 RSI（需要可 replay 的 trace 与可回滚的边界）的前提。
- 舍：不提供 DSH 式"任意替换 loop"的极致灵活；这是刻意的取舍。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-30 | Accepted 首版 |
