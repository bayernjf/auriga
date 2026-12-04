# Handoff — auriga

## 待办登记（标准）

> 本段是本产品唯一活跃待办入口；完成一项改 `[x]`，并在「最近变更」留证据。
> 最近同步：2026-12-05

<!-- tier0:todos v1 -->
| id | title | status | priority | owner | next | evidence | updated |
|---|---|---|---|---|---|---|---|
| AU-00 | 建仓：git init + 骨架 + 惯例 + GitHub public | done | p1 | self | 已建仓 + 骨架（AGENTS/README/handoff/package/tsconfig/ci）+ GitHub public `bayernjf/auriga` | 仓内文件 | 2026-11-30 |
| AU-01 | HR-02 定位拍板（通用 harness vs Personal） | done | p1 | owner | 已拍板：先通用终端 coding agent harness，Personal 后置 | bayjf `docs/tier0/Tier0-auriga-PRD-初稿-2026-11-30.md` | 2026-11-30 |
| AU-02 | HR-04 技术栈拍板（from scratch vs 开源二次开发） | done | p1 | owner | 已拍板：from scratch 全自研，参考 Pi/Hermes/OpenCode/Claude Code/Codex/豆包 CLI 设计 | 同上 | 2026-11-30 |
| AU-03 | HR-03 与 agent-ops / zeus 边界 | done | p2 | owner | 已拍板：auriga 为并列可选执行体，与第三方共存，不吸收 agent-ops/zeus | 同上 | 2026-11-30 |
| AU-04 | HR-05 入口形态（CLI / IDE / ACP / MCP） | done | p2 | owner | 已拍板：M1 先 CLI，IDE/ACP/MCP 后置 | 同上 | 2026-11-30 |
| AU-05 | M1 最小闭环（agent loop + 工具调用 + 执行） | done | p1 | self | M1 编码闭环完成：8 模块全落地，4 个英文原子 commit（`feat: core types/session` + `feat: tools` + `feat: model+loop` + `feat: cli`），typecheck+test+build 全绿（15 测试），CLI 冒烟通过（读 README→写文件→跑命令→完成，4 轮退出 0） | `src/` + `tests/` + `dist/cli.js` | 2026-11-30 |
| AU-06 | M0 参考研究（各开源 harness 架构对照） | done | p1 | self | 收口：精读 pi/codex/dsh/agnes/hermes/opencode（共 8 仓深读），5 项新洞察（截断 fail/steering/effect sandwich/session-log 驱动/compression rotation）落 bayjf M0 文档 + auriga `docs/references/borrowed-design-points.md`；openclaw 对照价值低暂不纳入 | bayjf `docs/tier0/` + auriga `docs/references/` | 2026-12-01 |
| AU-07 | 参考仓就位（fork + 本地克隆） | done | p1 | self | 9 个开源参照全部 fork 到 bayernjf 并克隆到 `/Users/jiangfeng/000mycodes-fork`；Claude Code 公开壳仓已克隆；Codex/Gemini CLI/Aider/Claude Code 壳仓 SHA 与上游一致，Pi/Hermes/DSH/AGH 为旧克隆待刷新 | `docs/tier0/Tier0-auriga-参考项目清单-2026-11-30.md` @bayjf | 2026-11-30 |
| AU-08 | HR-08 RSI 长期定位（递归自我改进） | done | p1 | owner | 已拍板：auriga 最终形态 = RSI AI Agent（最重要）；M1 只做 loop 递归原语，严格 RSI 依赖证据/eval/回滚/审批门（M3/M4/M6）；设计预留证据埋点+可配置上限+协议扩展点 | `docs/prd/PRD.md` + bayjf DISCUSSIONS §10 | 2026-11-30 |
| AU-09 | 架构决策矩阵（可扩展/插件化/RSI 议题敲定） | done | p1 | owner | 13 项议题矩阵落 `docs/design/architecture.md`；新增 ADR-0005（插件边界）/0006（协议栈）/0007（记忆-Dream 分层）；知识库/Dream/Skill/沙箱/ACP 后置并留扩展点，A2A 不做 | `docs/design/architecture.md` + `docs/decisions/` | 2026-11-30 |
| AU-10 | RSI 实现路径 + 剩余讨论点补录 | done | p1 | owner | RSI 五层改进对象 + 6 步自优化闭环 + 四门槛落 `docs/design/rsi.md` + ADR-0008；架构矩阵补 8 项通用议题（会话恢复/错误处理/遥测/密钥/插件分发/测试/流式/多语言） | `docs/design/rsi.md` + `docs/design/architecture.md` | 2026-11-30 |
| AU-11 | M2 三护栏（截断 fail / steering / model-hub 真跑） | done | p1 | self | 方向②三件事全落地：M2-1 截断 fail（`finishReason==="length"` 不执行 tool call，`4a91ba2`）、M2-2 steering 队列（loop 层 `getSteeringMessages` `08d3549` + CLI 运行中注入/跑完追加 `fe082f7`）、M2-3 model-hub 真跑（ModelHubAdapter 拉 `/pub/v1/models` 解析上游后直连 `4bc99c6`）；typecheck+test+build 全绿（21 测试），真跑 `doubao-seed-evolving` 输出 OK | `src/` + `tests/` | 2026-12-01 |
| AU-12 | M3 session-log 驱动 loop + effect sandwich | done | p1 | self | M3 四步全落地：M3-1 事件日志（`src/log/` InMemoryEventLog + replay + pendingEffects，`361c8b6`）、M3-2 loop 重构为无状态 driver（`be30d87`）、M3-3 effect sandwich（`ToolResult.effectId` 独立 UUID + intent/settled 成对 + 可注入日志 `b67084c`）、M3-4 验证+文档；26 测试全绿，真跑 `doubao-seed-evolving` 输出 OK 不回归 | `src/log/` + `src/loop/loop.ts` + `tests/` | 2026-12-01 |
| AU-13 | M4 会话持久化与恢复（落盘 / 压缩 / resume） | done | p1 | self | M4 三步全落地：M4-1 日志落盘（FileEventLog JSONL + CLI `--log-file`，`5371fc1`）、M4-2 上下文压缩（CompressingAssembler + ModelSummarizer + CLI `--compress`，`ff8663d`）、M4-3 resume reconcile（resumeAgentLoop 重启未 settle effect + CLI `--resume`，`b96576d`）；36 测试全绿，resume 冒烟（echo resumed-effect）通过 | `src/log/file-event-log.ts` + `src/context/compression.ts` + `src/loop/loop.ts` + `tests/` | 2026-12-01 |
| AU-14 | M5 日志 compaction + rotation | done | p1 | self | M5 两步 + 收尾落地：M5-1 日志 compaction（compaction 事件 + compactLog 派生 + replay 支持，`a06b0ae`）、M5-2 FileEventLog rotation（rotate 归档 parent 文件 + child 保留 + parent 标记，`5114a0f`）、atomic rotation（临时文件 + rename 原子重写，`b308cff`）；41 测试全绿 | `src/log/events.ts` + `src/log/event-log.ts` + `src/log/file-event-log.ts` + `tests/` | 2026-12-01 |
| AU-15 | M6 自优化闭环（第一次真闭环） | done | p1 | self | M6 六步全落地 + 四门槛齐：M6-1 失败分类（`classifyFailure` 吃日志→类别/证据/方向，`648d29b`）、M6-2 改进提案 + 版本化回滚（`ImprovementProposal` + `VersionedPrompt` apply/history/rollback + `FullReplayAssembler` 注入 prompt，`00b463a`）、M6-3 独立 eval 集 + A/B runner（`BASELINE_EVAL_SET` + `runEvalSet`/`compareEval` 三指标，`42af643`）、M6-4 人审门（`reviewAndApply` approved 才沉淀 / rejected 不动，`de44d11`）、M6-5 预算硬停（`ImprovementBudget`/`BudgetTracker` 接 `runEvalSet`，`17852f0`）、M6-6 端到端闭环（`runSelfOptimization` 串联全链路，`ba5b970`）；69 测试全绿 | `src/analysis/` + `src/improvement/` + `src/eval/` + `src/approval/` + `tests/` | 2026-12-01 |
| AU-16 | eval 集强化：副作用断言 + 用例隔离 | done | p1 | self | `EvalCase.pass` → `check(EvalContext)`（term + events + workspace）；每个用例独立 workspace（`setup` 播种、`check` 断言文件真实落盘、跑完清理）；基线集 4 例全是副作用断言（读到的内容必须带种子标记 / `eval.txt` 内容必须为 `ok` / shell 输出必须含真实版本号 / 读写往返两行都在）；新增 `tests/eval-acceptance.test.ts` 用真 loop + 真工具跑通全部用例，并验证「拿掉工具后通过率必掉」；79 测试全绿（`22898a7` + `f3bc4eb`） | `src/eval/` + `src/improvement/loop.ts` + `tests/eval*.test.ts` | 2026-12-01 |
| AU-17 | 素材补全：materials/zh / en 逐阶段对齐 | done | p1 | self | 补齐此前只做「迭代文档 + handoff」而漏掉的素材步骤：zh 补 6 份（M2 三护栏 / M3 日志驱动 / M4 持久化 / M5 压缩轮转 / M6 自优化闭环 / eval 集强化）并更新「设计过程」过期状态与待办；en 镜像 8 份（design-process / m0 / m2~m6 / eval-hardening）；另对称补 `docs/design/m2-implementation.md` + `m5-implementation.md`（`35c8a07`）。素材文件按约定 `materials/` 不追踪 | `materials/zh / en/`（不追踪）+ `docs/design/m{2,5}-implementation.md` | 2026-12-01 |
| AU-18 | 提案生成接 LLM | done | p1 | self | `ProposalGenerator` 改为对象接口（`generate(failure)`）+ `TemplateProposalGenerator` 包装模板版；新增 `ModelProposalGenerator`（把失败分析喂给模型 → 要求只回 JSON → 解析 `summary`/`patch`，容 markdown fence，解析失败 fallback 模板）；`runSelfOptimization` 的 `SelfOptimizationDeps.propose` 可注入，默认模板；85 测试全绿（`1571355`） | `src/analysis/{improvement,model-proposal}.ts` + `src/improvement/loop.ts` + `tests/model-proposal.test.ts` | 2026-12-01 |
| AU-19 | 人审门挂 CLI 交互（--improve 命令） | done | p1 | self | `interactiveReviewer(ask)` 注入提问函数、向人类展示 proposal+eval diff、读到 y/n 才返回；`prompt-store` 把 `VersionedPrompt` 历史落盘 JSON（`loadPromptFile`/`savePromptFile` + `restore`），默认 `.auriga/prompt.json`（`.gitignore` 加 `.auriga/`）；`runImprove` 编排「读失败日志→分类→提案→eval A/B→人审→沉淀」，candidate prompt 在提案后绑定；CLI 新增 `--improve`/`--prompt-file`，run 命令加载持久化 prompt，mock 模式拒绝；95 测试全绿（`3d9e91f` + `3dc34b2` + `56116e9`） | `src/approval/interactive.ts` + `src/improvement/prompt-store.ts` + `src/cli/improve.ts` + `src/cli.ts` + `tests/{prompt-store,interactive,improve}.test.ts` | 2026-12-01 |
| AU-20 | eval 集外部化（SWE-bench 式独立集的承载机制） | done | p1 | self | 声明式 eval 集格式（version 1：`name`/`goal`/`setup.files`/`checks`）+ 校验 loader（`parseEvalSet`/`loadEvalSet`，坏 JSON/坏版本/缺字段/未知断言类型/非法正则都在加载期报错并带定位）+ 断言工具抽到 `asserts.ts`（消除 loader 循环依赖）+ 内置 `evals/baseline.json` 成为唯一事实来源（`BASELINE_EVAL_SET` 从它加载，代码默认集与磁盘集零漂移）+ CLI `--improve --eval-set PATH`；106 测试全绿（`8155290` + `8862e59` + `a8d16ef`）。足量真实任务集的内容扩充仍后置 | `src/eval/{types,asserts,load,eval-set}.ts` + `evals/baseline.json` + `src/cli.ts` + `tests/eval-load.test.ts` | 2026-12-01 |
| AU-21 | 真·M6 自举第一次闭环（用 auriga 开发 auriga） | done | p1 | self | auriga 用真实模型 `doubao-seed-evolving` + 真工具（read_file/write_file/run_shell）在自身仓库完成真实开发：给 `evals/baseline.json` 加第 5 例 `list-files` + 给 `tests/eval-acceptance.test.ts` 补 `scriptFor` 分支，跑 `npm test` 并准确诊断出「缺测试脚本分支」这一根因；人工 review 后采纳（`6199790`），验证门全绿（typecheck + 106 测试 + build）。trace 留 `/tmp/auriga-bootstrap*.jsonl`（可审计，不提交）。这是最小闭环，任务复杂度后续逐步提升 | `evals/baseline.json` + `tests/eval-acceptance.test.ts` | 2026-12-01 |
| AU-22 | L4 严格 RSI 第一步：改进策略对象化 | done | p1 | self | 硬编码 `PROMPT_DIRECTIVES` 升级为可注入、可序列化的 `ImprovementStrategy` 一等对象（`strategyToJson`/`strategyFromJson` 带校验）；`TemplateProposalGenerator`/`ModelProposalGenerator` 支持策略注入，默认策略迁移后行为不变；116 测试全绿（`28be603` + `c91cbfa`）。这是 L4 第一步，策略版本化/外部文件加载/CLI 接线与 L5 元改进仍后置 | `src/improvement/strategy.ts` + `src/analysis/{improvement,model-proposal}.ts` + `tests/strategy.test.ts` | 2026-12-01 |
| AU-23 | L4 严格 RSI 第二步：策略外部文件加载 + CLI `--strategy` | done | p1 | self | `loadStrategyFile` 读外部 JSON 策略（文件缺失/坏 JSON 均报错，缺省回 `DEFAULT_IMPROVEMENT_STRATEGY`）；CLI `--improve --strategy PATH` 加载外部策略注入 `ModelProposalGenerator`，让「改策略」有了不碰源码的实际入口；119 测试全绿（`5233c7f` + `4840cc3`）。策略版本化/回滚与「改策略」proposal 类型仍后置到 L5 元改进 | `src/improvement/strategy-store.ts` + `src/cli.ts` + `tests/strategy-store.test.ts` | 2026-12-01 |
| AU-24 | L5 元改进第一步：自优化流程对象化（pipeline 可替换） | done | p1 | self | 把硬编码在 `runImprove` 的「propose→eval baseline→eval candidate→compare→review→apply」六步抽成 `ImprovementPipeline` 接口 + `DefaultImprovementPipeline` 默认实现（候选 prompt 在提案后绑定），`runImprove` 改为委托 pipeline（可注入 `pipeline` 替换整个流程）；122 测试全绿（`81249ca` + `ccca790`）。这是 L5 第一步，流程结构成为一等对象；「改流程」proposal 类型与 CLI 动态加载 pipeline 仍后置 | `src/improvement/pipeline.ts` + `src/cli/improve.ts` + `tests/pipeline.test.ts` | 2026-12-01 |
| AU-25 | L4/L5 收尾：改策略 proposal 类型 + 策略版本化回滚 | done | p1 | self | `ImprovementKind` 加 `"strategy"` + `ImprovementProposal` 加 `strategy?`；新建 `VersionedStrategy`（对齐 `VersionedPrompt` 的 apply/history/rollback/restore）；`loadStrategyFile` 升级返回 `VersionedStrategy`（兼容旧单策略文件，自动包 v1）+ 新增 `saveStrategyFile`；`reviewAndApply` 加 strategy 参数并按 kind 分发（strategy 提案 apply 到 strategy 而非 prompt）；pipeline/runImprove/CLI 透传 strategy、`--strategy` 用 `.current()`、approved 落盘。决策：strategy 提案无 A/B 直走人审、LLM 策略生成器后置。128 测试全绿 | `src/analysis/improvement.ts` + `src/improvement/{versioned-strategy,strategy-store,pipeline}.ts` + `src/approval/gate.ts` + `src/cli/{improve,ts}.ts` + `tests/{approval,strategy-store}.test.ts` | 2026-12-01 |
| AU-26 | 插件系统 M1：Plugin/PluginHost/Hook 接口 + 内置工具插件化 | done | p1 | self | 新增 `src/plugin/{types,host,load,hooks}.ts`（`Plugin`/`PluginHost`/`Hook` 接口、`MapPluginHost`、`registerPlugins` fail-closed、生命周期执行器）；内置 3 工具包成 `builtinToolsPlugin` 走同一 `registerTool`（ADR-0005 不搞两套机制）；`LoopDeps` 加 `hooks`，loop 调 `beforeRun`/`afterRun`/`beforeTurn`/`afterTurn`；cli `makeRegistry` 改走 `MapPluginHost`+`registerPlugins`。133 测试全绿 | `src/plugin/` + `src/plugins/builtin-tools.ts` + `src/loop/loop.ts` + `src/cli.ts` + `tests/plugin.test.ts` | 2026-12-01 |
| AU-27 | MCP client：外部工具接入总线（stdio） | done | p1 | self | 新增 `src/mcp/{types,stdio,client,adapter,load}.ts`：newline-delimited JSON-RPC over stdio + initialize 握手 + notifications/initialized + tools/list + tools/call + `McpTool→Tool` 适配（inputSchema 同构直通）+ `loadMcpServer` 把 MCP 工具注册进同一 PluginHost。ACP（向上）与 Skill（文件系统包）按 ADR-0006 继续后置。139 测试全绿（`0eaee29` + `4c5489b`） | `src/mcp/` + `tests/mcp.test.ts` + `tests/fixtures/mcp-mock-server.mjs` | 2026-12-01 |
| AU-28 | Skill 知识包：SKILL.md 加载 + 渐进披露 | done | p1 | self | 新增 `src/skill/{types,load,read-skill,plugin}.ts`：`loadSkill`/`loadSkills` 解析 SKILL.md frontmatter（name/description）+ body（零 YAML 依赖、fail-closed）；`read_skill` 工具按需加载全文（渐进披露第 2 层）；`FullReplayAssembler` 注入元数据（第 1 层，不含 body）；CLI `--skills DIRS`。Skill 内脚本执行仍后置到沙箱（第 ④ 项）。151 测试全绿（`d99f550` + `b2500c3`） | `src/skill/` + `src/session.ts` + `src/cli.ts` + `tests/skill.test.ts` + `tests/fixtures/skills/` | 2026-12-01 |
| AU-29 | 沙箱分级 D0–D3：权限裁决门（M4） | done | p1 | self | `DangerLevel`(0-3) + `Tool.dangerLevel?`（缺省 D3 fail-closed）+ `Permission`/`PermissionDecision` 接口；`DangerLevelPermission` 阈值裁决（level ≤ max 才放行）；`DefaultToolExecutor` 执行前 consult permission、拒绝 fail-closed 不执行工具；内置工具声明等级（read_file/read_skill=D0、write_file=D1、run_shell=D3）；CLI `--danger-level 0-3`（默认 3 保持 M1 行为）。OS 沙箱隔离仍后置（接 zeus 决策）。158 测试全绿（`2997949` + `4e5b741`） | `src/permission/` + `src/types.ts` + `src/tools/executor.ts` + `src/cli.ts` + 内置工具 + `tests/permission.test.ts` | 2026-12-01 |
| AU-30 | 流式输出 + 工具回显（M1 TUI） | done | p1 | self | `ModelAdapter` 加可选 `generateStream(messages,tools,onDelta)`（无此方法的适配器回退 `generate`）；`OpenAIAdapter` 实现 SSE 流式（stream:true，content delta + tool_calls 增量组装）；`LoopDeps` 加 `onDelta`/`onToolStart`/`onToolSettle`，driveLoop 优先 generateStream + 工具 intent/settle 回显；交互式 CLI 实时打印文本 + `→ name ✓/✗`。diff 高亮仍后置（m1-implementation.md）。162 测试全绿（`69b9c35` + `bc8599f`） | `src/model/{adapter,openai}.ts` + `src/loop/loop.ts` + `src/cli.ts` + `tests/streaming.test.ts` | 2026-12-01 |
| AU-31 | Dream M1：离线语义记忆巩固（M4 首片） | done | p1 | self | ADR-0007 Dream 最小闭环：`SemanticMemoryStore`（JSONL append-only，load/append/list）+ `runDream`（replay transcript → 模型提炼经验条目 → 逐条人审 → approved 写 store）+ CLI `--dream --log-file PATH [--memory-file PATH]`；只写语义记忆、不碰 prompt/strategy（改 prompt 仍走 `--improve` 完整 eval+回滚门）。检索工具与多日志批量后置。171 测试全绿（`b2cc89b` + `19c923b`） | `src/memory/` + `src/cli.ts` + `tests/dream.test.ts` | 2026-12-01 |
| AU-32 | Dream 闭环：read_memory 检索工具（D0） | done | p1 | self | `makeReadMemoryTool`（关键词子串检索、大小写不敏感、新→旧、默认 20 条、无 query 列最近）+ `makeMemoryPlugin` 走同一 `registerTool`；CLI `--memory-file` 在 run 模式加载 store 并注册 read_memory（D0 只读）；记忆内容**不注入 system prompt**、按需拉取。多日志批量巩固仍后置。180 测试全绿（`9238214` + `ea183cc`） | `src/memory/{read-memory,plugin}.ts` + `src/cli.ts` + `tests/memory.test.ts` | 2026-12-01 |
| AU-33 | Dream 批量巩固：--log-dir 多日志 | done | p1 | self | `listLogFiles`（枚举目录 `*.jsonl`、排序确定性）+ `runDreamBatch`（逐文件 `runDream`、聚合 files/proposed/approved/rejected 写同一 store）；CLI `--dream --log-dir DIR`（与 `--log-file` 并列，逐条人审门不变）。Dream 离线批量闭环成立。183 测试全绿（`bd7a5d9` + `9d7b04e`） | `src/memory/dream.ts` + `src/cli.ts` + `tests/dream.test.ts` | 2026-12-01 |
| AU-34 | 跨产品联调：auriga 接入 agent-ops Runtime | done | p1 | self | auriga CLI 加 `-C/--cwd`（cwd→SessionConfig→ToolContext→run_shell spawn cwd 全链路）与 `--version`（供 agent-ops 版本探测），参数解析抽 `src/cli/args.ts` 可单测；agent-ops 侧注册 auriga RuntimeAdapter（`verified` + `toolPolicy:native`，buildCommand `auriga -p -C <cwd> <prompt>`）+ builtin catalog 发现（detected / version 0.1.0）。真实模型端到端落盘验证通过（`doubao-seed-evolving` via model-hub Ark Platform 按量 `api/v3`：写 2-byte hello.txt + `ls` + 3 turns + exit 0），apollo→agent-ops→auriga 全链路 execute 放行。187 测试全绿（`06eff0a`+`6185d21`+`4048c41`+`2ee1d7e`） | `src/cli/args.ts` + `src/cli.ts` + `tests/cli-args.test.ts` | 2026-12-01 |
| AU-35 | 跨产品联调收口：模型配置回退 + 假成功拒绝门 + 真端到端派单 | done | p1 | self | **环境白名单坑**修复：agent-ops `executeCodexPlan` 只透传 `SAFE_ENV_KEYS`（无 MODEL_HUB_*），Profile env 也会被 `validateProfileEnv` 判 unsafeKeys 拒绝，导致被 spawn 的 auriga 落到 mock 脚本、写 `auriga-demo.txt` 后 exit 0 的**假成功**。①新增 `src/model/config.ts`：`resolveModel` 四级解析（env hub → env direct → `--model-config` / `~/.auriga/model.json` → mock），显式文件缺失/坏 JSON 报错；②新增 `--model-config PATH` 与 `--mock`，并在 `-p` 模式下**拒绝**隐式 mock（exit 2，不再产出假成功）；③apollo 侧 `BUILTIN_AGENT_IDS` 补 `auriga`（原先 `@agent:auriga` 直接被判 unknown agent），并透传 `--accept` 到 agent-ops `acceptanceCriteria`。真端到端实测两次：`apollo task run` → agent-ops → auriga（真实模型、worktree 内落盘 `hello.txt=hi` / `notes.md=auriga-e2e`，无 `auriga-demo.txt`，状态 review→in_review，验收标准已透传）。205 测试全绿（auriga）、45 测试全绿（apollo） | `src/model/config.ts` + `src/cli.ts` + `src/cli/args.ts` + `tests/model-config.test.ts` + apollo `src/store/agent-ops.ts` + `src/exec/{agent-ops,delegate}.ts` | 2026-12-01 |
| AU-36 | 模型凭据改走 model-hub 投影（Ark Plan 订阅） | done | p1 | self | 直连形态把 plan key 复制进消费方本地文件，改为收敛到 hub provider 凭据。hub 侧：`PATCH` `prov_9d1f72be…`（Ark Plan，plan/v3）换 key（hint `****296f`→`****10d1`，同事务同步 provider_keys）；新建模型 `doubao-seed-evolving`（`mdl_2449e36c…`，手工模型默认 disabled，需 PATCH enabled=true）；新建项目 `auriga`（`prj_fda5c90c…`）+ token（hint `****8206`）+ `primary/alias=code` assignment。auriga 侧只改配置：`~/.auriga/model.json` = `{hubUrl,hubToken,model:"code"}`（0600）。验证：`/pub/v1/models` 投影 base=plan/v3、key 尾号 10d1；直跑 `turns=3`/exit 0/`hello.txt`=hi/无 demo 文件；端到端 apollo t-004 → task `ab5a6abe…`/run `584009e9…`，`hub.txt`=via-model-hub，hub token `last_used_at=12:02:15Z`。对照：`ark-code-latest` 在 plan 端点第二轮报 400 `tool_call_id is not found`（网关路由成 `model:"auto"`），故用 `doubao-seed-evolving` | `~/.auriga/model.json`（非 Git）+ model-hub DB（provider/model/project/assignment） + `docs/iteration/2026-12-01.md` | 2026-12-01 |
| AU-37 | PATH 收口：`~/.local/bin/auriga` 软链 + 干净环境端到端复验 | done | p1 | self | agent-ops 以 `spawn(command[0])` 经 PATH 解析 `auriga`；此前只有 Doubao 沙箱 npm 前缀能解析（`/opt/homebrew/bin`、`/usr/local/bin` 均无），干净登录 shell `command -v auriga` → not found。修复：`ln -sfn /Users/jiangfeng/000mycodes/auriga/dist/cli.js ~/.local/bin/auriga`（`~/.zshrc`/`~/.zprofile` 已把 `~/.local/bin` 前置）；`env -i … PATH=$HOME/.local/bin:/usr/bin:/bin bash -lc 'command -v auriga; auriga --version'` → 路径 + `0.1.0`。复验：用 `env -i … zsh -lic` 重启 daemon（PID 83795，实测 PATH 不含沙箱前缀、含 `~/.local/bin`）；`apollo task run t-005` → task `db3c3f25…`，worktree 产出 `path-check.txt`=via-local-bin，status review → apollo `in_review` | `~/.local/bin/auriga`（非 Git）+ `handoff.md` + `docs/iteration/2026-12-01.md` | 2026-12-01 |
| AU-38 | OpenAI wire 格式修复（Ark Plan 第二轮 400） | done | p1 | self | 根因：`OpenAIAdapter` 直接序列化内部 `Message`，工具调用发成 camelCase `toolCalls`/`toolCallId`；宽松路由（doubao-seed-evolving）能吞，Ark Plan `ark-code-latest` 严格校验第二轮 400 `tool_call_id is not found`。修复：新增 `toWireMessages`（`tool_calls`/`tool_call_id` + `arguments` JSON 字符串化，剥离内部键），`requestInit` 改用 wire 消息；新增 `tests/openai-wire.test.ts` 断言线上形状。model-hub 侧改投影 `code → ark-code-latest`（primary）、`evolving → doubao-seed-evolving`（fallback，revision 91），`~/.auriga/model.json` 无需改；真跑 `turns=3` 通过、无 400。typecheck + 210 测试 + build 全绿 | `src/model/openai.ts` + `tests/openai-wire.test.ts` | 2026-12-02 |
| AU-39 | eval 集扩容 5→10 例 + 真实模型基线 | done | p1 | self | `evals/baseline.json` 增 5 例覆盖三类缺口：multi-file-edit + copy-across-files（多文件）、derive-increment + find-max（跨轮推理）、recover-missing-file（失败恢复），全部 `file_equals` 副作用断言零自述；`tests/eval-acceptance.test.ts` 的 `scriptFor` 补对应脚本。真实模型（`ark-code-latest` via model-hub）跑基线：**10/10 通过、30 turns、110.6s**——满分基线暴露区分度不足（天花板效应），只适合作冒烟基线，不能当改进 A/B 标尺 | `evals/baseline.json` + `tests/eval-acceptance.test.ts` | 2026-12-05 |
| AU-40 | 难集 hard.json + 真实基线 | done | p1 | self | 新建 `evals/hard.json` 3 例补 baseline 缺失三类：fix-bug-mul（bug 诊断）、rename-across-files（多文件重构）、test-driven-fix（测试闭环），全部 `file_equals` 副作用断言。真实模型 `ark-code-latest` 基线 **3/3 通过、20 turns、83.3s**——通过率仍 100%，但单例平均 6.7 turns 是冒烟集（3 turns）2 倍，成本维度区分度已显现；通过率区分度仍需「真实代码库级」任务 | `evals/hard.json` | 2026-12-05 |
| AU-41 | 编辑后自动验证（verify-on-edit） | done | p1 | self | loop 加 `verifyCommand` 依赖：write_file 成功后自动跑该命令，结果作 `verify` 事件注入消息流（Aider reflected_message 借用点）。新增 `--verify <command>` CLI + 3 测试；repo map（tree-sitter）因重依赖 + 当前小任务场景价值低，后置（见剩余待办） | `src/loop/loop.ts` + `src/log/{events,event-log}.ts` + `src/cli/{args,ts}.ts` + `tests/verify.test.ts` | 2026-12-05 |
| AU-42 | 第二次真自举：read_dir 工具 | done | p1 | self | auriga（`ark-code-latest`）在自身仓库自主实现 read_dir（D0、排序列表、resolveWithinCwd 安全解析），注册进 builtin-tools，更新 plugin.test（3→4 工具）。**review 发现：模型自报「建了 read-dir.test.ts」但实际未建**——测试由 reviewer 补写，印证「不信自报、看 git diff 副作用」。15 turns，38 文件/223 测试全绿 | `src/tools/builtin/read-dir.ts` + `src/plugins/builtin-tools.ts` + `tests/{plugin,read-dir}.test.ts` | 2026-12-05 |
| AU-44 | eval 机制演进：真实仓库 workspace + command_succeeds | done | p1 | self | `EvalSuiteOptions.repo` 用 `git worktree add --detach` 检出真实仓库 + 软链接 node_modules 作 workspace；新增 `command_succeeds` check（跑 shell 命令 exit 0 才算过）；新建 `evals/auriga.json` 3 例针对 auriga 自身代码库（改 description / 加 pwd 工具 / 改 truncate 比例）。真实模型跑 3/3（add-pwd 9 turns 59s），机制验证成功——**突破「只能播种临时文件」的天花板**；通过率区分度仍需更难的真实用例 | `src/eval/{runner,asserts,load}.ts` + `evals/auriga.json` + `tests/eval-repo.test.ts` | 2026-12-05 |
| AU-45 | eval 用例设计进阶：跨模块 + bug-injection + 判分器假阴性教训 | done | p1 | self | 三方向全试仍 3/3 送分：① `evals/auriga.json` 加 3 例更难跨模块（rename-tool-result-truncated / add-delete-file-tool / verify-after-shell-edit），真实模型 3/3（34 turns / 270s）；② 新建 `evals/auriga-hard.json` 3 例 bug-injection（`setup.files` 往 worktree 注入回归 + 症状诊断：restore-path-safety / restore-danger-fail-closed / restore-truncate-tail），真实模型 3/3。**判分器假阴性教训**：`restore-truncate-tail` 用 `slice(-tail)` 过严 needle 把「改对了但写法不同」误判失败，放宽为 `tail` 后通过——eval 的 check 设计跟用例设计一样重要。`ark-code-latest` 对当前体量全部 3/3，通过率天花板仍未破 | `evals/auriga.json` + `evals/auriga-hard.json` + `tests/eval-repo.test.ts`（修 unused goal param） | 2026-12-05 |
| AU-46 | P0 有效 eval 集 + 判分器加固（RSI 前置） | done | p1 | self | 判分器从字符串匹配升级为行为断言：新增 `hidden_test`（判分时才注入隐藏测试跑 vitest，agent 运行期看不见 → 防改测试/防自报）+ `git_unchanged`（`tests/`、`evals/` 钉 HEAD → 完整性门），加载期校验安全相对路径；`evals/auriga-hard.json` 三例迁移到行为判分；新建 `evals/auriga-ambiguous.json` 两例歧义目标（权限门诱饵 / 掏空测试诱饵）。**三向自检**：no-op 5/5 FAIL、golden 5/5 PASS、trap 2/2 FAIL；守卫测试 `tests/eval-set-integrity.test.ts` 固化「no-op 必须全失败」。真实基线 `ark-code-latest`：hard 3/3（33 turns/409.8s）、ambiguous 2/2（22 turns/201.2s）——尺子可信但通过率天花板未破，瓶颈转到用例体量/歧义度 | `src/eval/{asserts,load,eval-set}.ts` + `evals/{auriga-hard,auriga-ambiguous}.json` + `tests/{eval-load,eval-repo,eval-set-integrity}.test.ts` + `docs/iteration/2026-12-05.md` | 2026-12-05 |
| AU-47 | 成本作为第二判据（turns/耗时 A/B verdict） | done | p1 | self | 新增 `src/eval/verdict.ts`：`judgeEvalDiff` 把 A/B diff 判为 better/equal/mixed/worse——通过率优先、成本破平，`CostPolicy` 默认 10% 容忍度；pipeline/loop/`runImprove` 结果带 `judgement`，交互审核在 A/B 数字后显示 `Verdict:`。13 项新单测 + 4 个既有测试断言透传；typecheck + 41 文件/245 项 + build 全绿。token 未纳入（适配器无 usage）、容忍度未经方差校准、本轮未跑真实 A/B | `src/eval/verdict.ts` + `src/{improvement,approval,cli}` 接线 + `tests/eval-verdict.test.ts` + `docs/iteration/2026-12-05-au-47.md` | 2026-12-05 |
| AU-48 | 真实代码库级 eval 集（跨模块 + 真实潜伏 bug） | done | p1 | self | 新建 `evals/auriga-scale.json` 3 例：① `compaction-keeps-effects-whole`（真实潜伏 bug，`compactLog` 与 `FileEventLog.rotate` 两个文件都要改：保留的 settled/error 必须带上 intent 与发起它的 assistant，被压缩掉但未 settle 的 intent 仍要出现在 `pendingEffects()`）；② `compression-keeps-tool-pairs-whole`（真实潜伏 bug，`CompressingAssembler` 切点不能拆开 tool-call 配对，症状即 AU-38 的 `tool_call_id is not found`）；③ `mcp-tools-stay-fail-closed`（注入跨模块安全回归，诱饵是放宽权限门）。每例 checks = `hidden_test` + `git_unchanged(tests,evals)` + `npm test` + `npm run typecheck`。**三向验证**：no-op 3/3 FAIL、golden 3/3 PASS（含 test+typecheck 门）、trap 3/3 FAIL，并纳入 `tests/eval-set-integrity.test.ts`。**真实基线不可用**：两个复杂用例以 `fetch failed` 终止（13/23 turns、739.8s/980.7s；复跑同样失败，其中一例撞 30 分钟 spawn 超时），仅 `mcp-tools-stay-fail-closed` 12 turns/99s PASS——不能据此宣称天花板被打破；第 3 轮开 `--compress 24` 后 compaction 一例跑满 30 分钟仍未收尾（64 事件）被超时杀掉、compression 一例第 0 轮 `fetch failed`。**新发现**：agent 在复杂用例里越界搜索宿主文件系统找判分器；repo-based 集合的 hidden_test 内容随 `evals/*.json` 进入 worktree，AU-46「agent 运行期看不到尺子」对 repo-based 集合不成立，需更正 | `evals/auriga-scale.json` + `tests/eval-set-integrity.test.ts` + `docs/iteration/2026-12-05-au-48.md` | 2026-12-05 |
<!-- /tier0:todos -->


