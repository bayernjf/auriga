# 16 核心加固方案：六个改动的详细设计

> 2026-12-08。承接 `15-agent-maturity.md` §5 的投入排序，把六项展开到可开工的粒度。只设计，不改代码。
> 代码锚点：`dev` HEAD `8a93524`；行号会漂，以函数名为准。
> 编号 R1–R6（robustness），避开宿主接入那套 H1–H6，防止混读。

## 1. 范围与顺序

| 编号 | 事项 | 优先级 | 航班 | 依赖 |
|---|---|---|---|---|
| R1 | 请求前 token 预算 | P0 | A | 无 |
| R2 | `auriga stats` 汇总 | P0 | A | 无 |
| R4 | 记忆索引 + 写边界 | P0/P1 | B | R1（要用它的量尺） |
| R3 | `run_shell` 最小隔离 | P1 | C | 无 |
| R5 | 真实任务 eval | P1 | D | 无（靠攒数据） |
| R6 | 工作区快照 | P2 | 暂不做 | — |

排序理由：R1 是一切注入的前置（没有刻度就没法加水）；R2 让后面所有改动有数据可看；R4 是已经设计好的顺势项；R3 风险最高但改动面小；R5 是数据工作，放最后。

## 2. R1 请求前 token 预算

### 2.1 现状

`loop.ts` 的 `driveLoop` 里，每轮先 `messages = assembler.build(session, tools)`，随后只算了 `requestBytes`（JSON 字节数）用于诊断，没有任何 token 判断就发给模型。`maxOutputTokens` 只管输出长度，AGENTS.md 有 32 KB 预算（`context/workspace.ts` 的 `AGENTS_MD_LIMIT`），但**整次请求的总量无人管**。

后果：长会话要么靠 `--compress` 事后救，要么直接撞窗口报错，错误信息里只有字节数，没有"还差多少"。

### 2.2 设计

新增 `src/context/budget.ts`，纯函数 + 一个会话内的校准器。

**估算**：

```ts
estimateTokens(text: string): number
// ASCII 连续段按 4 字符/token，非 ASCII（中文/emoji）按 1.5 字符/token
estimateRequest(messages: Message[], tools: Tool[]): number
// 逐条估 content + JSON 结构开销（每条 +8 token），工具 schema 单独估一次
```

**校准**：每次模型返回后，用 `model.lastUsage.promptTokens` 与估算值比，维护 EWMA 系数（初值 1.0，权重 0.3）。真实会话往往比朴素估算偏大 10–25%，校准后能把误差压到 15% 以内。系数只存在会话内，不进日志正文，但写进 `budget` 事件便于复盘。

**预算公式**：

```
available = contextWindow − maxOutputTokens − safetyMargin(2048)
```

窗口来源优先级：`--context-window <n>` > 模型目录给的 `contextWindowTokens`（`modelCatalog` 已有）> 关闭并 stderr 提示一次。

**裁剪阶梯**（必须保持 `tool_call` 与 `tool` 结果配对，否则严格网关会拒绝）：

1. **工具结果瘦身**：把最旧的 tool 消息压成「前 2k 字符 + 尾 1k 字符 + `[trimmed N chars]`」。
2. **整轮丢弃**：从最旧的 assistant + 对应 tool 消息成组删，不拆半组。
3. **主动压缩**：走 `CompressingAssembler` 的摘要路径，把老的一半交给 `ModelSummarizer`。
4. **fail-closed**：仍超预算就不发请求，以 `reason: "error"` 终止，错误里写清估算值、窗口、可用额度。

阶梯 1–2 是纯本地操作，不花 token；阶梯 3 花一次摘要调用的钱；阶梯 4 保证不发出注定失败的请求。

**日志**：`log/events.ts` 新增

```ts
| { type: "budget"; estimated: number; actual?: number; available: number; action: "none" | "trim-tools" | "drop-turns" | "compress" | "abort"; droppedMessages: number; droppedChars: number }
```

`actual` 在响应回来后补写一条，用于校准复盘。

**CLI**：`--context-window <n>` 覆盖窗口；`--no-budget` 关闭（默认开，但窗口未知时等同关闭）。

