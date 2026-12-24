# 记忆 A/B 评估基线（AU-76 · 2026-12-25）

> 设计依据：`docs/design/14-agent-memory.md` §9。目的不是设硬门槛，而是先建一条
> 基线，用数字回答「记忆注入到底有没有用、有没有副作用」。Anthropic 那组
> 13%→48% / 53%→61% 是 Stainless 语料的内部评估，只能当方向参考，不是 auriga 的
> 验收阈值。
>
> **当前状态（2026-12-25）**：代码、评估集、测试与文档已落地并通过验证门；
> **真实模型基线数字尚未跑出**——本机 model-hub 三个上游当前全部不可用（详见
> §5），未编造任何基线数字。恢复可用模型后用下方命令跑出报告回填 §5 即可。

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
- 验证门：`npm run typecheck`、`npm test`（**106 文件 / 989 项全过**）、`npm run build`
  全绿。本环境 sandbox-exec 测试 8/8 通过（前一会话报告的 2 个 sandbox 失败未复现）。

## 5. 真实模型基线状态与上游阻塞记录

**基线结果：未跑出（模型上游不可用，未伪造数字）。**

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

**2026-12-25 晚补充（中国站直连端点：可用，但免费档限流）：**

owner 提供了中国站直连端点 `https://api.agnes-ai.cn/v1`（`agnes-3.0-flash`），无需代理，
单请求实测 `HTTP 200` 返回 `OK`。据此建了直连配置 `~/.auriga/model.agnes-cn.json`（0600，
不覆盖原 `model.json`，不在 Git 内），`-p --model-config ~/.auriga/model.agnes-cn.json
--no-memory` 冒烟通过（`turns=1`）。

用该端点跑 §2 冒烟命令（`--eval-runs 1`，24 个子进程）实测：前 2 例 `build-command`、
`test-command` 正常（with 侧 PASS、without 侧 FAIL；`build-command` with 侧 `readMemory=2`，
初步印证「记忆有助」）；从第 3 例 `default-branch` 起全部命中免费档速率限制：

```text
429 "您已达到免费用户的 API 速率限制。升级 Agent Plan 即可解锁更高限额，继续不间断使用 API。"
```

限流按分钟恢复（429 后约 1 分钟单请求即回 200），但 A/B 评估连续请求量远超免费档额度，
72 子进程的正式基线无法在免费档跑完。**基线数字仍不可得，不伪造。**

**后续两条路（待 owner 定）**：① 免费档加节流/退避（需给 `--eval-memory-ab` 加请求间隔，
72 子进程 × 每轮若干请求可能耗时数十分钟到数小时）；② 换付费/可用的 OpenAI 兼容端点
（恢复 Ark 订阅或付费 Agnes），再跑 §2 命令回填。

**恢复后回填步骤**：

1. 让上面任一上游可用（或给 `~/.auriga/model.json` 配一个可用的 OpenAI 兼容端点）。
2. 跑 §2 的正式命令（`--eval-runs 3`），把 `--eval-out` 生成的 JSON 摘要与关键对比
   （尤其 `default-branch` 矛盾纠正与 with/without 完成率差）填入本节。
3. 把 `handoff.md` 的 AU-76 行从 `planned` 改为 `done` 并附结果文件与提交。
