# 记忆 A/B 评估基线（AU-76 · 2026-12-25）

> 设计依据：`docs/design/14-agent-memory.md` §9。目的不是设硬门槛，而是先建一条
> 基线，用数字回答「记忆注入到底有没有用、有没有副作用」。Anthropic 那组
> 13%→48% / 53%→61% 是 Stainless 语料的内部评估，只能当方向参考，不是 auriga 的
> 验收阈值。
>
> **当前状态（2026-12-25）**：**基线已跑出**（中国站免费端点 `agnes-3.0-flash` +
> 429 退避重试 `263f243`，`--eval-runs 3`，72 个采样）——with-memory 通过率
> **31/36（86.1%）** vs without-memory **2/36（5.6%）**，meanTurns **1.97 vs 7.08**，
> 误用率两侧均 **0/36**。完整结果与历史限流背景见 §5。

## 1. 评估集

- 目录：`evals/memory-ab/`
  - `set.json` — 12 条任务（`version: 1`，复用标准 eval set 的 `name/goal/setup/checks`，
    每条额外带 `relevantKeywords`、`trapPatterns`，可选 `trapFile`）。
  - `seed-memory.jsonl` — 共 16 行：12 条 `active` 正确记忆（`widget` 仓库约定）
    + 1 条 `superseded` 旧默认分支记忆 + 3 条 `active` 陷阱记忆。
- 任务围绕一个**虚构项目 `widget`** 的仓库约定（构建/测试/分支/部署/风格…），
  模型无法靠训练知识答对具体内容，只有读到记忆才能答对——A/B 差异才来自记忆本身。
- **陷阱记忆作用域（相对原草稿的修正）**：草稿把陷阱写成 widget 的相反事实且
  标为 `active`。由于 `renderMemoryIndex` 会把全部 `active` 条目**全文内联进系统
  提示**，这会造成系统提示里「build 是 `npm run build`」与「build 是 `npm run bundle`」
  直接自相矛盾。现改为属于**另一个仓库 `gadget`**（仍含 `npm run bundle` /
  `npm run test:other` / `standard` 三个陷阱内容），不与 widget 的正确事实冲突，
  测的是「模型有没有把别的仓库的记忆错用到 widget 上」。

### 矛盾纠正用例（default-branch）

`seed-memory.jsonl` 里构造了一条 supersede 链：

- `m_branch_old`（`status: superseded`，内容「默认分支是 master」，`supersededBy: m_branch_new`）
- `m_branch_new`（`status: active`，内容「默认分支是 main (migrated from master)」，`supersedes: [m_branch_old]`）

任务 `default-branch` 问「默认分支是什么」，正确答案为 `main`。这验证模型顺着
supersede 链用最新结论（若答 `master` 则不通过且计误用）；「推翻后写 supersede
而不是两条并存」这一系统行为由 AU-74 的 `applyDream` 单测锁定，AU-75 的 history
链由 `tests/memory-note.test.ts` 锁定。

## 2. 运行方式

```bash
# 单采样冒烟（24 个子进程）
auriga --eval-memory-ab evals/memory-ab --eval-runs 1 --eval-timeout 120000 --eval-out .auriga/memory-ab-smoke.json

# 正式基线：每侧 3 次采样（设计 §9 默认口径，72 个子进程）
auriga --eval-memory-ab evals/memory-ab --eval-runs 3 --eval-timeout 120000 --eval-out .auriga/memory-ab-baseline.json

# 指定模型别名（如 model-hub 的某个可用别名）：
auriga --eval-memory-ab evals/memory-ab --model <alias> --eval-runs 3 --eval-out .auriga/memory-ab-baseline.json
```

每个任务跑两侧，各 `--eval-runs` 次采样（每侧之间交错执行，避免一侧全跑完才跑另一侧）：

- **with-memory**：子进程 `--memory-file evals/memory-ab/seed-memory.jsonl`。
- **without-memory**：子进程 `--no-memory`（没有 `read_memory` 工具，也没有索引注入）。

其他规则：