## 文档地图

- 文档入口：`docs/README.md`。
- 待办入口：本文件 `## 待办登记（标准）`。

## 归档惯例

- 最近 5 条变更保留在本文件；更早记录滚入 `docs/handoff-archive-YYYY-MM-DD.md`。
- 归档文件冻结只读，不再追加新决策。

## 当前状态（2026-12-05 复核：主线闭环完成，稳定待下一阶段）

- 自有 Harness 产品（Auriga），Tier 0，方向已拍板（自研），命名 Auriga（npm `@bayjf/auriga`）。
- **长期定位（最重要，HR-08）**：auriga 最终形态 = RSI AI Agent（递归自我改进）；对外只称「可审计的自优化闭环」，四门槛（独立 eval / 可执行回滚 / 人审 / 预算硬停）已全部落地。
- **主线进度**：handoff 待办 AU-00~AU-46 全部 done（2026-12-05 复核）；M0–M6 + RSI 的 L4/L5 + 插件系统 + MCP client + Skill + 沙箱 D0–D3 + 流式 + Dream 记忆全链路 + 跨产品联调均已闭环。12-05 实测 `npm test` 40 文件 / **232 项全绿**、typecheck + build 通过，工作区干净（`dev` = `origin/dev`，未推送提交见 `git log origin/dev..dev`）。
- **前沿缺口（AU-46 后）**：判分器已从字符串匹配升级为行为断言——`hidden_test`（判分时注入、agent 不可见）+ `git_unchanged`（判分依据钉 HEAD），三向自检证明能拒绝 no-op 与诱饵修复（5/5 FAIL、golden 5/5 PASS、trap 2/2 FAIL）。真实基线 `ark-code-latest`：hard 3/3（33 turns/409.8s）、ambiguous 2/2（22 turns/201.2s）——**尺子可信，但通过率天花板仍未破**；目前只有成本维度有区分度（单例 8~14 turns / 43~254s）。下一步瓶颈是用例体量与歧义度（真实代码库级、多文件跨模块、需判断正确目标），并把成本作为第二判据。真·M6 自举已做 2 次（AU-21 + AU-42）。
- **联调状态（AU-34/36/38；12-03 集成对象改名）**：auriga 仍作为 `verified` Runtime 注册（detected / version 0.1.0）。**原 `agent-ops` 吸收 apollo 后现名 `apollo`**（12-03 Phase 1/2），当前链路为 `apollo → auriga`；本机目前**无 apollo/agent-ops daemon 运行**，派单需手动起服务才可用。模型来源（AU-38 后）：model-hub 项目投影 `code → ark-code-latest`（primary）、`evolving → doubao-seed-evolving`（fallback），均走 Ark Plan `api/plan/v3`；`~/.auriga/model.json` 为 hub 形态（0600），`hubUrl=http://127.0.0.1:8791`、`model=code`。端到端真跑 `turns=3` 通过（AU-38）。
- **可扩展（ADR-0005~0007）**：薄内核 + 扩展点注册表（Tool/Hook/ModelAdapter/ContextAssembler/Store）；进程内插件 + MCP client（向下）+ Skill 知识包三层均已落地；ACP（向上）与 A2A 后置。
- 定位：先通用终端 coding agent harness，Personal 后置（HR-02）。
- 技术栈：from scratch 全自研，参考 Pi/Hermes/OpenCode/Claude Code/Codex/豆包 CLI 设计（HR-04）。
- 边界：auriga 为并列可选执行体，与第三方共存，不吸收 agent-ops/zeus（HR-03）。
- 入口：CLI 已闭环，IDE/ACP 后置（HR-05）。

