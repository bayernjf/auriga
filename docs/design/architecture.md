# auriga 架构决策矩阵（Architecture Decisions）

> 状态：**v0.1（设计阶段）**。核心目标：**可扩展（后期插件增强）+ 可 RSI（递归自我改进）**。
> 本文把"该讨论的先讨论、能敲定的都敲定"落成一张矩阵：逐项给 auriga 的取舍、扩展点、落地阶段、决策状态。
> 已固化 ADR：0001～0007（loop 四决策 + 插件边界 + 协议栈 + 记忆/Dream 分层）。

## 0. 总纲：可扩展 = 薄内核 + 扩展点 + 协议预留

三句话定调：

1. **薄内核**：loop（调模型 → 执行 → 回喂 → 判终止）是唯一不变的内核；其余全部是可替换扩展点。
2. **插件化**：工具即插件（`Tool = {name, description, inputSchema, execute}`）；Skill 是"文件系统知识包"、MCP 是"外部工具总线"，都是更高的扩展接入方式。
3. **协议预留**：串行协议按数组设计（未来并行）、上限可配置（未来策略化）、证据 M1 埋点（未来 RSI/Dream）——三处缝现在留好。

## 1. 决策矩阵总表

| # | 议题 | auriga 决策 | 阶段 | 状态 |
|---|---|---|---|---|
| 1 | 插件化/扩展机制 | 薄内核 + 扩展点注册表（Tool/Hook/ModelAdapter/ContextAssembler/Store） | M1 起 | decided（ADR-0005） |
| 2 | 知识库 | 不内建，作为工具/MCP 接入 | M2+ | deferred |
| 3 | 记忆（分层） | Working=M1 全量 / Episodic=M3 证据 / Semantic+Procedural 后置 | 分层 | decided（ADR-0007） |
| 4 | Dream 机制 | 离线记忆巩固，后置到 M3 证据之后 | M4+ | deferred（ADR-0007） |
| 5 | 上下文管理 | M1 全量回喂+截断；M2+ 压缩/repo map 在装配层 | 分层 | decided M1（ADR-0001/0004） |
| 6 | 工具调用 | 串行 + JSON Schema + 白名单 fail-closed；协议预留并行 | M1 | decided（ADR-0002） |
| 7 | 沙箱机制 | M1 白名单最小 fail-closed；M4 分级 D0-D3 + 沙箱 | M4 | deferred（接口预留） |
| 8 | MCP | 工具协议对齐 JSON Schema；MCP client 作为工具总线后置 | M2+ | decided（ADR-0006） |
| 9 | ACP（编辑器↔agent / 宿主↔agent） | 2026-12-05 起由 HR-09 提前（原为 HR-05 的「M1 只 CLI」后置）；已拍板 | 宿主接入 H2（AU-55） | deferred（HR-05）→ planned（[ADR-0009](../decisions/ADR-0009-host-integration-contract.md) 已 Accepted）；排期见 [12 号文档](12-host-integration-rollout.md) |
| 10 | A2A（agent↔agent） | **不做**，是 zeus/agent-ops 职责 | — | decided（ADR-0006） |
| 11 | Skill（Agent Skills） | 后置；Tool + ContextAssembler 接口承载 | M2+ | deferred |
| 12 | 证据/可审计 | M1 埋点，M3 落地 append-only 可 replay | M3 | decided（HR-08 + 埋点） |
| 13 | 模型适配 | OpenAI 兼容单模型，ModelAdapter 接口 | M1 | decided（接口预留） |
| 14 | 会话持久化/恢复 | `Store` 可序列化，run 可 resume | M3 | deferred（接口预留） |
| 15 | 错误处理与重试 | 工具/模型/网络失败分类 + 重试 | M1 起 | decided 最小 |
| 16 | 可观测性/遥测 | 证据模型 + 结构化日志 + metrics | M3 | deferred（接口预留） |
| 17 | 密钥/凭据管理 | secrets 不落上下文/日志/证据 | M1 起 | decided |
| 18 | 插件/Skill 分发与版本 | 扩展点接口版本化；分发后置 | M2+ | deferred |
| 19 | 测试策略 | 死循环/回滚/审批门测试 | M1 起 | decided 最小 |
| 20 | 流式输出/TUI | 流式文本 + 工具回显 + diff 高亮 | M1 | decided |
| 21 | 多语言 | 用户可见文案双语 | 后置 | deferred |

> RSI 的四个硬门槛（eval 独立 / 回滚 / 审批门 / 预算硬停）与五层改进对象不在此表，专见 [`rsi.md`](./rsi.md) 与 ADR-0008。

## 2. 逐项说明（现状 → auriga 取舍 → 扩展点）