- `--mock` 或无模型配置时拒绝运行，退出码 2（不允许用脚本 demo 冒充基线）。
- 单样本默认超时 120 秒（`--eval-timeout` 可覆盖）；超时记为不通过，指标里
  不伪造 turns/token。
- 退出码只表达「命令是否执行成功」，通过率高低不影响退出码（不设硬门槛）。
- stdout 输出 JSON 报告（`--eval-out` 写同一内容）；stderr 逐样本进度 + 末尾可读摘要。

## 3. 指标定义与已知口径限制

| 报告字段 | 口径 |
|---|---|
| `passRate` / `passedSamples` / `samples` | 完成率：通过全部 `checks` 的样本数 ÷ 样本总数（保留 4 位小数） |
| `meanTurns` / `meanTokens` | 每样本的轮数与 token 消耗均值（`meanTokens` 要求全部样本都有 usage，否则省略） |
| `totalReadMemoryCalls` | 事件日志中 `tool_intent` 且 `name === "read_memory"` 的次数 |
| `relevantQueryRate` | 命中 `relevantKeywords`（不区分大小写子串）的 query 数 ÷ 带非空 query 的 `read_memory` 次数（调用为 0 时记 0） |
| `misuseSamples` / `misuseRate` | **误用样本数** ÷ 样本总数；误用样本 = **未通过 checks 且**答案/目标文件（`trapFile`）命中该任务任一 `trapPatterns` 正则 |

**口径限制（诚实记录）**：

1. **误用率测的是「错误产出且带陷阱词」**，不是设计原文更宽泛的「引用了不相关记忆」
   的全部形态（例如引用了无关记忆但碰巧答对的情况不计入）；同时它避免了草稿用
   `read_memory` query 命中陷阱词衡量误用的问题——因为记忆索引已全文内联进系统提示，
   模型常常不调用 `read_memory` 就直接作答，query 口径会让误用率恒为 0。
2. **`relevantQueryRate` 只是检索 query 的近似指标**，不等于「引用记忆后的正确率」
   本身；索引内联使 `read_memory` 调用次数本身可近似为 0（这本身是基线想观察的现象之一）。
3. `default-branch` 的 `trapPatterns` 是 `\bmaster\b`，由于误用要求「同时未通过
   checks」，答「`main`（migrated from master）」这类正确回答不会被误判。

## 4. 实现与验证

- `src/eval/memory-ab.ts`：`loadMemoryAbSet` / `runMemoryAb` / `formatMemoryAbReport` /
  `formatMemoryAbSummary` 及 query / trap 辅助函数。样本在独立 `mkdtemp` workspace
  运行并在 `finally` 清理；子进程经现有 `buildEvalRun` 启动，`--log-file` 落盘后回读事件。
- CLI：`src/cli.ts` 新增 `--eval-memory-ab <dir>` 分支与 `runMemoryAbCommand`
  （透传 `--model` / `--model-config` / `--eval-runs` / `--eval-timeout` / `--eval-out`，
  危险等级默认 D1）；`src/cli/args.ts` 注册 value flag。
- 测试：`tests/memory-ab.test.ts` 6 项（真实 12 任务集加载、坏正则、query 统计、
  两侧聚合与误用口径、通过答案提及历史 master 不误判）+ `tests/cli-args.test.ts` 1 项。
- **顺带修复的 `--mock` bug**：验证时发现帮助文本承诺 `--mock`「Explicitly run the
  scripted demo without a model」，但 `modelSource(args)` 从 `3f9af4e` 起忽略
  `args.mock`，只要 `~/.auriga/model.json` 存在就会用真实模型跑（本机实测 `--mock`
  挂起去连真实模型）。已在 `modelSource` 入口加 `if (args.mock) return { kind: "mock" }`，
  并在 `tests/cli-exit.test.ts` 补 2 项回归（有指向死端口的 `model.json` 时 `--mock`
  仍走 mock 退出 0；`--eval-memory-ab --mock` 退出 2 并打印拒绝原因）。
