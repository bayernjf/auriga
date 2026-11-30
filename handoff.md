# auriga — handoff

## 待办登记（标准）

> 本段是本产品唯一活跃待办入口；完成一项改 `[x]`，并在「最近变更」留证据。
> 最近同步：2026-11-30

<!-- tier0:todos v1 -->
| id | title | status | priority | owner | next | evidence | updated |
|---|---|---|---|---|---|---|---|
| AU-00 | 建仓：git init + 骨架 + 惯例 + GitHub public | closed | p1 | self | 已建仓 + 骨架（AGENTS/README/handoff/package/tsconfig/ci）+ GitHub public `bayernjf/auriga` | 仓内文件 | 2026-11-30 |
| AU-01 | HR-02 定位拍板（通用 harness vs Personal） | open | p1 | owner | 待 owner 选型 | bayjf `docs/tier0/Tier0-自有Harness产品-讨论-2026-11-30.md` | 2026-11-30 |
| AU-02 | HR-04 技术栈拍板（from scratch vs 开源二次开发） | open | p1 | owner | 待 owner 选型 | 同上 | 2026-11-30 |
| AU-03 | HR-03 与 agent-ops / zeus 边界 | open | p2 | owner | 待定 | 同上 | 2026-11-30 |
| AU-04 | HR-05 入口形态（CLI / IDE / ACP / MCP） | open | p2 | owner | 待定 | 同上 | 2026-11-30 |
| AU-05 | M1 最小闭环（agent loop + 工具调用 + 执行） | open | p1 | self | 待定位/技术栈拍板后开工 | `src/` `tests/` | 2026-11-30 |
<!-- /tier0:todos -->

## 当前状态（2026-11-30 建仓）

- 自有 Harness 产品（Auriga），Tier 0，方向已拍板（自研，反转 PD-9），命名 Auriga（npm `@bayjf/auriga`）。
- 定位（HR-02）/ 技术栈（HR-04）/ 边界（HR-03）/ 入口（HR-05）待 owner 拍板。
- M1 未开工。

## 最近变更

- 2026-11-30：建仓。git init + 骨架 + 惯例（AGENTS/README/handoff/package/tsconfig/ci）；GitHub public `bayernjf/auriga`（默认分支 main，工作分支 dev）。M1 未开工。
