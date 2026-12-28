# 18. Agent 能力迭代计划（2026-12-25 起）

> 状态：completed（2026-12-25：排期任务 AU-83～AU-92 全部完成并汇总进 v0.8.0 GitHub Release，npm 待 token；AU-59 按 owner 决定后置。真实 eval 复测现状见 `docs/iteration/2026-12-25-real-eval-v080.md`）
> 最后核对：2026-12-25
> 事实源：本文档 / `handoff.md` 待办登记 / `docs/references/borrowed-design-points.md`

## 1. 目标

本计划承接 `0.4.0` 发布后的能力迭代。目标不是继续增加工具数量，而是把 Auriga 从“完整的 agent loop”推进到“可靠、可理解、可恢复、可审计的 coding agent”，并为严格 RSI 提供真实证据。

`1.0` 前的六道能力门：

1. **执行安全**：命令超时、取消、输出和沙箱语义可信。
2. **代码理解**：能主动建立仓库结构上下文，并获得即时诊断。
3. **任务控制**：复杂任务有计划、有检查点、可恢复。
4. **能力复用**：Skill 不只是说明书，而是可执行、可分发的能力包。
5. **证据闭环**：真实任务 eval、trace、跨版本回归可重复。
6. **生态接入**：模型、MCP、执行后端可扩展，但不吞并 Zeus / agent-ops 的职责。

## 2. 参考口径

本计划只采用已深读并记录的能力事实，不把上游后续新增功能当成既有事实。

| 参考 agent | 本计划采用的能力 |
|---|---|
| Aider | repo map、编辑后自动验证/反思 |
| Gemini CLI | 轮数护栏、快照/恢复、会话与 hooks |
| Pi | 树状会话、动态工具集、Skill/扩展包、统一 provider 抽象 |
| Codex | 沙箱策略、审批语义、结构化执行约束 |
| DeepSeek Harness | session-log 驱动、inbox/turn/step、压缩与轮转 |
| Agnes | LSP、持久 goal、trace/ledger 完整性、命令沙箱 |
| Hermes | Skill 包、会话搜索、执行后端、模型重试策略 |
| OpenCode | 只读 plan agent、按工具权限、provider 生态、格式化/LSP 接入 |

参考文档：

- `bayjf/docs/tier0/Tier0-auriga-M0-参考研究-2026-11-30.md`
- `bayjf/docs/tier0/Tier0-auriga-参考项目清单-2026-11-30.md`
- `docs/references/borrowed-design-points.md`

## 3. 当前事实与缺口

截至 `0.4.0`：

- 已有：agent loop、6 个内置工具、session log、resume、压缩/轮转、ACP、MCP（stdio + Streamable HTTP + legacy SSE，tools/resources/prompts，协议版本协商 AU-110 / AU-122 / AU-124 / AU-125 含断线重连、`Last-Event-ID` 续传、服务端 `retry:` 退避、随机抖动与 `notify()` 排队）、hooks（Stop block 重入 / ACP SessionStart 去重 / ACP `transcript_path` 绑定，AU-123 / AU-124）、D0–D3 权限门、macOS/Linux opt-in 沙箱、记忆 P0–P4、eval/多次采样/噪声判据、`--improve`、stats、429 退避重试。
- 已验证：typecheck + 107 测试文件 / 999 项测试 + build 全绿；`0.4.0` GitHub 与 npm 双渠道发布完成。
- 主要缺口：
  - `run_shell` 只终止直接子进程，输出无界；eval 默认无超时。
  - Linux 请求 `--sandbox workspace` 时提示后无隔离直通，语义不一致。
  - `--improve` 的 `20 runs / 50 turns / 5 min` 预算写死，真实仓库用例可能跑不完。
  - `evals/real/` 六例已完成三向验证，但尚未跑真实模型基线。
  - 没有 repo map、LSP、显式计划/检查点、会话 fork/搜索、trace CLI。
  - Skill 只加载 `SKILL.md`，没有脚本/资源/热重载/分发生命周期。
  - 模型请求只对 429 做有界重试，没有统一超时/断流/5xx/fallback 策略。
  - 执行层直接绑定本机进程，没有 Local/Sandbox/SSH/Container 后端抽象。

