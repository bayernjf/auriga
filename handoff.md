# auriga — handoff

## 待办登记（标准）

> 本段是本产品唯一活跃待办入口；完成一项改 `[x]`，并在「最近变更」留证据。
> 最近同步：2026-11-30

<!-- tier0:todos v1 -->
| id | title | status | priority | owner | next | evidence | updated |
|---|---|---|---|---|---|---|---|
| AU-00 | 建仓：git init + 骨架 + 惯例 + GitHub public | closed | p1 | self | 已建仓 + 骨架（AGENTS/README/handoff/package/tsconfig/ci）+ GitHub public `bayernjf/auriga` | 仓内文件 | 2026-11-30 |
| AU-01 | HR-02 定位拍板（通用 harness vs Personal） | closed | p1 | owner | 已拍板：先通用终端 coding agent harness，Personal 后置 | bayjf `docs/tier0/Tier0-auriga-PRD-初稿-2026-11-30.md` | 2026-11-30 |
| AU-02 | HR-04 技术栈拍板（from scratch vs 开源二次开发） | closed | p1 | owner | 已拍板：from scratch 全自研，参考 Pi/Hermes/OpenCode/Claude Code/Codex/豆包 CLI 设计 | 同上 | 2026-11-30 |
| AU-03 | HR-03 与 agent-ops / zeus 边界 | closed | p2 | owner | 已拍板：auriga 为并列可选执行体，与第三方共存，不吸收 agent-ops/zeus | 同上 | 2026-11-30 |
| AU-04 | HR-05 入口形态（CLI / IDE / ACP / MCP） | closed | p2 | owner | 已拍板：M1 先 CLI，IDE/ACP/MCP 后置 | 同上 | 2026-11-30 |
| AU-05 | M1 最小闭环（agent loop + 工具调用 + 执行） | in_progress | p1 | self | 已立项，范围见 PRD §9；M0 研究先行 | `src/` `tests/` | 2026-11-30 |
| AU-06 | M0 参考研究（各开源 harness 架构对照） | in_progress | p1 | self | 通读 Pi/Hermes/OpenCode/Claude Code/Codex/豆包 CLI 的 loop/工具协议，产取舍笔记 | bayjf `docs/tier0/` | 2026-11-30 |
<!-- /tier0:todos -->

## 当前状态（2026-11-30 决策落地）

- 自有 Harness 产品（Auriga），Tier 0，方向已拍板（自研，反转 PD-9），命名 Auriga（npm `@bayjf/auriga`）。
- 定位：先通用终端 coding agent harness，Personal 后置（HR-02）。
- 技术栈：from scratch 全自研，参考 Pi/Hermes/OpenCode/Claude Code/Codex/豆包 CLI 设计（HR-04）。
- 边界：auriga 为并列可选执行体，与第三方共存，不吸收 agent-ops/zeus（HR-03）。
- 入口：M1 先 CLI，IDE/ACP/MCP 后置（HR-05）。
- M1 已立项；M0 参考研究先行。

## 最近变更

- 2026-11-30：HR-02/03/04/05 拍板 + PRD 初稿落 bayjf（`docs/tier0/Tier0-auriga-PRD-初稿-2026-11-30.md`）。M1 立项，M0 参考研究先行。
- 2026-11-30：建仓。git init + 骨架 + 惯例（AGENTS/README/handoff/package/tsconfig/ci）；GitHub public `bayernjf/auriga`（默认分支 main，工作分支 dev）。M1 未开工。