### 2.1 插件化/扩展机制（核心要求）

- **行业现状**：DeepSeek Harness 走"全插件化"（连 loop 都可替换）；pi / Gemini CLI / Codex 走"薄内核 + 固定 loop"。OpenCode / Claude Code 有插件系统。
- **auriga 取舍**：薄内核 + 扩展点注册表，**loop 是内核一等公民、不插件化**。理由：RSI 需要一个稳定、可观测、可审计的内核；DSH 式"loop 可替换"换来极致灵活，却牺牲可预测性，与 RSI 相悖。
- **四类扩展点**：`Tool`（工具注册）、`Hook`（生命周期钩子：run 前/后、每轮前/后）、`ModelAdapter`（模型接入）、`ContextAssembler`（上下文装配）、`Store`（会话/证据存储）。
- **阶段**：M1 落 Tool + ModelAdapter；M2 落 Hook；M3 落 Store/证据。
- **2026-12-24 现状标注**：插件级 `Hook`（`src/plugin/host.ts` 的 `registerHook`）已接入 loop 但**无任何内置或外部贡献者**（全仓 `src/` 无调用者，仅测试覆盖）；当前真正在生产上跑的是宿主级 hooks（`src/host/hooks/`，来自 `~/.auriga/settings.json`）。两者是独立系统，勿混读。

### 2.2 知识库

- **行业现状**：主流 harness 都不内建知识库，靠 search/RAG 工具或 MCP 接入（MCP 就是"数据源接入总线"）。
- **auriga 取舍**：知识库**不作为内核能力**，作为工具/MCP 接入；M1 不做。企业知识库本身是 agent-ops/zeus 的数据域（HR-03 不越界）。
- **扩展点**：search/RAG 工具接口 + MCP client 通道。

### 2.3 记忆（四层）

| 层 | 含义 | auriga | 阶段 |
|---|---|---|---|
| Working | 本轮上下文 | 全量回喂（ADR-0001） | M1 |
| Episodic | 任务历史/trace | 证据模型 append-only 可 replay | M3 |
| Semantic | 沉淀知识 | 后置，避免与 zeus DataDomain 重复 | 后置 |
| Procedural | Skill/流程 | 后置，走 Skill 机制 | 后置 |

- **扩展点**：Episodic = `Evidence` 类型（M1 埋点）；Semantic = 工具接入（不内建向量库）。

### 2.4 Dream 机制（离线记忆巩固）

- **定义（Anthropic）**：会话之间离线整理记忆——重读历史 transcript + 记忆笔记，纠错、合并重复、建 wiki/索引；触发条件距上次巩固 ≥24h + ≥5 会话 + 文件锁；四阶段 Orient → Gather → Consolidate → Prune。
- **与 RSI 的关系**：Dream 是"记忆层的自我改进"，是 RSI 的一个具体形态；但严格 RSI 更广（还改搜索/评估/研究策略）。
- **auriga 取舍**：Dream **后置到 M3 之后**——因为它依赖历史 transcript，而 transcript 正是 M3 证据模型的产出。现在只埋两个前提：证据可 replay（Dream 的输入）、`Store` 可枚举历史会话（Dream 要扫描）。
- **护栏**：Dream 不做无门自动改记忆（延续 §12 纪律）。

### 2.5 上下文管理

- **M1**：全量回喂（ADR-0001）+ 工具输出截断 8K（ADR-0004）。
- **M2+（装配层演进，不动内核）**：repo map（Aider，tree-sitter 抽符号按相关性排序）、compaction/summarize（Gemini CLI / Codex）、相关性排序。
- **扩展点**：`ContextAssembler` 接口——内核不关心"喂了什么、怎么压缩"。
- **2026-12-24 现状标注**：日志级 `compactLog` / `FileEventLog.rotate`（`src/log/event-log.ts`、`src/log/file-event-log.ts`）已实现并有测试，但**无生产调用者**；当前生效的压缩是装配层 `CompressingAssembler`（`--compress`）与 R1 的请求前 token 预算。接入 `rotate` 会改变日志回放行号语义，启用前需先修 provenance 坐标。

### 2.6 工具调用

- **M1**：串行（每轮 ≤1 个，ADR-0002）、JSON Schema 协议、内置 3 工具（读/写文件、run shell）、白名单 fail-closed（未注册工具零调用）。
- **并行**：协议按数组设计（ADR-0002 护栏），未来只改运行时约束。

### 2.7 沙箱机制

