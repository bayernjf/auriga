# auriga handoff 归档 — 2026-12-05

> 状态：frozen
> 最后核对：2026-12-05
> 事实源：[`../handoff.md`](../handoff.md)（活跃待办与最近变更）

本文件冻结只读，不再追加新结论。内容是从 `handoff.md`「最近变更」滚出的较早记录（2026-11-30 建仓 ～ 2026-12-05 AU-46），原文照搬、顺序不变。需要更正时在正文标注「历史记录，已被 X 取代」，不改写原文。

## 最近变更（滚出于 2026-12-05，AU-50）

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
