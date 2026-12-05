# Auriga PRD

> 状态：**v0.2（正式 PRD，随代码走）**。决策基线 HR-01～HR-09（HR-09 于 2026-12-05 新增并拍板）。
> 讨论底稿：bayjf [`Tier0-auriga-PRD-初稿-2026-11-30.md`](../../../bayjf/docs/tier0/Tier0-auriga-PRD-初稿-2026-11-30.md)；决策寄存器：bayjf [`DISCUSSIONS.md`](../../../bayjf/docs/tier0/DISCUSSIONS.md) §10。

## 1. 一句话定位

Auriga 是 000mycodes 的自有 Harness（Tier 0，npm `@bayjf/auriga`）：一个**通用终端 coding agent 执行引擎**，与 Claude Code / Codex / OpenCode / 豆包 CLI 并列可选、共存不排他。

## 2. 最重要的一点：长期定位 = RSI AI Agent

auriga 的长期目标是成为一个 **RSI AI Agent**——递归自我改进的 AI Agent（RSI = Recursive Self-Improvement，递归式自我改进/递归自迭代）。这是本产品"最重要的一点"，后续所有"要不要提前设计"的判断都以它为准。与金融 RSI（相对强弱指标）、医学 RSI（重复性劳损）无关，定义出处见 bayjf [`Tier0-四项战略议题-2026-11-18.md`](../../../bayjf/docs/tier0/Tier0-四项战略议题-2026-11-18.md) §12。

**三层关系（自修改 → 自我改进 → RSI）**：

| 层次 | auriga 对应 | 现状 |
|---|---|---|
| 自修改 | 改自己的代码/参数 | loop 执行工具即可做到 |
| 自我改进 | 固定框架内越做越好 | 依赖证据 + eval + 回滚 |
| RSI | 改进"产生改进的机制"（搜索/评估/研究策略） | 远期，先等 trace/eval 稳定 |

- auriga 的 loop（调模型 → 执行 → 回喂 → 再调）本身就是"递归自迭代"的底层原语。
- **M6 自举**（用 auriga 开发 auriga）是 RSI 的最直接前兆。

**现实边界（延续 §12 纪律，不夸大）**：

- M1 只做 loop 最小闭环，**不对外宣称 RSI**。
- 严格 RSI 需四条基础设施缺一不可：证据模型（可审计 trace）→ 独立 eval → 回滚 → 审批门；否则只是"无门的自动改代码"。
- 先做"可审计的自优化闭环"（任务 trace → 失败分类 → 策略建议 → 人审 → 小范围验证 → 沉淀 Skill/Playbook），再谈 RSI。

**设计预留（"提前设计"的落点）**：

| 预留点 | 对应 | 为什么现在埋 |
|---|---|---|
| 证据模型（`Evidence`/`Termination`） | M1 埋点、M3 落地 | 不埋就要改内核；是自优化闭环的前提 |
| 预算/轮次/重试硬停 | ADR-0003/0004（可配置） | 避免自我改进循环失控 |
| 协议扩展点（并行/压缩/沙箱） | ADR-0001/0002 | RSI 需要的 eval/回滚/权限都在这些缝里 |

## 3. 决策基线（HR-01～09）

| ID | 结论 |
|---|---|
| HR-01 | 自研（反转 PD-9），Tier 0 |
| HR-02 | 先做通用终端 coding agent harness，Personal 后置 |
| HR-03 | 并列可选执行体，与第三方共存，不吸收 agent-ops/zeus |
| HR-04 | from scratch 全自研，参考 9 个开源 harness 设计，不 fork 二次开发 |
| HR-05 | M1 先 CLI（交互 + `-p` 非交互） |
| HR-06 | 命名 Auriga（npm `@bayjf/auriga`） |
| HR-07 | 已建仓 `bayernjf/auriga` |
| HR-08 | **长期定位 = RSI AI Agent（递归自我改进），最重要** |
| HR-09 | **可被多 agent 宿主发现与驱动**（owner 于 2026-12-05 提出诉求并拍板；方案见 ADR-0009），见 §8 |

## 4. 架构分层与扩展点

```
CLI 层     auriga "<目标>"（交互）/ auriga -p "<目标>"（非交互）
            ↓
内核 loop  取上下文 → 调模型 → 解析 tool call → 执行 → 结果回喂 → 直到停止
            ↓
上下文装配层 系统提示 + 工具定义 + 历史 + 文件内容（未来压缩/repo map 加在这层）
            ↓
工具层    read_file / write_file / edit_file / run_shell / git / search（未来沙箱/审批加在这层）
            ↓
模型适配器  OpenAI 兼容协议（接本机 model-hub）
```

- **内核稳定，其余可替换**：loop 是唯一不变的部分；压缩、并行、沙箱、证据都在对应层演进，不动内核。
- **自研核心**：loop 引擎、工具协议、证据模型、权限模型。
- **可依赖通用库**：PTY / ANSI 流式、模型 SDK、tree-sitter（M2）。