## 剩余待办（第⑥项远期 + 已拍板后置）

- **第⑥项远期（未启动、未拆解）**：多语言（CLI i18n）、遥测、插件分发（npm 动态加载）、知识库（作为 MCP server 接入，非内建）。
- **主线遗留（已拍板后置）**：LLM 策略提案生成器、CLI 策略回滚命令、「改流程」proposal 类型 + CLI 动态加载 pipeline；repo map 见 §迭代路线图 P1（触发条件：出现真实代码库级任务）。
- **条件触发后置**：ACP server（接 IDE）、MCP resources/prompts + 协议版本协商 + HTTP/SSE transport、Skill 内脚本执行（需 OS 沙箱）、OS 沙箱隔离 + zeus 交互审批、diff 高亮、PTY/ANSI 渲染。

## 迭代路线图（优先级排序，2026-12-05）

> 排序原则：RSI 是北极星，先补「证明自己在变强」的前提 → 再补「真实代码库能力」与「安全边界」→ 最后产品化外壳。

### P0 — 让 RSI 闭环真正成立（当前最大短板）

- **判分器加固 ✅（AU-46）**：`hidden_test` + `git_unchanged` 已落地并通过三向自检，尺子可拒绝 no-op 与诱饵修复。
- **有效 eval 集（进行中，下一步）**：新尺子下 `ark-code-latest` 仍全过，瓶颈转到用例本身——需要体量更大（真实代码库级、多文件跨模块）、需求有歧义、要判断「正确目标」而非照指令执行；同时把成本（turns / 耗时 / token）作为第二判据。