- **行业现状**：Codex `sandbox_policy` 一等公民；Agnes 命令沙箱；Claude Code 权限审批。
- **auriga 取舍**：M1 只做工具白名单（最小 fail-closed）；M4 上权限分级 D0-D3 + 沙箱（接 zeus 决策）。
- **扩展点**：`Permission` 接口（M1 留类型，M4 实现）。

### 2.8 MCP（Model Context Protocol）

- **定义**：agent↔工具标准（JSON-RPC client-server）。
- **auriga 取舍**：工具协议**对齐 MCP 的 JSON Schema**（M1 就兼容，`inputSchema` 同构）；MCP client 作为"外部工具接入总线"后置（M2+）。auriga 是 MCP client（向下接工具），不是 MCP server。

### 2.9 ACP / A2A

- **ACP（编辑器↔agent）**：后置（HR-05 已定 M1 只 CLI）；M2+ 若接 IDE 再实现，auriga 是 ACP server（向上）。
  - 2026-12-05 更新：触发条件扩展为「被任何宿主驱动」（Orca、Multica 这类多 agent 宿主也经 ACP 驱动运行时），已拍板并排期（H2，AU-55），见 [ADR-0009](../decisions/ADR-0009-host-integration-contract.md) 与 [宿主接入契约](11-host-integration.md)。
- **A2A（agent↔agent）**：**不做**。多 agent 协作是 zeus/agent-ops 的职责（HR-03 不越界），auriga 定位单 agent 执行引擎。

### 2.10 Skill（Agent Skills）

- **定义（Anthropic）**：文件系统知识包（SKILL.md + 指令 + 脚本 + 模板），渐进式披露——元数据进 system prompt、全文按需加载、未用内容不占上下文。
- **auriga 取舍**：Skill **后置**（M2+）；但 `ContextAssembler`（加载 SKILL.md 渐进披露）+ `Tool` 注册（Skill 内脚本作为工具）两个接口 M1 就要能承载它。

### 2.11 证据/可审计（RSI + Dream 的共同前提）

- **M1 埋点**：`Evidence` / `Termination` 类型（终止原因/轮数/最后输出/产物位置）。
- **M3 落地**：append-only、可序列化、可 replay。
- 这是严格 RSI（eval/回滚）和 Dream（离线巩固）的共同地基。

### 2.12 模型适配

- **M1**：OpenAI 兼容协议，接本机 model-hub（ark-code-latest 等）；单模型。
- **扩展点**：`ModelAdapter` 接口；多模型路由是 zeus/model-hub 的事（不越界）。

### 2.13 其余通用项（工程规范，接口现在定、实现按阶段）

| 项 | 要点 |
|---|---|
| 会话持久化/恢复 | `Store` 序列化会话与证据；M3 支持 run resume（对齐 hermes 会话恢复） |
| 错误处理与重试 | 工具失败/模型失败/网络失败分类；重试策略可配置；M1 最小实现 |
| 可观测性/遥测 | 证据模型之外补结构化日志 + 运行 metrics；M3 落地，M1 只留结构化日志 |
| 密钥/凭据管理 | secrets 永不进上下文、日志、证据；env + 平台密钥注入 |
| 插件/Skill 分发与版本 | 扩展点接口版本化；Skill/插件分发（npm/GitHub）后置 |
| 测试策略 | 死循环强停、回滚、审批门、fail-closed 白名单都要有单测/集成测 |
| 流式输出/TUI | 流式文本 + 工具步骤回显 + diff 高亮（M1 CLI 体验） |
| 多语言 | 用户可见文案中英双语（bayjf 惯例），后置 |

## 3. 参考来源

- Anthropic《The components of agent memory》：https://www.anthropic.com/research/components-of-agent-memory
- Anthropic《Equipping agents with Agent Skills》：https://www.anthropic.com/research/equipping-agents-for-the-real-world-with-agent-skills
- ACP vs MCP：https://startdebugging.net/2026/11/acp-vs-mcp-what-the-agent-client-protocol-does-that-mcp-does-not/
- 协议全景（MCP/A2A/ACP）：https://tyk.io/learning-center/agent-protocols-a-complete-guide-to-mcp-a2a-and-acp/
- 开源 harness loop/工具协议对照（M0）：`auriga/docs/references/borrowed-design-points.md`、bayjf `docs/tier0/Tier0-auriga-M0-参考研究-2026-11-30.md`

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-30 | v0.1 首版：13 项架构议题决策矩阵 + 总纲（薄内核/插件化/协议预留）+ 逐项现状/取舍/扩展点；新增 ADR-0005~0007 |
| 2026-11-30 | v0.2：补 8 项通用议题（会话恢复/错误处理/遥测/密钥/插件分发/测试/流式/多语言）；RSI 四门槛与五层改进对象移交 `rsi.md` + ADR-0008 |
