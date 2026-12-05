# ADR-0009：宿主接入契约（ACP 提前落地、对齐主流 CLI 惯例、经 ACP Registry 登记）

- 状态：Accepted
- 日期：2026-12-05
- 决策人：owner

## 背景

ADR-0006 把 ACP 定为「向上」协议但后置，触发条件是「接 IDE」。2026-12-05 owner 提出诉求：auriga 要能被
Orca、Multica 这类多 agent 宿主发现并驱动，并且遵循行业通用规范而不是为某一家做私有适配（PRD 的 HR-09）。

评估结论（证据见 [`docs/iteration/2026-12-05-au-52.md`](../iteration/2026-12-05-au-52.md)）：

- 这类宿主都按写死的名单识别 agent，新 CLI 装到 PATH 上也不会被找出来。
- 被驱动需要满足契约：Multica 的运行时经 ACP 或厂商私有协议驱动，自定义运行时必须兼容已有的协议族；
  Orca 托管交互式 TUI 并靠 hooks 收事件。两者都要求 PATH 上有稳定命令、`--version`、免确认开关和安装渠道。
- 行业里通用的「被发现」渠道是 ACP Registry；ACP v1 是现行版，Claude、Codex、Gemini、Cursor 等都在册。
- auriga 现状不满足：没有会话协议，失败时退出码是 0，不认 `--`，未发布，仓库没有许可证。

可选方案：

| 方案 | 收益 | 代价 |
|---|---|---|
| (a) 为 Orca、Multica 各做私有适配 | 最快进这两家 | 两套适配，随对方版本腐化；换个宿主要重来 |
| (b) 兼容 Claude Code 的无头协议 | Multica 的 `claude` 族可直接用 | 私有格式，无规范可依，随时可能变 |
| (c) 原生 ACP + 对齐通用 CLI 惯例 + Registry 登记 | 一次实现，所有讲 ACP 的客户端可用 | 工作量最大；进内置名单仍取决于对方 |
| (d) 维持后置 | 无 | 诉求无法达成 |

## 决策

1. **ACP v1 作为对外的会话协议**，以 `auriga acp` 子命令提供。ACP 的触发条件从「接 IDE」扩展为「被任何宿主
   驱动」，提前落地；用官方 TypeScript SDK 实现。这是 auriga 的第一个运行时依赖（SDK 自身不带依赖，要求装
   `zod`），PRD §4 允许依赖通用库。SDK 在 Node 20 上验证不通过时退回自研协议层，SDK 只作开发依赖。
2. **命令行向 Claude Code 的无头惯例对齐**：只取通用开关（`-p`、`--output-format`、会话 id、`--mcp-config`、
   免确认开关、非零退出码、`doctor` / `update`），不承诺完整兼容。
3. **以 ACP Registry 作为通用登记渠道**。Orca、Multica 的内置名单作为后续的上游沟通，不为进名单做私有适配。
4. ADR-0006 的其余结论不变：MCP 向下，A2A 不做。
5. **内核 loop 不改。** 宿主接口层消费一条内部事件流，它由「事件日志分流 + 文本增量」拼成；所有适配器
   （ACP、`stream-json`、hooks）共用这一条。
6. **`auriga acp` 默认只读并向客户端逐次请求权限**；免确认靠显式开关。宿主可能自动放行，所以默认值不放宽。

方案与规格见 [`docs/design/11-host-integration.md`](../design/11-host-integration.md)；
落地顺序与排期见 [`docs/design/12-host-integration-rollout.md`](../design/12-host-integration-rollout.md)。

## 护栏

- 内核 loop 不改。宿主接口是外层适配。
- 只声明已实现的 ACP 能力；用 SDK 的默认 v1 入口，v2 出正式版前不追。
- 默认权限不放宽；不认识的授权结果一律当拒绝；只执行被批准的那一次操作。
- 宿主递来的 MCP 配置只按声明的命令与参数启动，不过 shell；MCP 工具不遮蔽内置工具；凭据不落日志、不进模型上下文。
- hooks 只读用户级配置，不读仓库级配置。
- 对外动作（发布到 npm、提 PR、提 issue）逐项取得授权后再做。

## 后果

- 收益：讲 ACP 的客户端都能驱动 auriga；事件流编码只做一次，ACP 与 `stream-json` 共用；失败退出码从 0 改为
  非零，现有集成方（apollo / agent-ops）不再把失败读成成功。
- 代价：新增宿主接口层与会话存储；引入第一个运行时依赖；走 model-hub 的适配器要补流式（现在没有文本流）；
  需要先定许可证与 npm 发布方式。
- 演进点：ACP v2；Multica 是否提供通用 `acp` 协议族；hooks 事件集可扩展；Claude Code 兼容桥仅在需要短期
  验证时再评估。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-05 | Proposed 首版（AU-52），待 owner 拍板 |
| 2026-12-05 | Accepted（AU-53）：owner 确认方案并授权排期（「方案搞好了，需要你排期做里程碑然后安排落地顺序」）。补充决策 1 的依赖说明、决策 5（内核不改的实现方式）、决策 6（`acp` 的默认权限）；护栏补 MCP 命名空间与 hooks 只读用户级配置。许可证仍待 owner 拍板，只影响登记（H6）；npm 发布已拍板（公开发布，`@bayjf/auriga`） |