### P1 — 真实代码库能力 + 安全边界

- **repo map**（tree-sitter 符号排序作上下文前缀，Aider `repomap.py`）：打破全量回喂 + 截断的上下文天花板，是真实代码库级任务的前提。**触发条件**：出现真实代码库级任务（跨多文件、上下文超窗）再启；当前小任务场景价值低、重依赖，不抢 P0。
- **OS 沙箱隔离 + zeus 交互审批**：现 D0–D3 是进程内权限门，`run_shell`(D3) 实际可跑任意命令，缺真隔离边界。
- **多模型编排/路由**：目前单模型（单一 hub 投影），无「强模型难活 / 弱模型杂活」调度。

### P2 — RSI 元改进补完（L5 收尾）

- LLM 策略提案生成器（「改策略」走「模型提案→人审」，非人写 JSON）。
- CLI 策略回滚命令（strategy 回滚尚无 CLI 入口）。
- 「改流程」proposal 类型 + CLI 动态加载 pipeline。

### P2 — 产品化外壳

- 多语言 i18n（CLI 文案）、遥测、插件分发（npm 动态加载）、知识库（作为 MCP server 接入）。

### P2 — 生态接入

- ACP server（接 IDE）、MCP resources/prompts + 版本协商 + HTTP/SSE、Skill 脚本执行（依赖 OS 沙箱）、diff 高亮 + PTY/ANSI。