## 4. 优先级原则

优先级按四道门排序，不按“功能热度”排序：

1. **G1 正确性与安全门**：先消除会挂死、留孤儿进程、静默失去隔离的问题。
2. **G2 RSI 证据门**：真实 eval 和预算必须先可用，否则自优化可能在不可信的尺子上运行。
3. **G3 Coding 核心价值门**：计划、repo map、LSP 直接提升真实仓库任务成功率。
4. **G4 生态扩展门**：Skill、会话、模型和执行后端在核心闭环稳定后扩展。

| 优先级 | 含义 | 进入条件 |
|---|---|---|
| P0 | 阻断可靠使用或严格 RSI | 下一个开发航班必须先做 |
| P1 | 显著提升 coding agent 核心能力 | P0 完成后连续推进 |
| P2 | 复用、体验和生态增强 | 有明确使用场景或 P1 稳定后做 |
| P3 | 条件触发 | 出现真实需求再立项 |

## 5. 任务总表与排序

| 顺序 | ID | 任务 | 优先级 | 建议版本 | 依赖 | 核心验收 |
|---|---|---|---|---|---|---|
| 1 | AU-83 | 执行可靠性与沙箱语义加固 | P0 | 0.5.0 | 无 | 杀进程树、输出限额、默认超时、Linux fail-closed |
| 2 | AU-92 | 真实 eval 正式基线与 `--improve` 可配置预算 | P0 | 0.5.0 | AU-83 | 六例真实模型基线；预算可配；真实用例能跑完 |
| 3 | AU-87 | `auriga trace` 与持续回归 | P1 | 0.5.0 | AU-83、AU-92 | 单会话因果链；跨版本指标趋势；日志可校验 |
| 4 | AU-84 | Plan mode 与 checkpoint | P1 | 0.6.0 | AU-83 | 只读计划、人审、分步状态、中断恢复 |
| 5 | AU-85 | Repo map 上下文装配 | P1 | 0.6.0 | AU-79 | 符号抽取、相关性排序、预算内注入、不破坏旧装配器 |
| 6 | AU-86 | 编辑后 LSP diagnostics | P1 | 0.6.0 | AU-71、AU-83 | 多语言最小客户端；编辑后即时诊断；失败不阻塞编辑 |
| 7 | AU-88 | Skill 2.0 能力包 | P2 | 0.7.0 | AU-83 | scripts/resources、显式调用、热重载、权限门不绕过 |
| 8 | AU-90 | 模型请求韧性与 fallback | P2 | 0.7.0 | AU-83 | 超时/断流/5xx 有界策略；fallback 可审计 |
| 9 | AU-89 | 会话 fork / search / verify | P2 | 0.7.0 | AU-87 | 任意历史点 fork；全文搜索；完整性校验 |
| 10 | AU-91 | 执行后端抽象 | P2 | 0.8.0 | AU-83 | Local/Sandbox/SSH/Container 统一接口与清理语义 |

> P0 两项必须先于任何“自优化策略改动”。P1 三项建议作为一个完整 coding 能力航班，避免只上 repo map 不见效果。

## 6. 分任务设计

### AU-83 执行可靠性与沙箱语义加固（P0）

**问题**：当前超时/取消只处理直接子进程，stdout/stderr 无界累积；`--sandbox workspace` 在非 macOS 上会静默失去隔离。

**范围**：

- `run_shell` 启动独立进程组，超时/取消时终止整棵进程树。
- stdout/stderr 使用有界缓冲，超限保留头尾并明确标记 truncated。
- eval 子进程提供默认 timeout，避免无限挂起。
- `--sandbox workspace` 在不支持平台 fail-closed；只有显式 `off` 才无隔离执行。
- 统一退出码、signal、timeout、output-truncated 的结果结构。

**验收**：