### 2.3 改动文件

| 文件 | 变更 |
|---|---|
| `src/context/budget.ts` | 新增：估算、校准器、裁剪阶梯 |
| `src/loop/loop.ts` | 在 `build` 之后、`generate` 之前插入预算检查；终止路径复用现有 `terminate` |
| `src/log/events.ts` | 新增 `budget` 事件 |
| `src/cli/args.ts` / `src/cli.ts` | 新增两个 flag 与 help 文本 |
| `src/host/runtime.ts` | 把 `contextWindowTokens` 传进 assembler/loop |
| `tests/budget.test.ts` | 新增 |

### 2.4 验收

- 取 10 个真实会话的首轮请求，估算与 `promptTokens` 的中位误差 ≤ 15%。
- 构造 20 万字符的合成会话，裁剪后估算 ≤ available，且不存在孤儿 tool 消息（单测断言配对完整性）。
- 窗口未知时行为与今天逐字节一致。
- 四级阶梯与 fail-closed 各有一条单测。

## 3. R2 `auriga stats` 汇总

### 3.1 现状

`SessionStore.listAll()` 能列出所有工作区的会话（`~/.auriga/sessions/<cwdKey>/<id>.jsonl`），事件日志可 replay。但没有跨会话聚合，成本、失败率、记忆命中都只能逐次看。

### 3.2 设计

新增子命令（`args.ts` 的 `Subcommand` 联合类型加 `"stats"`，与 `doctor`/`auth`/`update` 同级）：

```
auriga stats [--since 7d] [--json] [--cwd <dir>]
```

默认扫全部工作区；`--cwd` 只统计当前目录对应的 key。

指标：

| 组 | 指标 |
|---|---|
| 运行 | 会话数、终止原因分布（completed / max_turns / error / aborted / loop_detected） |
| 轮次 | turns 的 p50 / p90 / max |
| 成本 | prompt / completion / cached tokens 总量，单次运行均值 |
| 工具 | 调用次数 Top 10、失败率（`tool_error` + `tool_settled.ok=false`） |
| 记忆 | `read_memory` 调用次数（R4 之后再加命中率） |
| 错误 | Top 5 错误文本（截断到 80 字符） |

实现分两层：`src/stats/aggregate.ts` 是纯函数（输入事件数组，输出 `StatsReport`），`src/cli/stats.ts` 负责扫目录、流式读文件、格式化。**逐行 parse，不 replay**，单个 10 MB 日志也不会吃内存。

输出：固定宽度表 + 一行总计；`--json` 输出 `{version: 1, ...}`，schema 稳定，便于以后接图表。

### 3.3 验收

- 用本机 68 个真实会话跑通，不报错。
- 手算三个数对得上：会话数、`usage` 事件里 promptTokens 总和、`termination` 事件数。
- 空目录输出一行「no sessions」，退出码 0。
- `--json` 有快照测试。

## 4. R3 `run_shell` 最小隔离

### 4.1 现状

`src/tools/builtin/run-shell.ts` 直接 `spawn(command, {shell: true, cwd})`，30 秒超时。`permission/policy.ts` 开篇就写明「it is not a sandbox」——规则能拒绝调用，拦不住已经跑起来的进程。

### 4.2 设计

新增 `src/tools/sandbox.ts`，把「怎么包一层」收敛到一个模块：

```ts
sandboxAvailable(): boolean
wrapShellCommand(command: string, opts: { cwd: string; allowNetwork: boolean }): { file: string; args: string[] }
```

macOS 用 `/usr/bin/sandbox-exec -p <profile> /bin/sh -c <command>`。profile 草稿：

```scheme
(version 1)
(allow default)
(deny network*)
(deny file-write*)
(allow file-write*
  (subpath "<cwd>")
  (subpath "/private/tmp")
  (subpath "/tmp")
  (subpath "<home>/.auriga"))
```

两个注意点，开工时必须先验证：

