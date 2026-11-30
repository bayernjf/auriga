# AGENTS.md — auriga 工程规则

本仓是自有 Harness 产品（Auriga）：通用 agent harness / 执行引擎。

## 定位

- 自有 Harness：大模型 + 工具调用循环 + 终端/文件系统/浏览器执行的执行引擎（对标 Claude Code / Codex / OpenCode / 豆包 CLI）。
- 分类 **Tier 0**（自研，2026-11-30 反转 PD-9 由「先不自研」改为「自研」）。
- 具体定位（HR-02）、技术栈起点（HR-04）、与 agent-ops/zeus 边界（HR-03）、入口形态（HR-05）待 owner 拍板，讨论底稿见 `bayjf/docs/tier0/Tier0-自有Harness产品-讨论-2026-11-30.md`。

## 硬边界

- 定位为**执行引擎层**，不吸收 agent-ops（控制面）/ zeus（编排）——边界 HR-03 待定。
- 禁止把密钥 / token / cookie 写进仓库。
- 默认不联网；需要联网的能力由调用方显式配置。

## 工程纪律

- Node ≥ 22，ESM，import 路径带 `.js` 后缀。
- TypeScript 严格全开：`strict` / `noUncheckedIndexedAccess` / `exactOptionalPropertyTypes` / `noUnusedLocals` / `noUnusedParameters`。
- 命令格式 / 模型变化必须同步 `README.md` 与 `handoff.md`。

## 验证门

```bash
npm run typecheck && npm test && npm run build
```

## 提交

- 英文原子提交：`<type>(<scope>): <subject>`。
- 提交作者必须是用户本人，禁止 AI co-author trailer。
- 未授权不得 commit / push。