- 后台子进程在父命令超时后被清理，无残留。
- 大量输出不会撑爆内存，工具结果有稳定上限。
- Linux 请求 workspace sandbox 明确失败，不再无隔离直通。
- 新增回归测试覆盖超时、取消、输出上限、平台降级。

### AU-92 真实 eval 正式基线与 `--improve` 预算（P0）

**问题**：真实仓库 eval 已有六例和三向验证，但未跑真实模型；`--improve` 的 5 分钟总预算无法覆盖真实仓库用例。

**范围**：

- 新增 `--improve-budget-runs`、`--improve-budget-turns`、`--improve-budget-time`。
- 增加总 token 上限与开始前预算预检；预算不足时在模型调用前退出。
- 真实 eval 六例跑正式基线，保存 settings、逐例 trace、usage、耗时和失败分类。
- `--improve --eval-repo` 使用同一预算口径，避免基线侧先耗尽预算。

**验收**：

- 六例真实模型基线可复现，报告落盘。
- 真实仓库用例不会在开始后因 5 分钟默认值必然失败。
- 预算耗尽时停止干净，不产生半套报告或误判 better。
- 基线、候选两侧使用相同预算与采样口径。

### AU-87 `auriga trace` 与持续回归（P1）

**范围**：

- `auriga trace <session>` 输出模型调用、工具 intent/settle、权限、验证、失败原因的时间线。
- `auriga trace --json` 供 Zeus/分析工具消费。
- 会话日志增加可选哈希链；`auriga sessions verify` 检测截断/篡改。
- 建立固定回归集与历史报告索引，比较通过率、turns、tokens、耗时。

**验收**：

- 能从一次失败任务直接定位到首个偏离事件，不用手工翻 JSONL。
- 日志被截断/修改时 verify 能指出位置。
- 同一版本重复跑回归能区分代码回归与模型噪声。

### AU-84 Plan mode 与 checkpoint（P1）

**范围**：

- 只读 `/plan`：允许读取和搜索，不允许写文件/执行有副作用命令。
- 结构化计划：目标、步骤、风险、验证命令、允许修改路径。
- 人审后进入执行；每步记录 pending/running/done/blocked。
- checkpoint 保存工作区与计划状态；restore 只写临时目录，不静默覆盖用户文件。

**验收**：

- plan 模式无法写文件或运行修改性命令。
- 中断后可从已完成步骤恢复，不重复执行已 settle 的副作用。
- checkpoint 恢复前展示差异，破坏性覆盖需要显式确认。

### AU-85 Repo map 上下文装配（P1）

**范围**：

- 在 `src/context/` 增加 repo map assembler，不修改 loop 内核。
- 使用 tree-sitter 或等价解析器抽取符号，按当前文件/查询相关性排序。
- 受 token 预算约束；大仓库只注入 top-N，并明确省略数量。
- 与 AGENTS.md、memory index、历史压缩按固定顺序合成。

**验收**：

- 中大型仓库能显著减少“先 search 再 read”的轮数。
- 无解析器/语法错误时回退到现有上下文，不 fail。
- 预算内输出稳定，不把全仓符号硬塞进 prompt。

### AU-86 编辑后 LSP diagnostics（P1）

**范围**：

- 最小 LSP 客户端：initialize、didOpen/didChange、publishDiagnostics、shutdown。
- TypeScript 先行，其他语言按配置启用；server 缺失时跳过。
- `write_file` / `edit_file` 后将诊断作为事件回喂模型。
- LSP 启动、请求、退出都有超时与清理。

**验收**：

- 类型错误在下一轮模型请求前可见。
- LSP 崩溃/超时不阻断文件编辑和主 loop。
- 只读取工作区内资源，不扩大文件权限。

### AU-88 Skill 2.0 能力包（P2）

**范围**：

- 支持 `scripts/`、`references/`、`assets/` 路径解析。
- `/skill:name` 显式调用、热重载、同名优先级和错误隔离。
- Skill 元数据增加版本、来源、权限声明。
- Skill 脚本必须走统一 executor、审批和沙箱，不得绕过权限门。

