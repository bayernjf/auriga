# 15 Agent 成熟度评估：十层打分与投入排序

> 2026-12-08 评估。代码事实取自 `dev` HEAD `8a93524`，与 `14-agent-memory.md` 同一批。
> 只评估、不排期、不改代码。评分口径是「Tier 0 本地自用」，不是商业产品——**5 分不是目标，够用才是**。
> 关联：`architecture.md`、`14-agent-memory.md`、`handoff.md`。

## 1. 结论先行

1. **总分 2.9 / 5**：内核（工具、状态）接近满分，治理（隔离、可观测）和信息面（记忆）是短板。
2. **最大风险不是记忆，是 `run_shell` 没有 OS 隔离**。D0–D3 解决「让不让跑」，解决不了「跑出去怎么办」——D3 一旦被模型误用，删的是你自己的仓库。
3. **最高性价比的三件事**：上下文预算、可观测最小集、记忆索引注入。都不引新依赖，加起来不到两个航班。
4. **两件该排期但别现在做**：OS 沙箱（要先选型）、真实任务 eval（要先攒数据）。
5. **三件明确不做**：向量库、多 agent 编排、自建 UI（Tier 0 没有对应需求）。

## 2. 评分口径

| 分 | 含义 |
|---|---|
| 0 | 缺失 |
| 1 | 雏形：有接口或单点实现，主路径走不通 |
| 2 | 可用：主路径能跑，但没有护栏 |
| 3 | 自洽：有边界、有错误处理、有测试，能长期用 |
| 4 | 有护栏：fail-closed、可观测、可回滚、可复盘 |
| 5 | 真实负载验证：有数据证明它在压力下仍然成立 |

自用场景下，**关键层 3.5 以上就算过关**，非关键层 2 分可以接受。

## 3. 十层打分

| 层 | 分 | 证据（代码 / 文档） | 缺口 |
|---|---|---|---|
| 1 模型接入 | **3.5** | `model/{adapter,kit,openai,config,catalog,mock,usage}.ts`；请求超时、输出前失败重试一次（`openai.ts:185`）、usage 上报、`feature` 标记 | 没有跨 provider 的降级链、没有熔断、没有单次运行成本上限 |
| 2 上下文工程 | **2.5** | `FullReplayAssembler`、`CompressingAssembler` + `ModelSummarizer`、AGENTS.md 32 KB 预算（`context/workspace.ts`）、prompt 版本化 | 没有请求前的 token 预算；没有 repo map；记忆索引未注入（AU-72）；压缩只靠模型总结，无不变式校验 |
| 3 工具与执行 | **4.0** | 注册表 + JSON Schema 契约校验（`tools/contract.ts`）、输出统一截断（ADR-0004）、effect sandwich（intent/settled）、6 个内置工具、MCP 适配、路径守卫、SSRF 与 zip 炸弹防护、hooks 前后置 | 无统一工具超时（只有 `run_shell` 自己 kill）、无并发执行、无逐工具幂等语义 |
| 4 权限与隔离 | **2.0** | DangerLevel D0–D3、声明式 policy（deny-first，`permission/policy.ts`）、交互式 asker、ACP 审批、hooks deny | **没有 OS 沙箱**——`policy.ts` 自己写明「it is not a sandbox」；Skill 脚本不执行 |
| 5 状态与恢复 | **4.0** | `FileEventLog` JSONL、原子 rotation、compaction 事件、resume + 未 settle effect 重建、`~/.auriga/sessions/<cwdKey>/` | 只快照日志不快照工作区；不支持跨机器续跑 |
| 6 信息面（知识库/记忆/事实源） | **1.5** | `read_memory` + Dream（JSONL）、`search_files`/`read_file` 当知识库 | 记忆从不进上下文、无类型/状态/去重；无 zeus MemoryPort 客户端；三者边界未落代码 |
| 7 规划与编排 | **2.0** | `maxTurns`、steering 队列、重复签名 loop detector（阈值 3）、ACP 会话 | 没有任务分解/计划器、没有子 agent、没有 DAG；Tier 0 也不需要 |
| 8 评估与改进 | **3.5** | `eval/` 子进程运行器、6 个 eval 集共 30 例、副作用断言、多次采样、`--improve` 六步闭环、prompt/strategy 版本化与回滚、预算硬停 | eval 全部是种子化迷你工作区（seeded file + hidden test），不是真实仓快照；没有跨时间回归曲线 |
| 9 可观测与运维 | **2.0** | 结构化事件、`model_call` 诊断（耗时/字节/成败）、usage 上报、`doctor`、`update`、`--verbose`/`--json` | 没有指标聚合与导出、没有 trace 查看器、成本只能逐次看，没有趋势 |
| 10 界面与协议 | **3.5** | CLI + 行式 TUI（theme/markdown/diff/tool-card）、ACP server、hooks、JSON/stream 输出、`auth login` | 无 IDE 扩展（不必要）；ACP Registry 未登记 |