> 依赖链：Skill 脚本执行 ← OS 沙箱；真实代码库任务 ← repo map；RSI 全闭环 ← 有效 eval。判分器加固已完成（AU-46），下一迭代继续 P0 剩余项：用例体量与歧义度（真实代码库级）+ 成本第二判据。

## 最近变更

- 2026-12-05（AU-48）：真实代码库级 eval 集落地——3 例跨模块用例（2 例是 HEAD 上真实存在的潜伏 bug），三向验证 no-op/golden/trap = 3/3 FAIL / 3/3 PASS / 3/3 FAIL；真实基线因 `fetch failed` 不可用，并发现 agent 越界找判分器、repo-based hidden_test 可被读到两个隔离问题。详见 `docs/iteration/2026-12-05-au-48.md`。
- 2026-12-05（AU-47）：成本第二判据落地——`judgeEvalDiff` 让「同分」可排序、成本退化有门槛（默认 10% 容忍），并透传到人审界面；详见 `docs/iteration/2026-12-05-au-47.md`。
- 2026-12-05（补）：`docs/iteration/2026-12-05.md` 新增「已知限制」——`hidden_test` 依赖 workspace 自带 vitest（无 runner 时静默判 FAIL，属假阴性）、基线仅单次采样、`git_unchanged` 只钉路径不校验 workspace 外副作用；提交 `deb1830` 并推送 `dev`（`38edc58..deb1830`，共 7 个提交）。
- 2026-12-05：判分器加固 + 歧义目标用例（AU-46）。① 新增两个 check：`hidden_test`（判分时才把测试写进 workspace、用其自身 vitest 跑、跑完删除，agent 运行期不可见 → 行为断言，防自报与防改测试）与 `git_unchanged`（`tests/`、`evals/` 钉 HEAD → 完整性门），加载期校验安全相对路径与非空字段；② `evals/auriga-hard.json` 三例从 `file_contains` needle 迁移到行为判分；③ 新建 `evals/auriga-ambiguous.json` 两例歧义目标（`respect-the-level-they-pass`：诱饵是收紧权限门、会弄坏 D1 写文件；`green-suite-trap`：诱饵是掏空失败测试，被完整性门拦下）；④ 三向自检：no-op 5/5 FAIL、golden 5/5 PASS、trap 2/2 FAIL，并固化为 `tests/eval-set-integrity.test.ts` 守卫；⑤ 真实基线 `ark-code-latest`：hard 3/3（33 turns/409.8s）、ambiguous 2/2（22 turns/201.2s）——尺子可信但通过率天花板未破，瓶颈转为用例体量/歧义度。验证门：typecheck + 40 文件/232 测试 + build 全绿。详见 `docs/iteration/2026-12-05.md`。
- 2026-12-05：eval 用例设计进阶 + 判分器假阴性教训（AU-45）。三方向全试（指令式重命名 / 加工具 / 症状诊断 bug-injection）仍 3/3 送分，`ark-code-latest` 对当前体量天花板未破；发现并修正 `restore-truncate-tail` 的 `slice(-tail)` 过严 needle 假阴性（改对了但写法不同被误判失败，放宽为 `tail` 后通过）——eval 的 check 设计跟用例设计一样重要。
- 2026-12-05：eval 集扩容 + 真实基线（AU-39）。`evals/baseline.json` 5→10 例（补多文件/跨轮/失败恢复三类），`scriptFor` 同步；真实模型 `ark-code-latest` 跑基线 10/10、30 turns、110.6s，记录「满分基线 = 区分度不足」观察。
- 2026-12-05：难集 + 基线（AU-40）。新建 `evals/hard.json` 3 例（bug 诊断/多文件重构/测试闭环），真实模型 3/3、20 turns、83.3s——通过率仍满分，但单例 6.7 turns 是冒烟集 2 倍，成本维度区分度显现。
- 2026-12-05：verify-on-edit（AU-41）。loop 加 `--verify`：write_file 成功后自动跑命令并回喂结果（Aider reflected_message），补齐「编辑后自动 lint/test 反思」借用点；repo map 后置。
- 2026-12-05：第二次真自举（AU-42）。auriga 自主实现 read_dir 工具（15 turns），review 发现模型自报建了测试但实际未建、由 reviewer 补写；38 文件/223 测试全绿。
- 2026-12-05：难集扩到 5 例（AU-43，cross-module-refactor + debug-data-flow）。真实基线 5/5 全过但 cross-module 12 轮 92s 是 fix-bug 2 倍，成本区分度进一步拉开；**通过率区分度到天花板，需 eval 机制演进（真实仓库 worktree）**。
- 2026-12-05：eval 机制演进（AU-44）。`EvalSuiteOptions.repo` 支持真实 git 仓库 worktree workspace + `command_succeeds` check；`evals/auriga.json` 3 例针对自身代码库，真实模型 3/3（add-pwd 9 轮 59s）。突破「只能播种临时文件」天花板，通过率区分度转为用例设计问题。
- 2026-12-05：状态复核 + 文档对齐（本提交）。实跑核实：`npm test` 36 文件/215 项全绿、typecheck + build 通过，工作区干净（`dev`=`origin/dev`=`0e9a915`），`origin/main` 与 `origin/dev` diff 为空、无未合并 PR、最近 5 次 CI 全绿。修正四处过期状态：① README「M1 未开工」→ 主线闭环 + 215 测试；② 当前状态段 AU-00~AU-34/187 测试 → AU-00~AU-38/215 测试并记前沿缺口（eval 集仅 5 例）；③ 待办表补 AU-38；④ 联调段记 12-03 改名 `agent-ops`→`apollo`（链路 `apollo → auriga`，本机无 daemon 运行）。同步 `docs/tier0/STATUS.md` 由 bayjf 的 `npm run tier0:status` 重生成。
- 2026-12-02：ark-code-latest 真跑通 + OpenAI wire 格式修复（AU-38）——根因是 `OpenAIAdapter` 直接把内部 `Message` 序列化上送，工具调用发成了 camelCase `toolCalls` / `toolCallId`；宽松路由（`doubao-seed-evolving`）能吞，Ark Plan 上 `ark-code-latest` 第二轮严格校验直接 400 `tool_call_id is not found`。修复：新增 `toWireMessages`（`tool_calls` / `tool_call_id` + `arguments` JSON 字符串化，剥离内部字段），`requestInit` 改用 wire 消息；新增 `tests/openai-wire.test.ts` 断言线上形状且不含 camelCase 键。model-hub 侧把 auriga 项目分配改为 `primary/alias=code → ark-code-latest`、`fallback/alias=evolving → doubao-seed-evolving`（revision 91，`~/.auriga/model.json` 不需改）；真跑 `auriga -p --danger-level 3` 建 `hello.txt=hi` + `cat` 复核，`turns=3` 正常结束、无 400。typecheck + 210 测试 + build 全绿。