**验收**：

- Skill 可执行脚本并引用资源，加载失败不影响其他 Skill。
- 未授权脚本无法绕过 D0–D3 权限门。
- 旧 `SKILL.md` 保持兼容。

### AU-90 模型请求韧性与 fallback（P2）

**范围**：

- 统一请求策略：连接超时、读超时、断流、408、429、5xx 的分类与有界重试。
- 保留现有 429 行为，400 等确定性错误不重试。
- 可选 fallback 模型链；每次切换记录原因、usage 和最终使用模型。
- 流式请求中断时明确失败，不把半截输出当成功。

**验收**：

- 临时 5xx/断流可恢复，确定性 400 仍快速失败。
- fallback 不隐藏原始错误，成本可审计。
- 重试不会造成工具副作用重复执行。

### AU-89 会话 fork / search / verify（P2）

**范围**：

- 从任意历史事件创建新会话分支，不修改原日志。
- `auriga sessions search` 支持关键词、项目、时间、失败类型。
- 会话树展示父子关系与当前分支。
- 与 AU-87 的 verify 共用日志完整性能力。

**验收**：

- fork 后原会话字节不变。
- 搜索能定位消息、工具错误和权限拒绝。
- 分支恢复不会重复执行已 settle effect。

### AU-91 执行后端抽象（P2）

**范围**：

- 定义 `ExecutionBackend`：exec、cancel、stat/read/write、cleanup、capabilities。
- 先实现 LocalBackend 与现有 SandboxBackend，再按需增加 SSH/Container。
- Zeus 只负责任务编排，Auriga 只暴露执行能力和审计事件。

**验收**：

- 内置工具不直接依赖本机 `spawn`，可切换后端。
- 超时、取消、输出限制、工作区边界在后端层统一保证。
- 非本机后端不默认继承宿主密钥和文件权限。

## 7. 版本航班

### 0.5.0：可靠执行与 RSI 实用化

- AU-83 执行可靠性
- AU-92 真实 eval + 可配置预算
- AU-87 trace + 持续回归

发布门：P0 全过；真实 eval 有基线；`--improve` 能在真实仓库用例上完整跑完一次。

### 0.6.0：复杂 coding agent

- AU-84 Plan mode + checkpoint
- AU-85 Repo map
- AU-86 LSP diagnostics

发布门：计划模式权限测试通过；repo map/LSP 有真实任务 A/B 证据；无现有 eval 回归。

### 0.7.0：能力复用与会话

- AU-88 Skill 2.0
- AU-90 模型韧性
- AU-89 会话 fork/search/verify

发布门：旧 Skill/旧会话兼容；fallback 可审计；会话 verify 通过。

### 0.8.0：执行后端

- AU-91 Local/Sandbox/SSH/Container backend
- 按真实接入需求再启用对应后端

发布门：后端能力声明准确；不静默降级；清理与审计语义一致。

## 8. 明确不做

- 不在 Auriga 内建多 agent 树、任务编排、公司级控制面；归 Zeus / agent-ops。
- 不做 Web UI / 团队 OS；保持 CLI + ACP 定位。
- 不为了“高级”引入向量库；先看记忆失败 trace 和检索指标。
- 不一次性支持几十个 provider；先做稳 OpenAI 兼容端和 fallback。
- 不提前做工具并行；当前串行更可控。
- ACP Registry、Multica、Orca 正式登记继续按 AU-59 由 owner 决定。

## 9. 开发与验证纪律

- 每个 AU 任务独立原子提交，英文 Conventional Commit。
- 代码改动至少过 `npm run typecheck && npm test && npm run build`。
- 涉及交互、会话、协议或工具生命周期的改动补相应集成/端到端测试。
- 涉及 RSI 的任务必须附真实 eval 证据，不能只报单测通过。
- 每完成一个工作单元立即更新 `handoff.md`；过程记录写 `docs/iteration/YYYY-MM-DD-*.md`。
- 素材按用户约定同步到 `materials/zh` 与 `materials/en`（不追踪）。