1. SBPL 是**后写规则优先**，所以 `deny` 在前、`allow` 在后。若实测相反，顺序要调换——这条不能凭记忆，写一个最小用例当场试。
2. `sandbox-exec` 已被 Apple 标记 deprecated，但 macOS 26 上仍可用。封装在单模块里，将来换容器或 `landlock` 只改这一个文件。

**默认值**：本版默认 `off`，用 `--sandbox workspace` 显式开启；狗粮一周没踩坑再翻默认。理由：直接默认开会让 `npm install`、`git fetch` 这类需要网络的命令突然失败，属于"惊喜"，不适合作为第一版行为。

配套 flag：`--sandbox workspace|off`、`--sandbox-network`（放行网络）。

非 macOS：直通执行，stderr 提示一次「sandbox not available on this platform」。

### 4.3 验收

- `rm -rf ~/Documents` 被拒，文件还在（用临时目录模拟，不真删）。
- `touch ./x`、`git status`、`npm test` 在 `--sandbox workspace` 下通过。
- `curl` 默认失败；加 `--sandbox-network` 通过。
- `--sandbox off` 与今天行为逐字节一致（快照对比 stdout/stderr）。
- 拒绝时原样把 `sandbox-exec` 的 stderr 回给模型，错误可诊断。

## 5. R4 记忆索引与写边界

具体设计见 `14-agent-memory.md` §4–§7，这里只补实施细节和与 R1 的接口。

**索引**：

```ts
renderMemoryIndex(entries: readonly SemanticMemory[], opts?: { maxLines?: number; maxBytes?: number }): string
```

- 只收 `status === "active"`；空数组返回 `""`（注入 0 字节）。
- 默认 120 行 / 8 KB；超限按 `user > feedback > project > reference > technique` 裁，末尾留一行计数。
- 注入点在 `host/runtime.ts` 的 `composeSystemPrompt`，顺序 `base → AGENTS.md → memory index → appended`。

**写边界**：

- `ToolContext` 加可选 `sessionId`，在 `driveLoop` 里构造 ctx 时注入（`reconcilePending` 的 ctx 用空串）。
- `memory_note` 工具：D1，`{content, type}`，只写 `status: "unverified"`，`provenance = { sessionId, turn }`。
- `read_memory` 扩展 `type / status / id / history`，默认只返回 `active`。

**与 R1 的接口**：索引注入前先跑一次预算估算，保证「注入后首轮请求增量 ≤ 2k tokens」；超了就先裁索引，不裁对话。

### 验收

沿用 14 号稿 §11 的 P0/P1 验收，另加一条：同一会话下，开/关记忆索引的首轮 `estimatedTokens` 差值 ≤ 2048。

## 6. R5 真实任务 eval

### 6.1 现状

`evals/` 六个集共 30 例（baseline 10、auriga 6、hard 5、auriga-hard 4、scale 3、ambiguous 2），每例都是「种子化迷你工作区 + 隐藏测试」——文件是当场写进去的，不是真实仓库快照。能验证能力，验证不了「在真实仓里能不能干活」。

### 6.2 设计

新增 `evals/real/<case>/case.json`：

```json
{
  "baseCommit": "75f3853^",
  "goal": "…用当时的原始描述…",
  "testFile": "tests/zip.test.ts",
  "timeoutSec": 180,
  "allowPaths": ["src/tools/zip.ts"]
}
```

runner 扩展：`--eval-set real` 时用 `git worktree add --detach <tmp> <baseCommit>` 建只读快照，跑完 `git worktree remove`。判分两条：

1. 指定测试文件 exit 0；
2. `git diff --stat` 的改动文件落在 `allowPaths` 内——防止模型改测试骗过判分。

首批 6 例，全部取自本仓真实修复：

| case | baseCommit | 主题 |
|---|---|---|
| zip-bound | `75f3853^` | zip 解压边界 |
| redirect-credential | `e895acc^` | 重定向跟随与凭证路径拒绝 |
| usage-swallow | `66016c9^` | usage 上报吞错 |
| package-model-kit | `06c284e^` | 打包缺 model-kit |
| usage-gaps | `808f764^` | usage 四个上报缺口 |
| usage-drain | `13e4c4d^` | 退出前排空队列 |

### 6.3 验收