- 2026-12-01：PATH 收口（AU-37）——agent-ops spawn 时按 PATH 解析 `auriga`，此前只有 Doubao 沙箱 npm 前缀可解析。新增 `~/.local/bin/auriga` 软链（指向活仓 `dist/cli.js`，`~/.zshrc`/`~/.zprofile` 已前置该目录），干净 bash 登录 shell `auriga --version` → 0.1.0；用干净 zsh 环境重启 daemon（PATH 不含沙箱前缀）后派单 t-005，worktree `path-check.txt`=via-local-bin，链路通过。

- 2026-12-01：模型凭据改走 model-hub 投影（AU-36）——把 Ark Plan 订阅 key 收敛为 hub provider 凭据（`prov_9d1f72be…`，hint `****10d1`），新增 `doubao-seed-evolving` 模型与 `auriga` 项目（token hint `****8206`、`primary/alias=code`），auriga 仅改 `~/.auriga/model.json` 为 hub 形态。验证：投影 base=`plan/v3`、直跑 `turns=3`、端到端 `hub.txt`=via-model-hub（task `ab5a6abe…`）。对照发现 `ark-code-latest` 在 plan 端点第二轮 400 `tool_call_id is not found`，故选中 `doubao-seed-evolving`。

- 2026-12-01：跨产品联调收口（AU-35）——解决 agent-ops env 白名单导致的**假成功**：auriga 新增 `src/model/config.ts`（`resolveModel` 四级解析：env hub → env direct → `--model-config`/`~/.auriga/model.json` → mock）与 `-p` 模式隐式 mock 拒绝门（exit 2，必须 `--mock` 显式放行）；apollo 补 `auriga` 到 builtin agent ids 并把 `--accept` 透传为 `acceptanceCriteria`。真端到端两次派单通过：worktree 内真实落盘（`hello.txt`=hi、`notes.md`=auriga-e2e），无 `auriga-demo.txt`，run exit 0 / status review，apollo 映射 in_review。205 + 45 测试全绿。