简单平均：**2.85 → 2.9 / 5**。

## 4. 三个短板详解

### 4.1 隔离（4 层，2.0 分）

这是唯一一个「出事不可逆」的短板。现在的防线是三层：policy 规则、危险等级、人审 asker。三层都只回答「允不允许这个调用」，不回答「调用之后它能碰到什么」。

`run_shell` 声明 D3，默认阈值 D1 下会被拒——这是有效的。但一旦用户为了干活加 `--danger-level 3`（真实冒烟里就这么干过），模型拿到的就是完整 shell。自用场景下这不是合规问题，是**误删自己的工作区**的问题。

Tier 0 的最小可行隔离不必上容器：macOS 上 `sandbox-exec` 给 `run_shell` 套一个「可写 cwd、只读系统、禁网」的 profile，就挡掉八成事故。成本一天以内。

### 4.2 上下文预算（2 层，2.5 分）

现在只有 `maxOutputTokens`（单次输出）和 AGENTS.md 的 32 KB 预算，没有「这次请求总共能塞多少」的账。压缩是事后触发：消息数超过 `--compress` 才摘要。

成熟做法是事前算账：`system + tools schema + messages + 待注入记忆` 先估 token，超了先砍低优先级内容，再考虑摘要。这块和 AU-72 的索引注入是同一件事的两面——**不先做预算，注入记忆就是给一个没有刻度的杯子加水**。

### 4.3 可观测（9 层，2.0 分）

单次运行的信息是够的（事件日志能完整复盘），缺的是「跨运行看趋势」：这周花了多少 token、哪类任务 turns 最多、`read_memory` 被调了几次、哪个工具失败率最高。

最小可行版不需要 Prometheus：`auriga stats` 扫 `~/.auriga/sessions` 出汇总（运行数、turns 分布、token 总量、工具失败率、记忆命中次数），一个命令、一个文件。

## 5. 投入排序（影响 × 成本）

| 优先级 | 事项 | 影响 | 成本 | 说明 |
|---|---|---|---|---|
| **P0** | 上下文预算 | 高 | 低 | 请求前 token 估算 + 超限前置裁剪；是记忆注入的前置 |
| **P0** | 可观测最小集 | 中 | 低 | `auriga stats` 汇总 sessions；不做指标系统 |
| **P0** | 记忆索引注入（AU-72） | 中 | 低 | 已有设计稿，一个航班 |
| **P1** | `run_shell` 最小隔离 | 高 | 中 | macOS `sandbox-exec` profile：可写 cwd、禁网、只读系统 |
| **P1** | 真实任务 eval | 高 | 中 | 用历史 bug 复现集替代种子集；先从本仓 10 个真实修复攒起 |
| **P2** | 记忆写边界 / Dream 2.0（AU-73/74） | 中 | 中 | 等 P0 索引跑一周，看有没有人用再定 |
| **P2** | 版本快照与回滚（AU-75） | 低 | 低 | 跟着 Dream 2.0 一起做才有意义 |
| **—** | 向量库、多 agent、自建 UI | — | — | 不做，见 §6 |

排序依据不是分数高低，是「影响 ÷ 成本」。隔离分最低但成本中，所以排 P1；记忆分也低但已经在做，顺势排 P0。

## 6. 明确不做

- **向量库 / embedding**：代码仓里 grep 比语义检索准，且永远和代码同步。ADR-0007 已否决，不翻案。
- **多 agent 编排**：Tier 0 是单人单机，没有并发任务；steering 队列已经覆盖「边跑边改」。
- **自建 UI**：CLI + ACP 够用；做 Web UI 是把时间花在展示上而不是能力上。
- **自建知识库**：`search_files` + `read_file` 就是最好的代码知识库。

## 7. 和 14 号稿的关系

记忆只是第 6 层的一部分（另两部分是知识库和事实源）。14 号稿解决的是「记忆从 0 到 1」，这份评估解决的是「十层里先投哪」——**记忆是 P0 之一，但不是唯一，也不是最危险的那个**。

## 8. 变更记录

- 2026-12-08：首版。基于 `dev` HEAD `8a93524` 的代码扫描与 `evals/` 实测。
