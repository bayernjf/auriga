# AGENTS.md — auriga 工程规则

本仓是自有 Harness 产品（Auriga）：通用 agent harness / 执行引擎。

## 定位

- 自有 Harness：大模型 + 工具调用循环 + 终端/文件系统/浏览器执行的执行引擎（对标 Claude Code / Codex / OpenCode / 豆包 CLI）。
- 分类 **Tier 0**（自研，2026-11-30 反转 PD-9 由「先不自研」改为「自研」）。
- HR-01～HR-09 已全部拍板：自研（Tier 0）/ 通用终端 coding agent harness / 并列可选执行体与第三方共存 / from scratch 全自研 / M1 先 CLI / 命名 Auriga（npm `@bayjf/auriga`）/ 已建仓 / 长期定位 = RSI AI Agent（递归自我改进，最重要）/ 可被多 agent 宿主发现与驱动（HR-09，2026-12-05；方案见 `docs/design/11-host-integration.md`，排期见 `docs/design/12-host-integration-rollout.md`）。决策寄存器见 bayjf `docs/tier0/DISCUSSIONS.md` §10，正式 PRD 见 `docs/prd/PRD.md`。

## 硬边界

- 定位为**执行引擎层**，不吸收 agent-ops（控制面）/ zeus（编排）——已拍板（HR-03）。
- 禁止把密钥 / token / cookie 写进仓库。
- 默认不联网；需要联网的能力由调用方显式配置。

## 工程纪律

- Node ≥ 20.3（`engines`，H1 实测下限；开发与 CI 用 22），ESM，import 路径带 `.js` 后缀。
- TypeScript 严格全开：`strict` / `noUncheckedIndexedAccess` / `exactOptionalPropertyTypes` / `noUnusedLocals` / `noUnusedParameters`。
- 命令格式 / 模型变化必须同步 `README.md` 与 `handoff.md`。

## 文档与素材

- 工程文档（git 追踪）：`docs/{prd,design,decisions,iteration,references}/`。
  - `prd/` 正式 PRD；`design/` 架构决策矩阵与 RSI 实现路径；`decisions/` ADR；`iteration/` 开发过程与迭代路线；`references/` 借鉴点与 license 归属。
- 个人素材（**不追踪**，`.gitignore` 已忽略 `materials/`）：`materials/zh/`（中文）、`materials/en/`（英文）。
- **每次设计方案落地**，同步做两件事：① 在 `docs/iteration/` 记录开发过程与迭代路线；② 整理成素材落 `materials/{zh,en}/`。

## 验证门

```bash
npm run typecheck && npm test && npm run build
```

## 提交

- 英文原子提交：`<type>(<scope>): <subject>`。
- 提交作者必须是用户本人，禁止 AI co-author trailer。
- 未授权不得 commit / push。

## 全局文档与 Git 规范

- Git 分支、提交、PR：优先读本地 `../bayjf/docs/GIT-CONVENTION.md`；远程/CI 兜底读 [GitHub](https://github.com/bayernjf/bayjf/blob/dev/docs/GIT-CONVENTION.md)。
- 文档目录、命名、handoff 与归档：遵循 [`bayjf/docs/DOC-CONVENTION.md`](../bayjf/docs/DOC-CONVENTION.md)。
- 本仓文档入口：[`docs/README.md`](docs/README.md)。