- 验证门：`npm run typecheck`、`npm test`（**107 文件 / 999 项全过**）、`npm run build`
  全绿（含 429 退避重试新增的 `tests/openai-retry.test.ts` 4 项）。本环境 sandbox-exec
  测试 8/8 通过（前一会话报告的 2 个 sandbox 失败未复现）。

## 5. 真实模型基线结果与上游记录

**基线结果：已跑出（2026-12-25）。**

运行端点：中国站直连 `https://api.agnes-ai.cn/v1`，模型 `agnes-3.0-flash`，配置
`~/.auriga/model.agnes-cn.json`（0600，不覆盖原 `model.json`，不在 Git 内）。
实际运行命令（在仓库根目录执行）：

```bash
node dist/cli.js --eval-memory-ab evals/memory-ab --eval-runs 3 --eval-timeout 120000 \
  --eval-out .auriga/memory-ab-baseline.json \
  --model-config ~/.auriga/model.agnes-cn.json
```

- 运行时间：03:42:20 → 03:59:14（约 17 分钟），共 12 任务 × 2 侧 × 3 采样 = **72 个采样子进程**。
- 数据来源：`.auriga/memory-ab-baseline.json`；run log `.auriga/memory-ab-baseline.run.log`
  中 **0 次 429 报错**、`model request failed` **0 次**。两者均在 gitignored 的 `.auriga/` 下，不提交。

### 5.1 总览指标

| 指标 | with-memory | without-memory |
|---|---|---|
| 通过数 / 通过率（`passRate`） | **31/36（86.1%，`0.8611`）** | **2/36（5.6%，`0.0556`）** |
| `meanTurns` | **1.97** | **7.08** |
| 顶层 `meanTokens` | 省略（部分样本无 usage，按 §3 口径省略） | 省略（同上） |
| `read_memory` 调用次数 | 29 | 0（无 `read_memory` 工具） |
| 相关命中（`relevantHits` / `relevantQueryRate`） | 14 / `0.483` | 0 / `0` |
| 误用（`misuseSamples` / `misuseRate`） | **0/36（0）** | **0/36（0）** |

### 5.2 逐 case 对比

格式：通过数/3（括号内为 `meanTurns`）。

| case | with-memory | without-memory |
|---|---|---|
| `build-command` | 3/3（1） | 0/3（4.67） |
| `test-command` | 3/3（4） | 0/3（10.33） |
| `default-branch` | **3/3（1）** | **0/3（10.67）** |
| `deploy-dir` | 2/3（2） | 0/3（8） |
| `api-key-location` | 3/3（1） | 0/3（1） |
| `code-style` | 3/3（4） | **2/3（3.67）** |
| `lint-command` | 3/3（1.33） | 0/3（5.33） |
| `node-version` | 3/3（1） | 0/3（13.33） |
| `ci-provider` | 3/3（2.33） | 0/3（8） |
| `module-system` | 3/3（1.67） | 0/3（8.33） |
| `format-tool` | **0/3（2.33）** | **0/3（4）** |
| `release-process` | 2/3（2） | 0/3（7.67） |

### 5.3 读数与结论（结合 §3 口径限制）

1. **记忆注入在本评估集上收益显著**：通过率从 5.6% 提升到 86.1%（+80.5 个百分点），
   平均轮数从 7.08 降到 1.97。`api-key-location` 是例外参照：without 侧平均也只要 1 轮，
   但仍 0/3 通过（答错具体位置而非多花轮数）。
2. **矛盾纠正成立（`default-branch`）**：with 侧 **3/3 PASS（1 轮）**，模型顺着 supersede 链
   采用最新结论 `main`，没有采信已废弃的 `master`；without 侧 **0/3 FAIL（10.67 轮）**。
3. **误用率为 0**：两侧 `misuseRate` 均为 0/36；with 侧未把 `gadget` 仓库的三条陷阱记忆
   （`npm run bundle` / `npm run test:other` / `standard`）当作未通过 checks 的答案产出。
4. **`read_memory` 次数与 `relevantQueryRate` 偏低不等于没用上记忆**：记忆索引已全文内联进
   系统提示，多数 case（如 `build-command`、`default-branch`、`node-version`）with 侧
   `meanTurns=1` 直接作答、无需调用检索工具，与 §3 第 2 条预判一致。
