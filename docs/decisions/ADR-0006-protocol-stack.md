# ADR-0006：协议栈定位（MCP 向下、ACP 向上、A2A 不做）

- 状态：Accepted
- 日期：2026-11-30
- 决策人：owner

## 背景

协议层决定 auriga 的接口边界。三个协议分工：MCP = agent↔工具；ACP = 编辑器↔agent；A2A = agent↔agent。做 agent 本体通常"向上 ACP、向下 MCP"。

## 决策

- **MCP 向下**：工具协议对齐 MCP 的 JSON Schema（M1 就兼容，`inputSchema` 同构）；MCP client 作为"外部工具接入总线"后置（M2+）。auriga 是 MCP client，不是 MCP server。
- **ACP 向上**：后置（HR-05 已定 M1 只 CLI）；M2+ 若接 IDE 再实现，auriga 作 ACP server。
- **A2A 不做**：多 agent 协作是 zeus/agent-ops 职责（HR-03 不越界），auriga 定位单 agent 执行引擎。

## 护栏

- 工具 `inputSchema` 必须是 JSON Schema（与 MCP 对齐），不引入私有 schema 方言。
- 不引入 A2A 依赖；多 agent 需求一律外抛给 zeus/agent-ops。

## 后果

- M1 只锁定协议形状（JSON Schema 工具定义 + 串行数组协议），不实现 MCP client / ACP server；未来接 IDE 或外部工具不改内核。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-30 | Accepted 首版 |
| 2026-12-05 | ACP 的触发条件由 [ADR-0009](ADR-0009-host-integration-contract.md) 扩展（Accepted）：从「接 IDE」扩展为「被任何宿主驱动」；本 ADR 的方向不变 |
