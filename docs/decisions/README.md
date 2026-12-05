# ADR 索引

auriga 的架构决策记录（Architecture Decision Records）。

- 每个 ADR 只记录一个**难逆转 / 影响后续结构**的决策。
- ADR-0001～0004 是 M1 的四条 loop 决策；ADR-0005～0008 是架构级决策（插件边界 / 协议栈 / 记忆-Dream 分层 / RSI 自优化闭环）；ADR-0009 是宿主接入契约（ACP 提前落地）。
- 状态流转：`Proposed` → `Accepted` → `Superseded`（被新 ADR 取代时标注）。

## 模板

每个 ADR 固定五个字段：

- **状态（Status）**：Proposed / Accepted / Superseded
- **日期（Date）**：YYYY-MM-DD
- **决策人（Deciders）**：owner
- **背景（Context）**：为什么需要决策、可选方案与权衡
- **决策（Decision）**：最终采纳的结论
- **护栏（Guardrails）**：决策附带的边界与可配置约束
- **后果（Consequences）**：收益与代价、未来演进点

## 索引

| 编号 | 主题 | 状态 | 日期 |
|---|---|---|---|
| ADR-0001 | M1 上下文策略：全量回喂 | Accepted | 2026-11-30 |
| ADR-0002 | M1 工具调用：串行（协议预留并行） | Accepted | 2026-11-30 |
| ADR-0003 | M1 轮次上限：MAX_TURNS=50（可配置） | Accepted | 2026-11-30 |
| ADR-0004 | M1 工具输出截断：8K tokens（留头尾，可配置） | Accepted | 2026-11-30 |
| ADR-0005 | 插件化边界：薄内核 + 扩展点，loop 内核一等公民 | Accepted | 2026-11-30 |
| ADR-0006 | 协议栈定位：MCP 向下、ACP 向上、A2A 不做 | Accepted | 2026-11-30 |
| ADR-0007 | 记忆与 Dream 分层：Working/Episodic/Semantic/Procedural + Dream 后置 | Accepted | 2026-11-30 |
| ADR-0008 | RSI 自优化闭环与四门槛（eval 独立/回滚/审批/预算硬停） | Accepted | 2026-11-30 |
| ADR-0009 | 宿主接入契约：ACP 提前落地、对齐主流 CLI 惯例、经 ACP Registry 登记 | Accepted | 2026-12-05 |