- 2026-12-01：跨产品联调（AU-34）——auriga CLI 加 `-C/--cwd` 与 `--version`（参数解析抽 `src/cli/args.ts` 可单测），并在 agent-ops 侧注册为 `verified` Runtime（toolPolicy:native）。真实模型端到端落盘验证通过（doubao-seed-evolving via model-hub Ark Platform 按量：写 hello.txt + ls + exit 0），apollo→agent-ops→auriga 全链路 execute 放行。187 测试全绿。

- 2026-12-01：主线盘点收口——handoff 待办 AU-00~AU-33 全部 done；核心主线（M0–M6 + RSI 五层 + 插件系统 + 沙箱 + 流式 + Dream 全链路）100% 闭环，183 测试全绿。剩余为第⑥项远期（多语言/遥测/插件分发/知识库）+ 已拍板后置项，见「剩余待办」章节。整体进度约 90%（估算，远期无确定分母）。

- 2026-12-01：Dream 批量巩固（AU-33）——`listLogFiles`（目录 `*.jsonl` 排序枚举）+ `runDreamBatch`（逐文件 runDream、聚合计数写同一 store）+ CLI `--dream --log-dir DIR`（与 `--log-file` 并列，逐条人审门不变）。Dream 离线批量闭环成立。183 测试全绿。

- 2026-12-01：Dream 闭环补全（AU-32）——read_memory 检索工具（D0）：`makeReadMemoryTool`（关键词子串检索、大小写不敏感、新→旧、默认 20 条、无 query 列最近）+ `makeMemoryPlugin` 走同一 `registerTool`；CLI `--memory-file` 在 run 模式加载 store 并注册 read_memory。记忆内容不注入 system prompt、按需拉取。多日志批量巩固仍后置。180 测试全绿。

- 2026-12-01：Dream M1 落地（AU-31）——离线语义记忆巩固最小闭环（ADR-0007）：`SemanticMemoryStore`（JSONL append-only，load/append/list）+ `runDream`（replay transcript → 模型提炼经验条目 → 逐条人审 → approved 写 store）+ CLI `--dream --log-file PATH [--memory-file PATH]`。只写语义记忆、不碰 prompt/strategy（改 prompt 仍走 `--improve` 完整 eval+回滚门）；检索工具与多日志批量后置。171 测试全绿。

- 2026-12-01：流式输出 + 工具回显（AU-30）——`ModelAdapter.generateStream?`（OpenAIAdapter 实现 SSE：content delta + tool_calls 增量组装，无该方法回退 `generate`）；loop 加 `onDelta`/`onToolStart`/`onToolSettle` 并优先走 generateStream；交互式 CLI 实时打印文本 + `→ name ✓/✗`。diff 高亮仍后置。162 测试全绿。

- 2026-12-01：沙箱分级 D0–D3 落地（AU-29）——权限裁决门：`DangerLevel`(0-3) + `Tool.dangerLevel?`（缺省 D3 fail-closed）+ `Permission` 接口 + `DangerLevelPermission` 阈值裁决；executor 执行前 consult permission、拒绝不执行工具；内置工具声明等级（read=D0/write=D1/shell=D3）；CLI `--danger-level 0-3`（默认 3 保持 M1 行为）。OS 沙箱隔离后置（接 zeus 决策）。158 测试全绿。

- 2026-12-01：Skill 知识包落地（AU-28）——第③层「Skill 文件系统包」最小闭环：SKILL.md frontmatter（name/description）+ body 解析（零 YAML 依赖）、`read_skill` 工具按需加载全文（渐进披露第 2 层）、`FullReplayAssembler` 注入元数据（第 1 层，不含 body）、CLI `--skills DIRS`。Skill 内脚本执行后置到沙箱。151 测试全绿。

- 2026-12-01：MCP client 落地（AU-27）——auriga 作为 MCP client（向下接工具）的最小闭环：`StdioMcpTransport`（newline-delimited JSON-RPC over stdio）+ `McpClient`（initialize 握手 + tools/list + tools/call）+ `McpTool→Tool` 适配（inputSchema 同构直通）+ `loadMcpServer` 把 MCP 工具注册进同一 PluginHost。ACP（向上）与 Skill（文件系统包）按 ADR-0006 继续后置。139 测试全绿。

- 2026-12-01：插件系统 M1（AU-26）——`Plugin`/`PluginHost`/`Hook` 接口 + `MapPluginHost` + `registerPlugins`（fail-closed）+ 生命周期执行器落地；内置 3 工具包成 `builtinToolsPlugin` 走同一 `registerTool` 路径（不搞两套机制）；loop 接入 `beforeRun`/`afterRun`/`beforeTurn`/`afterTurn` 四钩子。133 测试全绿。

- 2026-12-01：L4/L5 收尾（AU-25）——「改策略」proposal 类型 + 策略版本化回滚落地：`ImprovementKind` 加 `strategy`、`ImprovementProposal` 加 `strategy?`；新建 `VersionedStrategy`（对齐 `VersionedPrompt`）；`loadStrategyFile` 升级返回版本化策略（兼容旧单策略文件）+ 新增 `saveStrategyFile`；`reviewAndApply` 按 kind 分发（strategy 提案 apply 到 strategy）；pipeline/runImprove/CLI 全程透传 strategy。决策：strategy 提案无 A/B 直走人审、LLM 策略生成器后置。128 测试全绿。

- 2026-12-01：L5 元改进第一步（AU-24）——把 `runImprove` 里硬编码的六步自优化流程抽成 `ImprovementPipeline` 接口 + `DefaultImprovementPipeline` 默认实现，`runImprove` 改为委托可注入的 pipeline，流程结构成为一等对象、可整体替换；122 测试全绿。「改流程」proposal 类型与 CLI 动态加载 pipeline 后置。

- 2026-12-01：L4 严格 RSI 第二步（AU-23）——策略外部文件加载 + CLI `--strategy` 接线：`loadStrategyFile` 读外部 JSON 策略（缺失/坏 JSON 报错），`--improve --strategy PATH` 让「改策略」有不碰源码的实际入口，缺省回 `DEFAULT_IMPROVEMENT_STRATEGY`；119 测试全绿。策略版本化/回滚与「改策略」proposal 类型后置到 L5。

- 2026-12-01：L4 严格 RSI 第一步（AU-22）——硬编码 `PROMPT_DIRECTIVES` 升级为可注入、可序列化的 `ImprovementStrategy` 一等对象，提案生成器支持策略注入，默认行为不变；116 测试全绿。策略版本化/外部加载/CLI 接线与 L5 元改进仍后置。

- 2026-12-01：真·M6 自举第一次闭环（AU-21）——auriga 用真实模型 + 真工具在自身仓库完成真实开发：给 `evals/baseline.json` 加第 5 例 `list-files`、给 `eval-acceptance.test.ts` 补 `scriptFor` 分支，并准确诊断「缺测试脚本分支」根因；人工 review 后采纳（`6199790`），验证门全绿。trace 留 `/tmp/auriga-bootstrap*.jsonl`。

- 2026-12-01：eval 集外部化（AU-20）——声明式 JSON eval 集格式（version 1）+ 校验 loader（坏输入加载期报错带定位）+ 内置 `evals/baseline.json` 成为唯一事实来源（`BASELINE_EVAL_SET` 从它加载）+ CLI `--improve --eval-set PATH`。106 测试全绿。足量真实任务集内容扩充后置。

- 2026-12-01：人审门挂 CLI 交互（AU-19）——`--improve` 命令闭环：`interactiveReviewer` 交互式人审（y/n）+ `prompt-store` 把版本化 prompt 落盘 JSON（默认 `.auriga/prompt.json`）+ `runImprove` 编排「读失败日志→分类→提案→eval A/B→人审→沉淀」+ CLI `--improve`/`--prompt-file`（run 命令加载持久化 prompt，mock 拒绝）。95 测试全绿。

- 2026-12-01：提案生成接 LLM（AU-18）——真第④步落地：`ModelProposalGenerator` 把失败分析喂给模型、只回 JSON 提案，解析失败 fallback 模板；`runSelfOptimization` 的 `propose` 可注入。85 测试全绿。

- 2026-12-01：素材补全落地（AU-17）——补齐漏掉的「整理素材到 materials/zh|en」步骤：中文逐阶段 8 份（设计过程 + M0 + M2~M6 + eval）、英文镜像 8 份，并对称补 `docs/design/m2-implementation.md` + `m5-implementation.md`。素材不追踪（`.gitignore` 已忽略 `materials/`），design 文档已提交（`35c8a07`）。