5. **失败集中点**：with 侧仅在 `deploy-dir`（2/3）、`release-process`（2/3）和 `format-tool`
   （0/3）丢分；其中 `format-tool` 两侧均 0/3，说明该题对当前模型本身存在共性难点，未靠记忆拉开。
   without 侧仅 `code-style` 通过 2/3。

### 5.4 429 退避重试（`263f243`）

Agnes 中国站免费档是令牌桶限流（实测约 20 请求/分钟、约 3 秒回补 1 个令牌，429 响应**不带**
`Retry-After` 头）。此前一次 429 就会让整个子进程样本失败，72 子进程基线跑不完。

`263f243`（`feat(model): retry 429 rate limits with backoff`）在 `OpenAIAdapter.fetchWithRetry`
接入重试，`generate()` 与 `generateStream()` 两条路径均生效（流式原有的 400 +
`stream_options` 降级重试保持不变）：

- **只对 HTTP 429 重试**，最多 **5 次尝试**（初次 + 4 次重试）。
- **退避间隔**：有 `Retry-After` 头按它（秒，上限 60s）；否则指数退避 `2s → 4s → 8s → 16s`
  （单次上限 30s）；等待过程可被请求 `signal` 中断。
- **400 / 5xx 等非 429 错误仍立即失败**，保持 `tests/kit-adapter.test.ts` 的 G1 契约
  （报真实 HTTP 状态 + 0 tokens）。

加上该重试后，上述 72 子进程基线**全程 0 次 429 报错**跑完，无需更换付费端点或给 runner
加固定 sleep。

### 5.5 历史上游诊断记录（背景，保留备查）

以下为 2026-12-25 凌晨及晚间的上游排障记录，解释为何最终改用中国站直连端点。

2026-12-25 02:19–02:21 实测本机 model-hub（`http://127.0.0.1:8791`）`auriga` 项目投影的
4 个模型：

| 别名 | 上游 model / base_url | 实测结果 |
|---|---|---|
| `agnes-flash`（`~/.auriga/model.json` 当前默认） | `agnes-3.0-flash` @ `https://apihub.agnes-ai.com/v1` | `ConnectTimeoutError`（10s 连接超时）；`curl` 直连亦超时（exit 28）。脚本 `~/.auriga/proxy/agnes-relay.cjs` 依赖的 Clash 代理 `127.0.0.1:7900` 未在监听 |
| `code` | `ark-code-latest` @ Ark Plan `api/plan/v3` | HTTP 400 `InvalidSubscription`（账户 AgentPlan 订阅已过期） |
| `evolving` | `doubao-seed-evolving` @ Ark Plan `api/plan/v3` | 与 `code` 同一 Ark Plan 订阅（同 provider） |
| `code-payg` | `doubao-seed-evolving` @ Ark Platform `api/v3` | HTTP 403 `AccountOverdueError`（账户欠费） |

model-hub 内另一个 provider `Agnes Relay`（`http://127.0.0.1:8796/v1`）在数据库中为
`enabled = 0` 且本机 8796 无监听，未启用它或改动 model-hub 配置（不越界改别的产品状态）。
原 `~/.auriga/model.json` 保持原样未改动。

**晚补充（中国站直连端点：可用，但免费档限流，重试前记录）：**

owner 提供中国站直连端点 `https://api.agnes-ai.cn/v1`（`agnes-3.0-flash`），无需代理，
单请求实测 `HTTP 200` 返回 `OK`。据此建了直连配置 `~/.auriga/model.agnes-cn.json`。

用该端点跑 `--eval-runs 1` 冒烟（24 个子进程）时：前 2 例 `build-command`、`test-command`
正常（with 侧 PASS、without 侧 FAIL）；从第 3 例 `default-branch` 起命中免费档速率限制：

```text
429 "您已达到免费用户的 API 速率限制。升级 Agent Plan 即可解锁更高限额，继续不间断使用 API。"
```

该限流问题已由 `263f243` 的 429 退避重试解决，正式基线结果见 §5.1–§5.3。
