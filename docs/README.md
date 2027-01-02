# auriga 文档索引

> 本目录是 `auriga` 的长期文档入口。当前状态与活跃待办以 [`../handoff.md`](../handoff.md) 为准。
> 全局文档规范：[`../../bayjf/docs/DOC-CONVENTION.md`](../../bayjf/docs/DOC-CONVENTION.md)。

## 先读

- [`../README.md`](../README.md)：项目门面与快速开始。
- [`../handoff.md`](../handoff.md)：当前状态 + 唯一活跃待办。
- [`../AGENTS.md`](../AGENTS.md)：AI 工程约束与验证命令。

## 顶层文档

| 文档 | 标题 |
|---|---|
| [`handoff-archive-2026-12-05.md`](handoff-archive-2026-12-05.md) | handoff 滚出的较早变更记录（2026-11-30 ～ 2026-12-05 AU-46，冻结只读） |
| [`handoff-archive-2026-12-05-b.md`](handoff-archive-2026-12-05-b.md) | handoff 滚出的变更记录，同日第二次（AU-46 已知限制补记，冻结只读） |
| [`handoff-archive-2026-12-05-c.md`](handoff-archive-2026-12-05-c.md) | handoff 滚出的变更记录，同日第三次（AU-47 成本第二判据，冻结只读） |
| [`handoff-archive-2026-12-05-d.md`](handoff-archive-2026-12-05-d.md) | handoff 滚出的变更记录，同日第四次（AU-48 真实代码库级 eval 集，冻结只读） |
| [`handoff-archive-2026-12-05-e.md`](handoff-archive-2026-12-05-e.md) | handoff 滚出的变更记录，同日第五次（AU-49 eval 运行器产品化 + token 成本，冻结只读） |
| [`handoff-archive-2026-12-05-f.md`](handoff-archive-2026-12-05-f.md) | handoff 滚出的变更记录，同日第六次（AU-50 eval 可诊断 + 可对比，冻结只读） |
| [`handoff-archive-2026-12-05-g.md`](handoff-archive-2026-12-05-g.md) | handoff 滚出的变更记录，同日第七次（AU-51 eval 多次采样 + 噪声感知判据，冻结只读） |
| [`handoff-archive-2026-12-05-h.md`](handoff-archive-2026-12-05-h.md) | handoff 滚出的变更记录，同日第八次（AU-52 HR-09 宿主可发现性评估，冻结只读） |
| [`handoff-archive-2026-12-05-i.md`](handoff-archive-2026-12-05-i.md) | handoff 滚出的变更记录，同日第九次（AU-54 H1 命令行基线，冻结只读） |
| [`handoff-archive-2026-12-05-j.md`](handoff-archive-2026-12-05-j.md) | handoff 滚出的变更记录，同日第十次（AU-63 之前的一次交接核对，冻结只读） |
| [`ui-ux-review-2026-12-01.md`](ui-ux-review-2026-12-01.md) | auriga CLI/TUI UX 评审（2026-12-01） |
| [`design/11-host-integration.md`](design/11-host-integration.md) | 宿主接入契约（HR-09）：被多 agent 宿主发现与驱动的方案与规格——讨论脉络、代码事实、ACP 方法与事件映射、权限、会话、hooks、发布；做 ACP / 无头 CLI / hooks / 登记之前读（active） |
| [`design/12-host-integration-rollout.md`](design/12-host-integration-rollout.md) | 宿主接入落地排期：落地顺序、目标日期、各里程碑任务与验收、决策截止点、发布批次；开工或重排之前读（active） |
| [`design/13-release-and-distribution.md`](design/13-release-and-distribution.md) | 发布与分发：现在从哪安装、公开上线的 36 项门槛、已选 tag 方案 A′ 与发布 Runbook、就绪度评估；发布、打 tag、改包元数据之前读（active） |
| [`design/14-agent-memory.md`](design/14-agent-memory.md) | 记忆模块：Anthropic 四层在 auriga 的落点、数据模型 v2、索引注入、三道写闸、Dream 2.0 与 P0–P4 排期；动 `src/memory/` 之前读（active） |
| [`design/15-agent-maturity.md`](design/15-agent-maturity.md) | Agent 成熟度评估：十层打分（2.9/5）、三个短板、影响×成本投入排序；决定先投哪块之前读（active） |
| [`design/16-core-hardening-plan.md`](design/16-core-hardening-plan.md) | 核心加固方案：预算 / stats / 沙箱 / 记忆 / 真实 eval 六项的文件级设计与验收；开工前读（active） |
| [`design/17-hardening-execution-plan.md`](design/17-hardening-execution-plan.md) | 续作落地方案：S0 收口小修、R1 token 预算、R2 stats、记忆 P1、R3 沙箱、R5 真实 eval 的文件级设计与验收；本轮开工前读（active） |
| [`design/18-agent-capability-plan.md`](design/18-agent-capability-plan.md) | Agent 能力迭代计划：参考 agent 能力对照、P0–P2 优先级、AU-83～AU-92 任务拆分、依赖、验收与 0.5.x～0.8.x 发布航班；决定投入与排期之前读（completed，2026-12-25） |
| [`decisions/ADR-0009-host-integration-contract.md`](decisions/ADR-0009-host-integration-contract.md) | 决策：ACP 提前落地、对齐主流 CLI 惯例、经 ACP Registry 登记；改协议边界之前读（Accepted） |
| [`decisions/ADR-0010-memory-write-trust.md`](decisions/ADR-0010-memory-write-trust.md) | 决策：记忆写入按信任等级、`memory_note` 只写 unverified、Dream 是 active 唯一写者；改 `src/memory/` 写路径之前读（Accepted） |
| [`iteration/2026-12-05-au-52.md`](iteration/2026-12-05-au-52.md) | 宿主可发现性的评估证据：Orca / Multica 的检测逻辑、行业规范核对、auriga 实测 |
| [`iteration/2026-12-05-au-53.md`](iteration/2026-12-05-au-53.md) | 方案详尽版与落地排期这一轮的过程：读码与联网核对的发现、更正清单、由 agent 定下的决策、待 owner 的两项 |
| [`iteration/2026-12-05-au-54.md`](iteration/2026-12-05-au-54.md) | 宿主接入 H1 命令行基线的落地过程：8 个提交、9 条验收实测、偏差与未核对项（改命令行契约或包形态之前读） |
| [`iteration/2026-12-05-au-55.md`](iteration/2026-12-05-au-55.md) | 宿主接入 H2 ACP server 的过程：H2-0 的 SDK 技术验证实测、SDK 事实与设计文档的出入、决策与下一步（动 `src/host/` 之前读） |
| [`iteration/2026-12-05-au-56.md`](iteration/2026-12-05-au-56.md) | 宿主接入 H3（会话、注入、多轮）的落地过程：11 个任务与 8 个提交、实现事实、与设计的出入与待确认项（改 `src/host/`、`src/mcp/`、`src/cli.ts` 的会话 / 模型 / MCP / 输出格式之前读） |
| [`iteration/2026-12-05-au-57.md`](iteration/2026-12-05-au-57.md) | 宿主接入 H4（上下文与技能）的落地过程：AGENTS.md 收集与 32 KB 上限、`.agents/skills` 发现、系统提示合成顺序、ACP 客户端 `systemPrompt`，以及一处被 TS 放过的字段名坑（改 `src/context/` 或系统提示之前读） |
| [`iteration/2026-12-05-host-integration-handoff.md`](iteration/2026-12-05-host-integration-handoff.md) | 接手宿主接入的会话开工前读：仓库与 PR 实测快照、起手命令、本机环境坑、口径与未核对项 |
| [`iteration/2026-12-06-release-prep.md`](iteration/2026-12-06-release-prep.md) | 首次公开发布的工程准备：包元数据与 Node 22、CLI 默认 D1、BYO-key / 安全 / 英文 README / CHANGELOG，以及验证与未做项 |
| [`iteration/2026-12-06-tools.md`](iteration/2026-12-06-tools.md) | 工具面补缺：`search_files` 与 `edit_file` 的设计、固定跳过表与歧义即失败这两处取舍、diff/verify 接线，以及一个只有 PTY 才看得见的流式文本丢失 bug（改内置工具或交互渲染之前读） |
| [`iteration/2026-12-06-ui.md`](iteration/2026-12-06-ui.md) | 交互体验 UI-1～UI-8：为什么不做全屏 TUI、行式 ANSI 的七个模块、审批与命令的设计取舍、真实模型与 PTY 验证，以及 `file:` 依赖这个下次发版前必须解决的问题（改 `src/ui/`、交互会话或权限门之前读） |
| [`iteration/2026-12-06-auth-login.md`](iteration/2026-12-06-auth-login.md) | 统一身份 auriga 侧 P0：`auriga auth login` 的 loopback + PKCE 流程、0600 identity 文件、验证与未做项（改 `src/cli/auth.ts` 或接 usage `user_id` 之前读） |
| [`iteration/2026-12-07-usage-hooks.md`](iteration/2026-12-07-usage-hooks.md) | usage 上报完整性、H5 hooks、`auriga update` 与 Registry 模板：真实 hub 记账证据、六类 hook 事件的裁决语义、Apache-2.0 与贡献者 CLA、eval 现状（改 usage / hooks / 发布登记 / 贡献政策之前读） |
| [`iteration/2026-12-24-hardening-round.md`](iteration/2026-12-24-hardening-round.md) | 核心加固四批落地（S0–S3）：token 预算、`auriga stats`、记忆 P1、沙箱、真实任务 eval 的提交、实现偏差、三向验证与未做项（审计本轮改动之前读） |
| [`iteration/2026-12-25-memory-ab-baseline.md`](iteration/2026-12-25-memory-ab-baseline.md) | 记忆 A/B 评估基线（AU-76）：`evals/memory-ab/` 12 任务 with/without 双跑、种子记忆与陷阱设计、误用率样本级口径与真实模型基线数字 |
| [`iteration/2026-12-25-release-v0.4.0.md`](iteration/2026-12-25-release-v0.4.0.md) | v0.4.0 发布记录：PR #41 / merge commit / tag、GitHub Release 与 npm `latest` 资产 sha256 一致性、npm 冒烟证据及凭证排障记录 |
| [`iteration/2026-12-25-release-v0.5.0.md`](iteration/2026-12-25-release-v0.5.0.md) | v0.5.0 发布记录：PR #42 / merge commit / tag 与 GitHub Release 资产 sha256、下载冒烟证据，以及 npm 0.5.0 待有效 token 的续发步骤 |
| [`iteration/2026-12-25-au-83.md`](iteration/2026-12-25-au-83.md) | AU-83 执行可靠性加固：进程树清理、有界输出、eval 默认超时与 workspace sandbox fail-closed 的实现、测试与限制 |
| [`iteration/2026-12-25-au-92.md`](iteration/2026-12-25-au-92.md) | AU-92 可配置预算与真实 eval 基线：`--improve-budget-*`、token 上限与开始前预检、失败分类、`evals/real` 六例真实模型基线（0/6）与限制 |
| [`iteration/2026-12-25-au-87.md`](iteration/2026-12-25-au-87.md) | AU-87 `auriga trace` 与持续回归：日志 sha-256 哈希链与 `sessions verify`、trace 首问题定位、`--eval-history` / `history` 噪声感知趋势、`regression` 与固定回归集、验收对照与限制 |
| [`iteration/2026-12-25-au-85.md`](iteration/2026-12-25-au-85.md) | AU-85 Repo map：零依赖符号索引、相关性排序、token/symbol 预算、CLI/ACP/eval 接线、真实模型单次 A/B 冒烟与限制 |
| [`iteration/2026-12-25-au-84.md`](iteration/2026-12-25-au-84.md) | AU-84 Plan mode 与 checkpoint：动态只读权限门、结构化计划、人审后分步执行、中断续跑、工作区外安全恢复与限制 |
| [`iteration/2026-12-25-au-86.md`](iteration/2026-12-25-au-86.md) | AU-86 编辑后 LSP diagnostics：最小 LSP 客户端、TypeScript 内置 profile + `--lsp-config`、编辑后诊断事件回喂、超时/崩溃不阻断、CLI/ACP/eval 接线与限制 |
| [`iteration/2026-12-25-au-88.md`](iteration/2026-12-25-au-88.md) | AU-88 Skill 2.0 能力包：元数据版本/来源/权限、`scripts/references/assets` 路径安全解析、`run_skill_script` D3 权限门与沙箱、`/skill:name` 显式调用与热重载、兼容旧 `SKILL.md` 与限制 |
| [`iteration/2026-12-25-au-90.md`](iteration/2026-12-25-au-90.md) | AU-90 模型请求韧性与 fallback：统一失败分类、429/临时错误有界重试、流式中断显式失败、`fallbackModels`/`--fallback-models`、`model_switch` 审计事件与最终模型记录、限制 |
| [`iteration/2026-12-25-au-89.md`](iteration/2026-12-25-au-89.md) | AU-89 会话 fork / search / verify：任意历史行 fork 且原日志不变、关键词/项目/时间/失败类型搜索（含权限拒绝与工具错误）、父子与当前分支树、共享完整性校验、fork 恢复不重复 settled effect 与限制 |
| [`iteration/2026-12-25-au-91.md`](iteration/2026-12-25-au-91.md) | AU-91 执行后端抽象：ExecutionBackend 接口与能力声明、LocalBackend/SandboxBackend、内置工具与 verify 迁移、超时/取消/输出/工作区边界统一、`--backend` 开关、环境过滤与非本地后端守卫、限制 |
| [`iteration/2026-12-25-release-v0.8.0.md`](iteration/2026-12-25-release-v0.8.0.md) | v0.8.0 发布记录与真实模型验证：PR #43 / merge commit `6f7edca` / main CI / annotated tag 与 GitHub Release 附件 SHA-256、下载安装冒烟、CI 竞态修复 `38ab870`、真实模型 sandbox/repo-map/verify 任务与 npm 待 token 状态 |
| [`iteration/2026-12-25-real-eval-v080.md`](iteration/2026-12-25-real-eval-v080.md) | v0.8.0 全量真实 eval 复测与能力 A/B 尝试：`evals/real` 0/6（5/6 超时及上游延迟归类）、model-hub/直连模型入口诊断、repo-map 多任务 A/B 未完成记录与后续建议 |
| [`iteration/2026-12-25-eval-timeout-override.md`](iteration/2026-12-25-eval-timeout-override.md) | eval 超时显式覆盖：`--eval-timeout` 仅在显式传入时覆盖真实用例自带 `timeoutSec`，runner 优先级、`--improve`/`regression` 透传与测试 |
| [`iteration/2026-12-25-first-response-timeout.md`](iteration/2026-12-25-first-response-timeout.md) | 模型首响超时：`firstResponseTimeoutMs` 在首个流式输出/完整响应前限时，可重试/fallback，区分 `ModelTimeoutError.phase`，配置与 kit/CLI 透传 |
| [`iteration/2026-12-25-stream-idle-timeout.md`](iteration/2026-12-25-stream-idle-timeout.md) | 流式空闲超时：`streamIdleTimeoutMs` 在首响后按 chunk 间静默中止，`stream_idle` phase，已有部分输出时快速失败不重试/fallback |
| [`iteration/2026-12-25-fallback-endpoints.md`](iteration/2026-12-25-fallback-endpoints.md) | fallback 独立端点：`fallbackModels` 支持带独立 `baseUrl`/`apiKey` 与超时覆盖的对象，可跨 provider 切换；校验、CLI 测试与限制 |
| [`iteration/2026-12-25-http-fetch-network-policy.md`](iteration/2026-12-25-http-fetch-network-policy.md) | http_fetch 网络策略：遵守执行后端 `available` / `network` 能力，禁网或后端不可用时 fail closed，覆盖 AU-91 遗留缺口 |
| [`iteration/2026-12-26-au-98.md`](iteration/2026-12-26-au-98.md) | AU-98 real eval 判分可信度：`goldenCommit` 与六例 golden PASS 门禁、隐藏测试改读 golden 版本、历史 worktree 旧包名兼容链接、隐藏测试失败 detail 诊断与限制 |
| [`iteration/2026-12-26-au-99.md`](iteration/2026-12-26-au-99.md) | AU-99 repo eval 隔离快照与 credential goal 收口：`git archive` 单提交快照替代共享 `.git` worktree、`credential-paths` 限制修改范围、残留宿主路径说明 |
| [`iteration/2026-12-26-au-100.md`](iteration/2026-12-26-au-100.md) | AU-100 eval 工作区依赖物化与子进程环境清理：`node_modules` 复制替代宿主软链、旧包别名真实复制、eval 子进程 cwd 与 env 去除宿主路径 |
| [`iteration/2026-12-26-au-101.md`](iteration/2026-12-26-au-101.md) | AU-101 eval 执行级宿主读隔离：`--sandbox-read-isolation`、合成 HOME/TMPDIR、eval 默认 sandbox + 读隔离与跨平台/路径边界 |
| [`iteration/2026-12-26-au-102.md`](iteration/2026-12-26-au-102.md) | AU-102 eval 快照隐藏评测规格：`git archive` 排除 `evals/`、隐藏测试从宿主 golden 提交注入、排除 evals 的副作用与限制 |
| [`iteration/2026-12-26-au-103.md`](iteration/2026-12-26-au-103.md) | AU-103 读隔离临时目录收紧：显式拒绝 `/tmp`、`/private/tmp` 读写、仅保留工作区与合成 HOME、普通 sandbox 行为不变 |
| [`iteration/2026-12-26-au-104.md`](iteration/2026-12-26-au-104.md) | AU-104 读隔离默认拒绝宿主读：全局 `file-read-data` deny + 窄白名单（工作区/合成 HOME/Node 运行时/系统与工具链目录）、`/Users/Shared` 等绝对路径拒绝与剩余边界 |
| [`iteration/2026-12-26-au-105.md`](iteration/2026-12-26-au-105.md) | AU-105 判分前刷新可信依赖与拒绝符号链接注入：`trustedDeps`、隐藏测试前重拷 `node_modules`、`runHiddenTest` 目标路径逃逸防护与回归测试 |
| [`iteration/2026-12-26-au-106.md`](iteration/2026-12-26-au-106.md) | AU-106 隐藏测试判分沙箱化：合成 HOME/TMPDIR 与最小环境、macOS `sandbox-exec` 默认拒绝读、`allowLoopbackNetwork` 仅放行 localhost、外部网络仍拒绝与残留边界 |
| [`iteration/2026-12-26-au-107.md`](iteration/2026-12-26-au-107.md) | AU-107 Linux bubblewrap 沙箱后端：只读根 + 私有 tmpfs、空根读隔离绑定、`--share-net` 与 loopback 预置、隐藏测试/eval 同路径沙箱化、Linux 容器 bubblewrap 0.8.0 实测与边界 |
| [`iteration/2026-12-26-au-108.md`](iteration/2026-12-26-au-108.md) | AU-108 CI 强制 Linux bubblewrap 沙箱回归：ubuntu-latest 安装 bubblewrap、CI Linux 可用性断言、Node 22/24 矩阵实测 |
| [`iteration/2026-12-27-au-109.md`](iteration/2026-12-27-au-109.md) | AU-109 沙箱策略可观测化：doctor sandbox 检查、eval 家族回落原因提示、`--sandbox strict` 严格模式与测试 |
| [`iteration/2026-12-27-au-110.md`](iteration/2026-12-27-au-110.md) | AU-110 MCP 协议补全：initialize 版本协商、resources/prompts 只读工具、Streamable HTTP transport、测试与边界 |
| [`iteration/2026-12-27-au-111.md`](iteration/2026-12-27-au-111.md) | AU-111 交互模式 `/` 补全增强：输入 `/` 自动命令菜单、`/model <TAB>` 与 `/skill <TAB>` 参数补全、模型缓存与边界 |
| [`iteration/2026-12-27-au-112.md`](iteration/2026-12-27-au-112.md) | AU-112 ACP 接入 Streamable HTTP MCP server：`mcpServers` `type:http` + headers 折叠、SSE 拒绝、单测与边界 |
| [`iteration/2026-12-27-au-113.md`](iteration/2026-12-27-au-113.md) | AU-113 LLM 策略提案生成器：完整 strategy JSON 校验与回落、`--improve-proposal prompt\|strategy`、单测与边界 |
| [`iteration/2026-12-27-au-114.md`](iteration/2026-12-27-au-114.md) | AU-114 CLI 动态加载改进 pipeline：`--improve-pipeline` JS 模块形态与校验、失败退出 2、单测与边界 |
| [`iteration/2026-12-27-au-115.md`](iteration/2026-12-27-au-115.md) | AU-115 改流程 proposal + 版本化 pipeline 选择：`kind:pipeline` + `pipelineModule`、`VersionedPipeline`/store、CLI `--pipeline-file`、审批/跳过 A/B、边界 |
| [`iteration/2026-12-27-au-116.md`](iteration/2026-12-27-au-116.md) | AU-116 pipeline 选择回滚 CLI：`--pipeline-rollback` 追加恢复版本、未知版本列历史、退出码与边界 |
| [`iteration/2026-12-27-real-eval-repomap-ab.md`](iteration/2026-12-27-real-eval-repomap-ab.md) | 2026-12-27 真实 eval（直连 agnes-cn）六例 3/6 与 repo-map 两任务真实 A/B 结果、归因与后续 |
| [`iteration/2026-12-27-au-117.md`](iteration/2026-12-27-au-117.md) | AU-117 合成 HOME 清理兜底：`cleanupSandboxHome` 重试与 best effort 吞错、单测与验证门 |
| [`iteration/2026-12-27-au-118.md`](iteration/2026-12-27-au-118.md) | AU-118 沙箱 loopback 选项与 429 完整 60 秒退避：`--sandbox-loopback` 透传、6 次尝试策略、单测与真实单例验证 |
| [`iteration/2026-12-27-lsp-real-ab.md`](iteration/2026-12-27-lsp-real-ab.md) | 2026-12-27 LSP 真实模型 A/B：临时安装 typescript-language-server + TS 5.9.3，两任务无/有 `--lsp` 对照结果与限制 |
| [`iteration/2026-12-27-au-119.md`](iteration/2026-12-27-au-119.md) | AU-119 real eval 注入 allowPaths 范围约束：`realCaseGoal`、测试与 `usage-drain` 真实单例 PASS |
| [`iteration/2026-12-27-au-120.md`](iteration/2026-12-27-au-120.md) | AU-120 real eval 用例级 maxTurns 与六例全量复跑 4/6：结果表、失败分析与限制 |
| [`iteration/2026-12-27-au-121.md`](iteration/2026-12-27-au-121.md) | AU-121 剩余两例 eval 排查：credential-paths 端点长请求超时、usage-gaps 隐含 cached 合同补齐 |
| [`iteration/2026-12-28-au-122.md`](iteration/2026-12-28-au-122.md) | AU-122 MCP legacy SSE transport：endpoint 发现、增量 SSE 解析、配置/ACP 接入与测试 |
| [`iteration/2026-12-28-au-123.md`](iteration/2026-12-28-au-123.md) | AU-123 hooks 生命周期修正：Stop block 重入与 stop_hook_active、ACP SessionStart 只触发一次、HTTP/SSE mcpCapabilities 声明 |
| [`iteration/2026-12-28-au-124.md`](iteration/2026-12-28-au-124.md) | AU-124 MCP SSE 断线重连与 ACP transcript_path：Last-Event-ID 续传、指数退避、重连队列与 ACP hooks 会话路径绑定 |
| [`iteration/2026-12-28-au-125.md`](iteration/2026-12-28-au-125.md) | AU-125 MCP SSE 重连收尾：notify 排队、服务端 retry 字段、退避随机抖动与测试 |
| [`iteration/2026-12-29-au-126.md`](iteration/2026-12-29-au-126.md) | AU-126 MCP stdio 请求超时与子进程退出清理：30 秒默认超时、pending 拒绝、迟到响应忽略与 `--mcp-config` `timeoutMs` |
| [`iteration/2026-12-29-au-127.md`](iteration/2026-12-29-au-127.md) | AU-127 统一工具执行超时：executor 默认 120s、`Tool.timeoutMs` / `--tool-timeout`、自管超时工具 opt-out 与 signal abort |
| [`iteration/2026-12-29-au-128.md`](iteration/2026-12-29-au-128.md) | AU-128 MCP 协议版本协商扩展到 2025-06-18：支持 2024-11-05/2025-03-26/2025-06-18、HTTP/SSE 后续请求携带 `MCP-Protocol-Version` |
| [`iteration/2026-12-29-au-129.md`](iteration/2026-12-29-au-129.md) | AU-129 MCP 列表分页与结构化工具输出：tools/resources/prompts 跟随 nextCursor；structuredContent 回退、循环游标防护与测试 |
| [`iteration/2026-12-29-au-130.md`](iteration/2026-12-29-au-130.md) | AU-130 MCP 资源模板列表：resources/templates/list 分页、`list_resource_templates` 工具、格式化与传输测试 |
| [`iteration/2026-12-29-au-131.md`](iteration/2026-12-29-au-131.md) | AU-131 Streamable HTTP 会话关闭清理：close 发送 best-effort DELETE（带 Mcp-Session-Id / 协议版本头），忽略 405 与网络错误 |
| [`iteration/2026-12-29-au-132.md`](iteration/2026-12-29-au-132.md) | AU-132 MCP outputSchema 校验：成功结果必须匹配 structuredContent，失败返回 JSON 路径，附带 JSON Schema 子集校验器 |
| [`iteration/2026-12-29-au-133.md`](iteration/2026-12-29-au-133.md) | AU-133 Streamable HTTP 会话过期恢复：404 时清除旧会话并重新 initialize，重试原请求一次，并发重连去重 |
| [`iteration/2026-12-29-au-134.md`](iteration/2026-12-29-au-134.md) | AU-134 MCP completion/complete：客户端参数补全 API、completions 能力门控与 `complete_argument` 只读工具 |
| [`iteration/2026-12-29-au-135.md`](iteration/2026-12-29-au-135.md) | AU-135 MCP 通知分发与资源订阅：stdio/SSE/HTTP 内嵌通知、`onNotification()`、`subscribe_resource`/`unsubscribe_resource` 工具 |
| [`iteration/2026-12-29-au-136.md`](iteration/2026-12-29-au-136.md) | AU-136 Streamable HTTP GET SSE 监听流：初始化后自动建立 GET SSE、通知分发、`Last-Event-ID` 重连与 404 会话重建 |
| [`iteration/2026-12-29-au-137.md`](iteration/2026-12-29-au-137.md) | AU-137 MCP 服务端发起请求与 ping：transport 识别请求并回传 response、内置 ping 自动应答、自定义 handler 与 `McpClient.ping()` |
| [`iteration/2026-12-29-au-138.md`](iteration/2026-12-29-au-138.md) | AU-138 MCP 工具动态刷新：`tools/list_changed` 自动重新拉取并更新/移除/新增已拥有的工具注册 |
| [`iteration/2026-12-29-au-139.md`](iteration/2026-12-29-au-139.md) | AU-139 MCP 资源订阅恢复：记录期望订阅集合，404 会话重初始化后自动重订 `resources/subscribe` |
| [`iteration/2026-12-29-au-140.md`](iteration/2026-12-29-au-140.md) | AU-140 MCP roots：`initialize` 声明 roots 能力、自动应答 `roots/list`、CLI/ACP 会话 cwd 作为 root 下发 |
| [`iteration/2026-12-29-au-141.md`](iteration/2026-12-29-au-141.md) | AU-141 MCP 请求取消：stdio/HTTP/SSE 超时前发送 `notifications/cancelled`，迟到响应继续忽略 |
| [`iteration/2026-12-30-au-142.md`](iteration/2026-12-30-au-142.md) | AU-142 MCP 调用方取消：`McpRequestOptions.signal` 透传到三种 transport，主动中止并发送 `notifications/cancelled`，工具上下文 signal 自动转发 |
| [`iteration/2026-12-30-au-143.md`](iteration/2026-12-30-au-143.md) | AU-143 MCP 入站取消：服务端 `notifications/cancelled` 中止自定义 server request handler 并抑制迟到响应，stdio/HTTP/SSE 全覆盖 |
| [`iteration/2026-12-28-real-eval-au121-recheck.md`](iteration/2026-12-28-real-eval-au121-recheck.md) | 2026-12-28 real eval 单例复跑：credential-paths / usage-gaps 结果、失败原因与后续 |
| [`iteration/2026-12-29-usage-gaps-completion.md`](iteration/2026-12-29-usage-gaps-completion.md) | 2026-12-29 usage-gaps 自然完成复验：maxTurns 160，139 turns / 1,452,565ms / 10,830,034 tokens，reason=completed |
| [`iteration/2026-12-29-real-eval-deepseek-v4.1-flash.md`](iteration/2026-12-29-real-eval-deepseek-v4.1-flash.md) | 2026-12-29 model-hub 接入 deepseek-v4.1-flash 与 real eval 六例新基线（6/6 PASS，254 turns / 11,229,609 tokens） |
| [`iteration/2026-12-28-real-eval-goal-clarity.md`](iteration/2026-12-28-real-eval-goal-clarity.md) | 2026-12-28 real eval goal 澄清与 PR #60 合并收口：credential-paths PASS、usage-gaps 120 轮复验与 timeout |
| [`iteration/2026-12-28-release-v0.9.0.md`](iteration/2026-12-28-release-v0.9.0.md) | v0.9.0 发布记录：AU-93～AU-124 范围、GitHub Release / tag / merge commit、tarball 校验冒烟与 npm 发布校验 |
| [`iteration/2026-12-29-repomap-lsp-ab2.md`](iteration/2026-12-29-repomap-lsp-ab2.md) | 2026-12-29 model-hub Agnes 切中国站；repo-map / LSP 第二轮真实 A/B：LSP 11 vs 23 turns、首条非空诊断修复，repo-map 3/3 vs 1/3 任务（均保持 opt-in） |
| [`iteration/2026-12-30-release-v0.10.0.md`](iteration/2026-12-30-release-v0.10.0.md) | v0.10.0 发布记录：AU-125～AU-141 范围、GitHub Release / tag / merge commit、tarball 校验冒烟与 npm 发布校验 |
| [`iteration/2026-12-30-real-eval-agnes-flash.md`](iteration/2026-12-30-real-eval-agnes-flash.md) | 2026-12-30 agnes-flash（model-hub）real eval 六例基线：4/6 PASS，失败原因与限制 |
| [`iteration/2026-12-30-repomap-lsp-ab3.md`](iteration/2026-12-30-repomap-lsp-ab3.md) | 2026-12-30 repo-map / LSP 第三轮多采样 A/B：LSP 7/9 vs 3/9、tokens -18.7%；repo-map 合成仓 neutral 9/9 vs 8/9、tokens -26.3%，真实仓 tokens -24.0%；均保持 opt-in |
| [`iteration/2026-12-30-au-144.md`](iteration/2026-12-30-au-144.md) | AU-144 repo-map 默认开启：普通 CLI 与 ACP 默认注入符号摘要，新增 `--no-repo-map`；eval/improve/memory-ab 保持显式 opt-in |
| [`iteration/2026-12-30-au-145.md`](iteration/2026-12-30-au-145.md) | AU-145 LSP diagnostics 默认开启：普通 CLI 与 ACP 默认启用编辑后诊断，新增 `--no-lsp`；缺 server 静默跳过，eval/improve/memory-ab 保持显式 opt-in |
| [`iteration/2026-12-30-au-146.md`](iteration/2026-12-30-au-146.md) | AU-146 `auriga doctor` 报告 TypeScript LSP 可用性：探测 `node_modules/.bin` 与 PATH，缺失为 warn 不失败，说明默认 `--lsp` / `--no-lsp` |
| [`iteration/2026-12-30-au-147.md`](iteration/2026-12-30-au-147.md) | AU-147 `auriga doctor` 校验 `--mcp-config`：不启动 server、不打印 `env`/`headers` 值，报告 server 数量与名称，非法配置 fail 退出 1 |
| [`iteration/2026-12-30-au-148.md`](iteration/2026-12-30-au-148.md) | AU-148 `auriga doctor` 校验 `~/.auriga/settings.json` hooks：合法报告事件/命令数且不打印命令，非法 JSON/结构为 warn 不改变退出码 |
| [`iteration/2026-12-30-au-149.md`](iteration/2026-12-30-au-149.md) | AU-149 `auriga doctor` 校验 `--lsp-config`：非法配置 fail，合法时报告自定义 server 命令 available/missing（不打印 args）与内置 TS 状态 |
| [`iteration/2026-12-30-release-v0.11.0.md`](iteration/2026-12-30-release-v0.11.0.md) | v0.11.0 发布记录：PR #93 / merge `51c6731` / tag `v0.11.0`、GitHub Release 与 npm `@bayjf/auriga@0.11.0`、SHA-256 校验与隔离安装冒烟 |
| [`iteration/2026-12-31-real-eval-recheck.md`](iteration/2026-12-31-real-eval-recheck.md) | 2026-12-31 `agnes-flash` 单例复验（AU-150 done / AU-151 open）：eval 默认仍关闭 repo-map/LSP；`usage-gaps` 2/2 FAIL 但形态漂移，`usage-swallow` 长窗口代码 PASS 证明失败偶发；候选默认提示本地门全绿、待端点恢复 A/B |
| [`iteration/2026-12-31-au-152.md`](iteration/2026-12-31-au-152.md) | AU-152 MCP `2026-07-28` stateless 支持（`2fa309f`）：显式 `protocolVersion` opt-in（默认仍 `2025-06-18`），`server/discover` 双时代探测与回退、`-32022` 互选版本、`_meta` 与 `Mcp-Name` 编码、MRTR（8 轮上限/逐字 `requestState`）、`subscriptions/listen` ack 后原子换流与退避重连 |
| [`iteration/2026-12-31-au-153.md`](iteration/2026-12-31-au-153.md) | AU-153 资源订阅跨进程重启持久化（`ddaf602`）：JSON 文件 store 原子写/并发合并/损坏自愈，key 不含凭证，CLI/ACP 默认开启且恢复于 legacy `resources/subscribe` 与现代 `resourceSubscriptions` filter |
| [`iteration/2026-12-31-au-154.md`](iteration/2026-12-31-au-154.md) | AU-154 执行隔离尾项收口（`75b3b29`）：三档沙箱行为说明成文、`local` 非 OS 文件系统沙箱明确警告、eval 回落报告 `settings.sandboxFallback` 标记 |
| [`iteration/2026-12-31-au-155.md`](iteration/2026-12-31-au-155.md) | AU-155 `Retry-After` 冷却尊重修复（`770a409`）：上限从 60s 提到 10 分钟，修复 `Retry-After: ~298` 时 60s 空撞窗口烧光 6 次尝试（300s `model_call` 失败）的根因 |
| [`iteration/2026-12-31-au-156.md`](iteration/2026-12-31-au-156.md) | AU-156 5xx 短波峰退避窗口翻倍（`f78b210`）：3 次尝试不变，退避 250ms/500ms 调为 500ms/1s（0.75s→1.5s），含 4 次/7s 初版撞超时后收敛的迭代记录 |
| [`iteration/2026-12-31-au-157.md`](iteration/2026-12-31-au-157.md) | AU-157 `usage-gaps` 离线日志取证与截断续跑修复（`e99da24`）：49 轮零修改 `completed` 实为 16.6k 字符规划文撞 `length` 被截断；loop 零工具截断改为 steering 续跑（上限 3 次） |
| [`iteration/2026-12-31-au-158.md`](iteration/2026-12-31-au-158.md) | AU-158 `run_shell` 默认超时引导优化（`dbdb230`）：离线取证发现 PASS 轮 5 次 30s 超时全为 `npx vitest run` 全量测试，超时错误未提示 `timeoutMs` 参数；工具描述写明默认 30s/上限 600s，命中默认超时的报错追加显式 `timeoutMs` 恢复提示并保留部分输出 |
| [`iteration/2026-12-31-au-159.md`](iteration/2026-12-31-au-159.md) | AU-159 非 plan 模式隐藏 `update_plan` schema（`0ddb4b0`）：`Tool.requiresPlanMode` 标记 + loop 按 `getPlanMode()` 动态过滤，保留 registry 防止误调用中止 run，非 plan 每轮少发 864 字节 schema |
| [`iteration/2027-01-01-au151-ab-real-result.md`](iteration/2027-01-01-au151-ab-real-result.md) | 2027-01-01 AU-151 `usage-gaps` 候选默认提示真实 A/B：baseline 126 turns 越界改 `docs/iteration/2026-12-07-usage-gaps.md` FAIL；candidate 20 分钟 timeout（113 次 `model_call`，尾部再遇限速，编辑均在 `allowPaths` 内但未收尾）；两臂未 PASS、候选提示不合并（后于 2027-01-02 关闭） |
| [`iteration/2027-01-02-au151-candidate-only.md`](iteration/2027-01-02-au151-candidate-only.md) | 2027-01-02 AU-151 candidate-only 补跑：116 turns / 478,484ms / 8,717,888 tokens 正常 completed、编辑全在 `allowPaths` 内，但隐藏测试 `tests/kit-adapter.test.ts` 14/15 失败（失败行 `degraded` 应为 false 却设 true）；候选提示拒绝、AU-151 关闭 done |
| [`iteration/2027-01-02-au-160-daily-quota-fast-fail.md`](iteration/2027-01-02-au-160-daily-quota-fast-fail.md) | AU-160 每日额度耗尽 429 快速失败（`c7b8d9b`）：`quota_exhausted` 分类（不重试、可 fallback、maxAttempts 1）、`--eval-retries` 不重试日额度耗尽；保留普通 429 六次/Retry-After 最多 10 分钟；全量 137 文件 / 1484 passed / 3 skipped |
| [`iteration/2027-01-02-au-161-sandbox-preflight.md`](iteration/2027-01-02-au-161-sandbox-preflight.md) | AU-161 显式沙箱请求启动前预检（`c7a49b3`）：缺 `sandbox-exec`/`bwrap` 时 `--backend sandbox`/`--sandbox workspace`/`strict` 在会话或 eval 首次模型调用前退出 2；默认 eval 回落 local 不变；全量 137 文件 / 1485 passed / 3 skipped |
| [`iteration/2027-01-02-au-162-eval-infra-errors.md`](iteration/2027-01-02-au-162-eval-infra-errors.md) | AU-162 eval 基础设施错误独立标记（`ad2f895`）：`terminationReason`/`infraError`/`summary.infraErrors` 区分检查通过与模型/传输/runner 错误，报告与比较输出可读可校验；全量 137 文件 / 1492 passed / 3 skipped（1495 项） |
| [`iteration/2027-01-02-au-163-mcp-sampling.md`](iteration/2027-01-02-au-163-mcp-sampling.md) | AU-163 MCP sampling 内建支持（`e0fd2b3`，opt-in）：`--mcp-sampling` / `AcpOptions.mcpSampling` 开启后声明 `sampling` capability，覆盖 legacy 服务端请求与 2026-07-28 MRTR `inputRequests`；文本-only 校验、拒绝 tools、默认每会话 16 次上限、usage/fallback 审计入日志；全量 138 文件 / 1504 passed / 3 skipped（1507 项） |

## 子目录

| 目录 | 说明 |
|---|---|
| [`decisions/`](decisions/) | 子目录；共 11 个 Markdown 文件 |
| [`design/`](design/) | 子目录；共 18 个 Markdown 文件 |
| [`iteration/`](iteration/) | 子目录；共 121 个 Markdown 文件 |
| [`prd/`](prd/) | 子目录；共 1 个 Markdown 文件 |
| [`references/`](references/) | 子目录；共 1 个 Markdown 文件 |

> 2026-12-03 起新建的稳定文档按 `bayjf/docs/DOC-CONVENTION.md` §4.2 带阅读序号（如 `design/11-host-integration.md`）；存量文档不改名。