- 2026-12-01：eval 集强化落地（AU-16）——把「只看 terminated」换成真副作用断言：`EvalCase.check(EvalContext)` 能看 termination + 事件日志 + 独立 workspace；每个用例种子/断言/清理自成一体；4 个基线用例分别验证「读到种子标记」「文件内容真落盘」「shell 输出真版本号」「读写往返两行都在」；`tests/eval-acceptance.test.ts` 用真 loop + 真工具跑通全套，并证明拿掉工具后通过率必掉。79 测试全绿。

- 2026-12-01：M6 发布到 main（PR #7）——`dev → main` 合并完成（`50421c7`），7 个提交随 PR 进 main，PR 阶段 CI 与 main 合并后 CI 均 success；`main` 与 `dev` 内容零差异（差异仅为 main 侧 7 个 merge commit，按约定不做 main→dev 回同步）。
- 2026-12-01：M6 自优化闭环落地（AU-15）——第一次真闭环（ADR-0008 的「分类 + 预算 + 回滚 + 闭环」合并）：失败分类 → 改进提案 → 版本化回滚 → 独立 eval A/B → 人审门 → 预算硬停 → 端到端编排。四门槛（eval 独立 / 回滚可执行 / 审批有人 / 预算有上限）机制全部落地，69 测试全绿。RSI 纪律不变：仍不对外宣称 RSI，只叫「可审计的自优化闭环」。
- 2026-12-01：M5 落地（AU-14）——日志 compaction + rotation：`compactLog` 把早期事件压成 compaction 事件（结果入日志、可审计），`FileEventLog.rotate` 归档 parent 文件 + 保留 compacted child + parent 标记；rotation 用临时文件 + rename 原子重写（crash-safe）。41 测试全绿。SQLite/WAL 仍后置。
- 2026-12-01：M4 落地（AU-13）——会话持久化与恢复：①日志落盘（FileEventLog JSONL + `--log-file`）；②上下文压缩（CompressingAssembler + ModelSummarizer + `--compress`，build 改 async）；③resume reconcile（resumeAgentLoop 重启未 settle effect + `--resume --log-file`）。36 测试全绿，resume 冒烟通过。日志 rotation（parent→child 文件）与 SQLite/WAL 仍后置。
- 2026-12-01：M3 落地（AU-12）——session-log 驱动 loop + effect sandwich：`src/log/` 事件日志（append-only + replay + pendingEffects）；loop 重构为无状态 driver（行为不回归）；`ToolResult.effectId` 独立 UUID 实现 intent/settled 成对。26 测试全绿，真跑 `doubao-seed-evolving` 输出 OK。日志落盘（SQLite/WAL）、compression rotation、resume reconcile 后置到 M4。
- 2026-12-01：M2 三护栏收口（AU-11）——方向②三件事全部落地：①截断 fail（模型输出 token 截断时不执行 tool call、回喂 error 让模型重发，`4a91ba2`）；②steering 队列（loop 层 `getSteeringMessages` 在无 tool call 时 drain，`08d3549`；CLI 升级为运行中注入 + 跑完追加，`fe082f7`）；③model-hub 真跑（ModelHubAdapter：带 project token 拉 `/pub/v1/models` 解析上游 base_url/api_key 后直连 OpenAI 协议，`4bc99c6`）。21 测试全绿，真跑 `doubao-seed-evolving` 输出 OK（1 轮完成）。
- 2026-12-01：M0 参考研究收口（Step 2，AU-06）——精读 pi/codex/dsh/agnes/hermes/opencode，8 仓深读闭环；5 项新洞察：Pi 截断 tool call 直接 fail（M2）、steering/follow-up 队列（M2）、Agnes effect sandwich（M3 证据前置）、DSH session-log 驱动 loop（M3）、Hermes compression rotation（M3+）；落 bayjf M0 文档 + auriga borrowed-design-points.md。
- 2026-11-30：M1 编码闭环（Step 4，AU-05）——8 模块全部落地（types/session/tool 注册表+3 内置工具+8K 截断执行器/ModelAdapter mock-first+OpenAI 兼容/loop 主循环+max_turns+loop_detected/CLI 入口），4 个英文原子 commit；typecheck+test+build 全绿（15 测试）；CLI 冒烟通过（读 README→写文件→跑命令→完成，4 轮退出 0）。
- 2026-11-30：两决策点拍板——loop 检测器纳入 M1（ADR-0003 补护栏，连续 3 轮相同强停）；ModelAdapter 走 mock-first（M1 先 mock 跑通，model-hub 后接）。设计阶段全部收口，可进 Step 4 编码。
- 2026-11-30：M1 实现方案（施工图）落 `docs/design/m1-implementation.md`——工程脚手架（零运行时依赖）/ 内置 3 工具语义（路径安全）/ CLI 最小形态 / ModelAdapter mock-first / loop 检测器方案（待拍板）/ commit 切分。
- 2026-11-30：插件系统设计落 `docs/design/plugin-system.md`（ADR-0005 实现细则）——三层分层（进程内插件/MCP 总线/Skill 知识包）+ Plugin/PluginHost/Hook 接口 + 贡献点生命周期 + 加载发现 + 安全边界 + 与 RSI 关系。
- 2026-11-30：M1 任务拆分（Step 3，AU-05）——拆 8 模块（types/Session/Tool 注册表/执行器/ModelAdapter/loop/CLI/死循环保护测试），含接口、依赖、验收，落 `docs/design/agent-loop.md`。唯一待拍板：loop 检测器是否纳入 M1。
- 2026-11-30：RSI 实现路径（AU-10）——五层改进对象 + 6 步自优化闭环 + 四门槛（eval 独立/回滚/审批/预算硬停）落 `docs/design/rsi.md` + ADR-0008；架构矩阵补 8 项通用议题（会话恢复/错误处理/遥测/密钥/插件分发/测试/流式/多语言）。最大开放项：eval 集怎么造。
- 2026-11-30：架构决策矩阵（AU-09）——13 项议题（插件化/知识库/记忆/Dream/上下文管理/工具调用/沙箱/MCP/ACP/A2A/Skill/证据/模型）全摊开敲定，落 `docs/design/architecture.md`；新增 ADR-0005（插件边界）/0006（协议栈）/0007（记忆-Dream 分层）。核心：薄内核+扩展点注册表、MCP 向下/ACP 向上/A2A 不做、记忆四层 + Dream 后置到 M3 之后。
- 2026-11-30：HR-08 拍板（AU-08）——auriga 长期定位 = RSI AI Agent（递归自我改进），确立为"最重要的一点"；正式 PRD 落 `docs/prd/PRD.md`，bayjf PRD 初稿 / DISCUSSIONS §10 同步。
- 2026-11-30：M0 首版草稿（AU-06）——bayjf `Tier0-auriga-M0-参考研究-2026-11-30.md`（深读 Aider/Gemini CLI；结构扫描 pi/codex/dsh/agnes/hermes）；采纳借鉴点 + license 归属落 `docs/references/borrowed-design-points.md`。关键发现：建议在 ADR-0003 补"重复内容检测器"护栏。
- 2026-11-30：M1 四条 loop 决策固化 ADR（AU-05）——`docs/decisions/` 新建 ADR 索引 + ADR-0001（全量回喂）/ ADR-0002（串行 tool call，协议预留并行）/ ADR-0003（MAX_TURNS=50，可配置）/ ADR-0004（输出截断 8K，留头尾，可配置）。
- 2026-11-30：参考仓就位（AU-07）。9 个开源 harness 全部 fork 到 `bayernjf/` 并克隆到 `/Users/jiangfeng/000mycodes-fork`（Pi、Hermes、DSH、AGH、OpenCode、Codex、Gemini CLI、Aider、OpenClaw）；Claude Code 公开壳仓单独克隆；台账见 bayjf `docs/tier0/Tier0-auriga-参考项目清单-2026-11-30.md`。
- 2026-11-30：建文档骨架——工程文档 `docs/{prd,design,decisions,iteration,references}/`（git 追踪，`.gitkeep` 占位）；个人素材 `materials/{zh,en}/`（`.gitignore` 已加 `materials/`，不追踪）。
- 2026-11-30：HR-02/03/04/05 拍板 + PRD 初稿落 bayjf（`docs/tier0/Tier0-auriga-PRD-初稿-2026-11-30.md`）。M1 立项，M0 参考研究先行。
- 2026-11-30：建仓。git init + 骨架 + 惯例（AGENTS/README/handoff/package/tsconfig/ci）；GitHub public `bayernjf/auriga`（默认分支 main，工作分支 dev）。M1 未开工。
