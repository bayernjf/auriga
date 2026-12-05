# handoff 归档（2026-12-05 第九次）

> 从 [`../handoff.md`](../handoff.md) 的「最近变更」滚出，冻结只读，不再追加。

- 2026-12-05（AU-53）：HR-09 方案定稿与落地排期——owner 确认方案并授权排期。设计文档重写为详尽版（active）：讨论脉络、代码事实、ACP v1 精确字段与映射、权限流程、会话语义、hooks 配置、调用方影响；更正 9 处（权限接口本就可等待、走 hub 时没有文本流、插件 hooks 没接到 loop、ACP `mcpServers[].env` 是数组、`session/new` 没有 `models` 等）。ADR-0009 改 Accepted，PRD 的 HR-09 标为已拍板。新建落地排期 `docs/design/12-host-integration-rollout.md`：H1（12-06）→ H2（12-07～08，RSI 支线 AU-60 并行）→ H3（12-09～11）→ H4 ∥ H5（12-12）→ H6（12-13 起），三个发布航班。新增 AU-60（RSI 支线）、AU-61 / AU-62（待 owner：许可证、npm 发布授权与包名，截止 12-12）。随后 owner 拍板 npm 公开发布（包名 `@bayjf/auriga`，AU-62 结项），许可证暂不定（AU-61 继续 open）。未改代码。详见 `docs/iteration/2026-12-05-au-53.md`。