关键不是「能跑通」，是**能区分**：

- 6 例在当前 HEAD 全部通过（它们都已修复）。
- 同一批用例在各自 `baseCommit` 上全部失败（证明用例真的测到了那个 bug）。
- 单例 < 3 分钟，6 例串行 < 15 分钟。
- worktree 清理干净，`git worktree list` 不留残留。

## 7. R6 工作区快照（建议后置）

列进来是因为它常被当成"必备"，但算一下账不划算：

- 收益低：事件日志已经记录了每次写入的工具与参数，"改了什么"可复盘；真正缺的是"文件内容回滚"，而这件事 `git` 本来就做得更好。
- 成本高：大仓打 tar 慢，排除规则（node_modules/.git/dist）永远不全。

如果将来真要做，最小形态：`auriga checkpoint` 手动触发，git 仓用 `git stash create` 存 tree hash；非 git 用 tar 排除 `node_modules/.git/dist`；restore **只解到临时目录**，绝不原地覆盖。

**结论：先不做。** 等真出现"跑挂了想回滚工作区"的实际需求再说。

## 8. 排期

| 航班 | 内容 | 估时 | 出口条件 |
|---|---|---|---|
| A | R1 + R2 | 1–2 天 | 预算单测全绿；68 个真实会话 stats 跑通 |
| B | R4 记忆 P0/P1 | 2 天 | 索引注入 + `memory_note`；首轮增量 ≤ 2k |
| C | R3 沙箱（opt-in） | 1 天 + 一周狗粮 | 四条验收全过；狗粮期无阻断 |
| D | R5 真实 eval 6 例 | 2 天 + 攒数据 | 6 例在当前 HEAD 全过、在 baseCommit 全败 |

R1 和 R2 互不依赖，可以同航班并行；R4 必须等 R1（不然量不出索引增量）。

## 9. 测试矩阵

| 模块 | 单测 | 集成 | 手工 |
|---|---|---|---|
| budget | 估算误差、四级阶梯、配对完整性、fail-closed | 真模型长会话跑一轮 | 构造超长会话观察 `budget` 事件 |
| stats | 聚合纯函数、空目录、损坏行容错 | 68 个真实会话 | `--since` / `--json` 目测 |
| sandbox | profile 生成、非 macOS 直通 | `rm` / `touch` / `curl` 三组 | 真跑 `npm test` |
| memory | 索引渲染、裁剪、注入顺序 | 开关对比首轮 token | 手写一条记忆看是否被引用 |
| real eval | worktree 创建/清理、判分 | 6 例全跑 | 回退 baseCommit 验证会失败 |

## 10. 改动文件清单

| 文件 | 类型 | 归属 |
|---|---|---|
| `src/context/budget.ts` | 新增 | R1 |
| `src/loop/loop.ts` | 修改 | R1 / R4 |
| `src/log/events.ts` | 修改 | R1 |
| `src/cli/args.ts` / `src/cli.ts` | 修改 | R1 / R2 / R3 |
| `src/host/runtime.ts` | 修改 | R1 / R4 |
| `src/stats/aggregate.ts`、`src/cli/stats.ts` | 新增 | R2 |
| `src/tools/sandbox.ts`、`src/tools/builtin/run-shell.ts` | 新增/修改 | R3 |
| `src/memory/index-render.ts`、`note.ts`、`dedupe.ts` | 新增 | R4 |
| `src/memory/{types,semantic-store,read-memory}.ts` | 修改 | R4 |
| `src/eval/{load,runner}.ts`、`evals/real/` | 修改/新增 | R5 |
| `tests/*.test.ts` | 新增 | 全部 |

## 11. 与现有文档的关系

- `15-agent-maturity.md`：本方案是它 §5 的展开。
- `14-agent-memory.md`：R4 的详细设计在上游，本文只补接口。
- `ADR-0004`：工具输出 8k 截断仍然有效，R1 的阶梯 1 是它的会话级补充，不替代。
- `architecture.md` §2.7：R3 是权限分级之外的进程隔离，两层不合并。

## 12. 变更记录

- 2026-12-08：首版。六项展开到文件级与验收级。
