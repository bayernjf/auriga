# ADR-0007：记忆与 Dream 分层（Working/Episodic/Semantic/Procedural + Dream 后置）

- 状态：Accepted
- 日期：2026-11-30
- 决策人：owner

## 背景

用户点名要讨论记忆、知识库、Dream 机制。需要分层，避免与 zeus DataDomain 重复，且不违背 HR-03（不吸收 zeus/agent-ops）。

## 决策

| 层 | 含义 | auriga | 阶段 |
|---|---|---|---|
| Working | 本轮上下文 | 全量回喂（ADR-0001） | M1 |
| Episodic | 任务历史/trace | 证据模型 append-only 可 replay | M3 |
| Semantic | 沉淀知识 | 后置，作为工具接入（不内建向量库） | 后置 |
| Procedural | Skill/流程 | 后置，走 Skill 机制 | 后置 |

- **Dream（离线记忆巩固）后置到 M3 之后**：Dream 依赖历史 transcript（= M3 证据产出），M4+ 再考虑。现在只埋两个前提：证据可 replay、`Store` 可枚举历史会话。
- 知识库**不内建**，作为工具/MCP 接入（M2+）。

## 护栏

- Dream 不做无门自动改记忆（延续 §12 纪律）；无独立 eval、回滚、审批门不上线。
- Semantic 记忆不内建向量库，避免与 zeus DataDomain 重复。

## 后果

- M1 无记忆巩固，但 `Evidence`/`Session` 数据结构已为 M3 证据 + M4+ Dream 预留，后期不重构内核。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-30 | Accepted 首版 |