## 5. M1 范围与硬验收

**范围**：agent loop + 工具协议 + 3 工具（读文件 / 写文件 / 跑 shell）+ CLI。四条 loop 决策已固化 ADR：

- ADR-0001 全量回喂（M1 不压缩，压缩后置到上下文装配层）
- ADR-0002 串行 tool call（每轮最多 1 个；协议按数组设计，未来并行只改运行时约束）
- ADR-0003 MAX_TURNS=50（超限强停留证据；上限可配置，0/负数回退 50）
- ADR-0004 工具输出截断 8K tokens（留头尾、中段省略、标 `[truncated]`；阈值可配置）

**硬验收**：空目录里「读 README → 改文件 → 跑命令 → 完成」全程无人工干预；超 50 轮强停并留下"终止原因 + 已执行轮次 + 最后输出 + 产物位置"。

## 6. 里程碑（含 RSI 视角）

| 里程碑 | 内容 | RSI 视角 |
|---|---|---|
| M0 参考研究 | 精读已克隆开源 harness | 验证"递归自迭代"各家实现 |
| M1 最小闭环 | loop + 3 工具 + CLI | 递归自迭代原语落地 |
| M2 工具面 | bash/git/搜索/多文件编辑 | 自改进的执行能力 |
| M3 证据+run | 结构化证据 + run 生命周期 + 幂等/恢复 | 可审计自优化的前提 |
| M4 权限分级 | 接 zeus D 档，fail-closed | 无门不自改 |
| M5 接 agent-ops | 成为并列 adapter | 进入生产控制面 |
| M6 自举 | 用 auriga 开发 auriga，走 dev→main PR | RSI 最直接前兆 |

## 7. 非目标（后置）

- Personal 记忆层 / 偏好（避免与 zeus DataDomain 重复）
- IDE 插件、MCP server（ACP 入口随 HR-09 提前落地，见 §8；ADR-0006 其余结论不变）
- Web 证据监控台（优先复用 agent-ops 看板）
- 多模型并行 / 多 agent 协作（zeus/agent-ops 职责）

## 8. 宿主接入需求（HR-09）

**诉求**（owner，2026-12-05）：auriga 要能被 Orca、Multica 这类多 agent 宿主发现并驱动。要的是「可被发现的
能力」，不强求这两家；实现遵循行业通用规范与协议（ACP、MCP、`AGENTS.md` 等），不为某一家做私有适配。

**现状**：不能被发现，也不满足被驱动的契约，原因是结构性的。评估证据见
[`docs/iteration/2026-12-05-au-52.md`](../iteration/2026-12-05-au-52.md)。

**需求分解**：

| ID | 需求 | 对应里程碑 |
|---|---|---|
| H-1 | 命令行基线对齐主流惯例：失败非零退出、`--output-format`、会话 id、免确认开关、`doctor` / `update` | H1 |
| H-2 | 提供符合 ACP v1 基线的会话协议（`auriga acp`） | H2 |
| H-3 | 可被宿主注入：按 id 续接会话、接收 MCP servers、系统提示与环境变量 | H3、H4 |
| H-4 | 自动读取工作区约定（`AGENTS.md`、`SKILL.md`），提供生命周期 hooks | H4、H5 |
| H-5 | 可安装、可登记：npm 包、ACP Registry 条目 | H1、H6 |

**验收**：见 [`docs/design/11-host-integration.md`](../design/11-host-integration.md) §2 的三条产品级验收。

**落地排期**：见 [`docs/design/12-host-integration-rollout.md`](../design/12-host-integration-rollout.md)。
顺序是 H1 命令行基线 → H2 ACP server → H3 会话与注入 →（H4 上下文 ∥ H5 hooks）→ H6 登记与上游；
RSI 主线的 `--improve` 接运行器与 H2 并行。许可证一项待 owner 拍板，只影响 H6；npm 发布已拍板（公开发布，包名 `@bayjf/auriga`）。

**边界**：不因此吸收编排能力（HR-03 不变）；RSI 仍是长期定位（HR-08 不变）；MCP 仍然只做 client。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-30 | v0.1 初版：定位 + HR-01～08 决策基线；**HR-08 确立 RSI AI Agent 为最重要长期定位**；架构分层与扩展点；M1 范围与 ADR；里程碑含 RSI 视角 |
| 2026-12-05 | v0.2：**新增 HR-09 可被多 agent 宿主发现与驱动**（诉求登记 + §8 需求分解）；ACP 入口移出非目标；方案 draft，决策见 ADR-0009（Proposed） |
| 2026-12-05 | HR-09 拍板：owner 确认方案并授权排期。设计文档改为详尽版（active），ADR-0009 改 Accepted，新增落地排期文档。owner 同日拍板 npm 公开发布（`@bayjf/auriga`）；许可证仍待拍板 |
