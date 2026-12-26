# 17 续作落地方案：收口小修与核心加固（S0–S3）

> 状态：active
> 最后核对：2026-12-24
> 事实源：本文档；上游设计 `14-agent-memory.md`、`15-agent-maturity.md`、`16-core-hardening-plan.md`
> 代码基线：`dev` HEAD `675814b`（`main` `3d35e4d`，树一致）。`npm run typecheck` 通过，`npm test` 98 文件 / 910 项通过。

## 1. 背景与范围

2026-12-24 对 `dev` 的复核发现四件事：`v0.2.2` 之后积了 26 个未发布提交（`git rev-list --count v0.2.2..origin/dev`）；第二轮架构评审留下的 6 条缺陷仍在；16 号方案的 R1/R2/R3/R5 尚未开工（无 `src/context/budget.ts`、`src/stats/`、`src/tools/sandbox.ts`、`evals/real/`）；记忆 P0（AU-72）已落码但 P1（AU-73）仍 planned。本方案把这四块按「先收口、再加固」排成四个批次，逐项给出文件级改动与验收，作为后续审计依据。

| 批次 | 内容 | 任务登记 |
|---|---|---|
| S0 | 收口小修（6 条已确认缺陷）+ 死代码文档标注 | AU-78 |
| S1 | R1 请求前 token 预算（含 ACP 接线）+ R2 `auriga stats` | AU-79 / AU-80 |
| S2 | 记忆 P1：写边界、`memory_note`、去重、`read_memory` 扩展、ADR-0010 | AU-73（原 planned） |
| S3 | R3 `run_shell` 最小隔离 + R5 真实任务 eval（6 例） | AU-81 / AU-82 |
| 收口 | CHANGELOG、版本升 `0.3.0`、文档更新、PR/tag/发布 | AU-78 evidence |

不在本轮：R6 工作区快照（16 号结论「先不做」）、AU-59（Registry / Multica / Orca，owner 后置）、R4 的 P2–P4（AU-74～76）、剩余远期项（i18n、遥测、插件分发、repo map 等）。

## 2. S0 收口小修（AU-78）

### 2.1 CLI 续接会话的轮数补偿

**缺陷**：`driveLoop` 的 `turns` 从事件日志里的 `assistant` 事件恢复（`src/loop/loop.ts:144`），CLI 续接（`--resume`、`--continue`、`--resume --log-file`）直接把 `config.maxTurns` 传进去（`src/cli.ts:1310`），不补偿已用轮数。续接一个已用 ≥50 轮的会话会立刻 `max_turns` 终止。ACP 侧已有补偿（`src/host/acp/server.ts:272`）。

**改法**：`src/cli.ts` 在 `deps.log` 确定之后、进入 loop 之前，若本次是续接（`args.resume || args.resumeId !== undefined || args.continueLast`），计算 `turnsBefore = deps.log.events.filter(e => e.type === "assistant").length`，把 `config.maxTurns` 设为 `turnsBefore + config.maxTurns`，语义与 ACP 一致：`--max-turns` 是本次运行的预算。

**验收**：新增 CLI 冒烟：预置 50 条 `assistant` 事件后 `--resume <uuid> --max-turns 2 --mock` 能完成一轮并退出 0；未修正时该用例在首轮后 `max_turns`。

### 2.2 ACP 退出前排空 usage 上报

**缺陷**：`runAcpCommand` 在 `src/cli.ts:1225` 返回，不在 `main()` 的 `try/finally`（`:1520`）里，`finally` 中的 `flushHubUsage()`（`:1525`）对 ACP 永不执行；kit 的 usage 上报是 fire-and-forget，最后几条在进程退出时可能丢。

**改法**：`runAcpCommand` 用 `try { await connection.closed; } finally { await flushHubUsage(); }` 包住；`flushHubUsage` 从 `src/model/kit.ts` 导入不变。

**验收**：ACP 冒烟（进程内或子进程）在假 hub 下跑完一轮 prompt 后退出，假 hub 收到 `/pub/v1/usage` 请求数 ≥1。

### 2.3 ACP 透传 `--compress`

**缺陷**：`runAcpCommand` 构造 `serveAcp` 选项时没有 `compress`，ACP 会话永远拿不到 `--compress`。

**改法**：`AcpOptions` 增加 `compress?: number`；`sessionRuntime` 传入 `buildRuntime` 的 `compress`；CLI 在 `args.compress !== undefined` 时传给 `serveAcp`。

**验收**：ACP 测试断言 `compress` 选项生效（超阈值时 assembler 走压缩路径，或至少断言选项传递到 runtime；用 mock 断言调用次数即可）。

### 2.4 `resolveWithinCwd` 的符号链接逃逸

**缺陷**：`src/tools/path.ts` 只做词法 `relative()` 判断（外加 AU 之后新增的凭据路径拒绝），不解析符号链接。cwd 内指向外部的目录/文件符号链接可让 `read_file`/`write_file`/`edit_file`/`read_dir`/`search_files` 越界。

**改法**：在 `src/tools/path.ts` 增加真实路径校验：
- 用 `realpathSync` 解析 `cwd`（失败时退回词法 cwd）。
- 对目标路径逐级向上找存在的祖先并 `realpathSync`，拼回不存在的尾部，得到 `realAbs`。
- `relative(realCwd, realAbs)` 不得以 `..` 开头或为绝对路径；`credentialPathReason(realAbs)` 同样检查。
- 返回值仍是原 `abs`（保持工具调用方路径显示），拒绝时返回 `null`。

**验收**：新增测试：在临时 cwd 内建 `link -> outside` 与 `file-link -> outside/secret`；`resolveWithinCwd` 对两者返回 `null`；`write_file` / `read_file` 经链接失败；cwd 内指向 cwd 内的符号链接仍可用。

### 2.5 `CompressingAssembler` 的摘要 usage 入账

**缺陷**：`--compress` 的 `ModelSummarizer` 走同一 adapter 的 `generate()`，会产生真实 token，但不写 `usage` 事件也不进 `Termination.usage`。阈值仍按消息条数是 `--compress <n>` 的显式契约（文档已写「after n messages」）；token 维度的预算由 R1 提供，不再改 `--compress` 的语义。

**改法**：
- `ContextAssembler` 增加可选 `takeUsage?(): TokenUsage | undefined`；`Summarizer` 增加可选 `readonly lastUsage?: TokenUsage`；`ModelSummarizer` 以 getter 暴露 `model.lastUsage`。
- `CompressingAssembler.build()` 摘要后记录 `summarizer.lastUsage` 为 pending usage；`takeUsage()` 取走并清零（取走即清，避免重复记账）。
- `driveLoop` 在 `assembler.build()` 之后调用 `takeUsage?.()`，有值就写 `usage` 事件并累加 `usageTotal`。

**验收**：单测：调用 summarize 的 assembler 在 build 后 `takeUsage()` 返回一次 usage、第二次返回 undefined；loop 记录到多出的一条 `usage` 事件。

### 2.6 死代码与未接线扩展点：文档标注

`compactLog` / `FileEventLog.rotate`（`src/log/event-log.ts`、`src/log/file-event-log.ts`）与插件 `Hook` 的 `registerHook`（`src/plugin/host.ts`）没有生产调用者/贡献者。本轮不强行接线（接 `rotate` 会改日志回放语义，接插件 hook 需要真实贡献者），在 `docs/design/architecture.md` 的扩展点/事件日志章节标注「已预留、暂无生产调用者」，并在本文档 §2.6 留档，防止后续读者被双轨误导。

## 3. S1a R1 请求前 token 预算（AU-79）

按 16 号 §2 实现，并补三处代码事实修正/扩展：

1. **输出预留**：16 号公式写 `contextWindow − maxOutputTokens − 2048`。本仓 `SessionConfig.maxOutputTokens` 实际是工具输出截断上限（默认 8000 tokens 量级），与「模型输出预留」数值同量级；直接沿用 `config.maxOutputTokens` 作为预留，不新造参数。
2. **ACP 接线**：`AcpOptions` 已有 `contextWindowTokens`；`sessionRuntime` 传入 `buildRuntime`，并将 `--compress` 一并透传（§2.3）。`session/prompt` 的 `config` 覆盖只改 `maxTurns`，预算配置沿 `runtime.config` 传递。
3. **窗口来源**：`--context-window <n>` > `resolved.contextWindowTokens`（model config / hub model 配置）> 关闭（非 mock 且未显式 `--no-budget` 时在 stderr 提示一次）。

### 3.1 新增 `src/context/budget.ts`

```ts
estimateTokens(text: string): number          // ASCII 4 字符/token，非 ASCII 1.5 字符/token，向上取整
estimateRequest(messages: Message[], tools: Tool[]): number  // 每条 +8 + content + toolCalls JSON；tools schema 单独估
estimateTools(tools: Tool[]): number          // loop 可缓存一次
availableTokens(contextWindow: number, outputReserve: number, safetyMargin = 2048): number
class BudgetCalibrator { factor=1; observe(estimated, actual); adjust(estimated): number } // EWMA 0.3
type BudgetAction = "none" | "trim-tools" | "drop-turns" | "compress" | "abort";
async function applyBudget(input): Promise<BudgetDecision>
```

裁剪阶梯（保持 `tool_call` 与 `tool` 结果配对，按「消息组」切分：带 `toolCalls` 的 assistant 与其后的 tool 结果为一组；system 消息不参与丢弃）：

1. `trim-tools`：从最旧的 `role: "tool"` 消息起逐条压成「头 2000 字符 + 尾 1000 字符 + `[trimmed N chars]`」，每压一条重估，直到进预算。
2. `drop-turns`：从最旧的可丢弃组（非 system、非最后一组）整组删，直到进预算。
3. `compress`：若提供 `summarizer`，把可丢弃组的前一半交给 `ModelSummarizer`，替换为一条 system 摘要（`[budget summary of N earlier message(s)]`）；摘要 usage 写 `usage` 事件并入 `usageTotal`。
4. `abort`：仍超预算则不请求模型，`terminate({ reason: "error", lastOutput: "context budget exceeded: estimated X > available Y (window Z, reserve R, margin M)" })`。

**实现注记（2026-12-24）**：`drop-turns` 至少保留 2 个非 system 消息组（不只留最后一组），否则单测里 `compress` 阶梯不可达；`--eval` 子进程暂未透传 `--context-window`。

### 3.2 事件与接线

- `src/log/events.ts` 新增：
  `{ type: "budget"; estimated: number; actual?: number; available: number; action: BudgetAction; droppedMessages: number; droppedChars: number; factor?: number }`
- `EventLog.replayMessages` 忽略 `budget`；`hostEventFor` 返回 undefined；`updateFor` 不映射。
- `driveLoop` 在 `assembler.build()` 后、`generate` 前调用 `applyBudget`（仅当 `config.contextWindowTokens` 存在）；请求返回后若 `model.lastUsage.promptTokens` 存在，调用 `calibrator.observe()` 并追加一条带 `actual` 的 `budget` 事件（action 沿用本条、dropped 为 0）。
- `SessionConfig` 增加可选 `contextWindowTokens?: number`；`RuntimeOptions`/`buildRuntime` 透传；CLI `main` 计算窗口并传入；`--no-budget` 时不传（行为与今天逐字节一致）。
- CLI 新增 `--context-window <n>`（正整数）、`--no-budget`；`helpText()` 同步。

### 3.3 验收

- `estimateTokens` / `estimateRequest` 单测；EWMA 校准单测。
- 20 万字符合成会话：四级阶梯依次命中、最终估算 ≤ available、无孤儿 tool 消息（单测断言 tool_call id 配对完整）。
- 窗口未知：`--no-budget` 或未配置窗口时，loop 不发 `budget` 事件，行为与今天一致。
- fail-closed：构造无法裁剪到预算的会话（极小窗口），终止原因 `error`、事件日志有 `budget(action:"abort")`。
- ACP：配置 `contextWindowTokens` 后同样写入 `budget` 事件（用 `createAcpApp` 测试）。

## 4. S1b R2 `auriga stats`（AU-80）

按 16 号 §3 实现：

- `src/stats/aggregate.ts`：纯聚合核心。输入事件流（或每会话累加器），输出 `StatsReport { version: 1, sessions, terminationEvents, terminations: Record<reason, count>, turns: {p50,p90,max}, tokens: {promptTokens, completionTokens, cachedTokens, totalTokens, avgPerRun}, tools: [{name,calls,failures,failureRate}], readMemoryCalls, errors: [{text,count}], badLines }`。
  - `tool_intent` 计调用数；失败 = `tool_error` + `tool_settled{ok:false}`；工具 Top 10 按调用数降序。
  - `read_memory` 调用数从 `tool_intent` 的 `call.name` 统计。
  - 错误 Top 5：`tool_error.error` 与 `model_call{ok:false}.error`，截断到 80 字符，按次数降序。
  - turns 取 `termination.term.turns` 的 p50 / p90（最近秩法）/ max；无 termination 时回退到 assistant 事件数。
- `src/cli/stats.ts`：扫 `~/.auriga/sessions/<cwdKey>/*.jsonl`（`--cwd` 只扫对应 key 目录），逐行 `readline` + `JSON.parse`，坏行计入 `badLines` 跳过，不 replay；`--since <7d|24h|30m|YYYY-MM-DD>` 按文件 mtime 过滤（日期按本地零点）；输出固定宽度表 + 一行总计；`--json` 输出稳定 schema（`version: 1`）。
- CLI：`Subcommand` 加 `"stats"`，`SUBCOMMANDS`/`VALUE_FLAGS`/help 同步；`stats` 在模型解析之前处理（无需模型）；空目录输出 `no sessions` 退出 0；`--since` 非法退出 2。

**验收**：单测（聚合、p50/p90、错误截断、坏行容错、空目录、`--json` 快照）；用本机真实会话目录跑通并人工核对会话数 / `usage` promptTokens 总和 / `termination` 事件数。

## 5. S2 记忆 P1（AU-73）

按 14 号稿 §5.2、§6、§11 P1 实现：

### 5.1 会话坐标注入

- `ToolContext` 增加可选 `sessionId?: string`、`turn?: number`（以及 S3 的 `sandbox?`）。
- `driveLoop` 构造 ctx 时带 `sessionId`；每次工具执行前把 `ctx.turn = turns` 更新为当前轮次。`resumeAgentLoop` 的 `reconcilePending` 使用不带 sessionId 的 ctx（遗留 intent 的 `memory_note` 会因缺 provenance 拒绝）。
- CLI `main`：`deps.sessionId` 不再只在 `hostHooks` 存在时设置，有 sessionId 就传；ACP `session/prompt` 传 `sessionId: session.id`。

### 5.2 `src/memory/dedupe.ts`

- `exactMatch(store, content)`：`hashContent` 相同且现有条目 `status` 为 `active` 或 `unverified` → 返回该条。
- `similarity(a, b)`：英文按词（`[a-z0-9]+`）、CJK 按 2-gram 组成 token 集，Jaccard；`>= 0.8` 且 hash 不同 → 近似重复。
- `isNearDuplicate(store, content)` 返回近似匹配条目。

### 5.3 `src/memory/note.ts`：`memory_note` 工具

- 名称 `memory_note`，`dangerLevel: 1`，`inputSchema`：`{ content: string, type?: MemoryType }`。
- 校验：`content` 非空字符串；`type` 缺省 `technique`，给了必须是 `MEMORY_TYPES` 之一；`ctx.sessionId` 缺失直接失败（`"memory_note needs a session provenance (sessionId missing)"`）。
- 流程：归一化 content → 精确重复返回 `ok: true, output: "already-known: [<id>] ..."`（不落盘）；近似重复 → status `disputed` 追加并提示 `similar to [<id>] — marked disputed for review`；否则 status `unverified` 追加。
- 条目：id `randomUUID()`、type、content（normalize）、status、hash、`provenance: { sessionId, turn? }`、`source: "session:<sessionId>"`、`createdAt`。**绝不写 `active`**。
- 注册进 `makeMemoryPlugin`（与 `read_memory` 同路径）；插件版本 0.2.0。

### 5.4 `read_memory` 扩展

- 入参：`{ query?, type?, status?, id?, limit?, history? }`。
- `status` 默认 `"active"`；支持 `"all"` 与五个状态值；`type` 过滤；`id` 精确取；`history: true` 沿 `supersedes` / `supersededBy` 链返回全部版本及 `updatedAt`。
- `limit` 正整数，默认 20。
- 保持旧调用兼容（`searchMemories(store, query, limit, status)` 签名不变；新增 `queryMemories(store, opts)`）。

### 5.5 ADR-0010

新建 `docs/decisions/ADR-0010-memory-write-trust.md`：写入分信任等级——会话内 `memory_note` 只能写 `unverified`；Dream 经人工 `y/N` 后写 `active`；工具输出/网页内容不得直接进 `active`；近似重复降为 `disputed`；与 ADR-0007「Dream 唯一写者」的关系（改写为「Dream 是 active 的唯一写者」）。

### 5.6 验收

- 无 sessionId 调用 `memory_note` 失败；
- 同 hash 二次写入返回 already-known 且文件只多一行；
- 近似重复写入为 `disputed`；
- `memory_note` 写入的条目 `status !== "active"`，不进 `renderMemoryIndex`；
- `read_memory` 按 type/status/id/history 查询单测。

## 6. S3a R3 `run_shell` 最小隔离（AU-81）

按 16 号 §4 实现：

- 新增 `src/tools/sandbox.ts`：
  - `sandboxAvailable()`：`process.platform === "darwin"` 且 `/usr/bin/sandbox-exec` 存在。
  - `buildSandboxProfile({ cwd, allowNetwork, home? })`：生成 SBPL 文本；`(allow default)` → 可选 `(deny network*)` → `(deny file-write*)` → `(allow file-write* (subpath "<cwd>") (subpath "/private/tmp") (subpath "/tmp") (subpath "<home>/.auriga"))`；路径转义 `\` 与 `"`。SBPL 后写优先，若实测相反则调换（实现时现场验证）。
  - `wrapShellCommand(command, { cwd, allowNetwork })`：返回 `{ file: "/usr/bin/sandbox-exec", args: ["-p", profile, "/bin/sh", "-c", command] }`。
  - `noteSandboxUnavailable()`：非 macOS 直通时只在 stderr 提示一次。
- `run-shell.ts`：`ctx.sandbox?.mode === "workspace"` 且 `sandboxAvailable()` → 用包装命令启动；不可用 → 直通并 `noteSandboxUnavailable()`。`--sandbox off` 与今日逐字节一致。
- `ToolContext` 增加可选 `sandbox?: { mode: "workspace"; allowNetwork: boolean }`；`SessionConfig`/`RuntimeOptions` 增加 `sandbox?`；`driveLoop` 把 `config.sandbox` 放进 ctx。
- CLI：`--sandbox <off|workspace>`（默认 off）、`--sandbox-network`；非法值 usageError；help 同步。不做 ACP 默认开启（ACP 默认保持 D0 且不配沙箱）。

**实现注记（2026-12-24）**：实测 SBPL 规则顺序确为后写生效；但子路径匹配内核看到的真实路径，macOS 的 `/var/folders` 必须 `realpathSync` 成 `/private/var/folders`，否则 cwd 内的写入也会被拒。`buildSandboxProfile` 因此对可写目录统一 canonicalize 并去重（`/tmp` 与 `/private/tmp` 合并为一条）。

**验收**：
- profile 快照 / 转义单测；非 macOS 直通单测。
- macOS 实施用例：临时 cwd + 外部文件，`touch <cwd>/x` 通过；`rm -f <外部文件>` 失败且文件仍在；`curl`/`node fetch` 到本地 HTTP 服务默认失败，加 `allowNetwork` 通过；错误 stderr 原样回给模型（通过 run_shell 返回的 error/output）。

## 7. S3b R5 真实任务 eval（AU-82）

按 16 号 §6 实现，并记录与原设计的一处收窄：`e895acc` 同时含重定向与凭证路径两个独立修复，一个 case 只配一个 `testFile`，本批取 `tests/tool-path.test.ts`，case 名 `credential-paths`，`allowPaths` 覆盖 `src/tools/path.ts` 与 `src/tools/builtin/read-file.ts`；`tests/tool-http-fetch.test.ts` 留待后续。

### 7.1 数据与加载

- `evals/real/<case>/case.json`：`{ name, goal, baseCommit, testFile, timeoutSec, allowPaths }`；`src/eval/real.ts` 的 `loadRealEvalSet(dir, repoPath)` 校验字段与安全相对路径、`git rev-parse --verify <baseCommit>^{commit}`、`testFile` 在 repo 工作树存在；按目录名排序。
- 首批 6 例：

| case | baseCommit | testFile | allowPaths | 主题 |
|---|---|---|---|---|
| `zip-bomb-bound` | `75f3853^` | `tests/zip-guards.test.ts` | `src/tools/zip.ts` | zip 解压边界 |
| `credential-paths` | `e895acc^` | `tests/tool-path.test.ts` | `src/tools/path.ts`, `src/tools/builtin/read-file.ts`, `src/tools/builtin/write-file.ts` | 凭证路径拒绝 |
| `usage-swallow` | `66016c9^` | `tests/cli-usage-report-failure.test.ts` | `src/cli.ts` | usage 上报吞错 |
| `package-model-kit` | `06c284e^` | `tests/cli-package.test.ts` | `package.json`, `package-lock.json` | 打包缺 model-kit |
| `usage-gaps` | `808f764^` | `tests/kit-adapter.test.ts` | `src/model/*.ts`, `src/types.ts`, `src/analysis/model-proposal.ts`, `src/cli.ts`, `src/cli/eval.ts`, `src/memory/dream.ts` | usage 四个上报缺口 |
| `usage-drain` | `13e4c4d^` | `tests/kit-flush.test.ts` | `src/cli.ts`, `src/model/kit.ts` | 退出前排空队列 |

### 7.2 运行器扩展

- `EvalCase` 增加可选 `repoRef?: string`（本 case 的 worktree 检出 ref）与 `timeoutMs?: number`（覆盖套件超时）；`runEvalSet` 的 workspace 工厂按 case 取 ref，`sampleCase` 按 case 取 timeout；保持 `makeWorkspace(caseName)` 外部 API 兼容。
- 判分（`real.ts` 构造的 check）：先 `git status --porcelain` 枚举改动/新增路径，要求全部落在 `allowPaths`（路径等于或位于某前缀目录下）；再把 repo 中 `testFile` 的当前内容注入 worktree（覆盖可能的改动）并跑 `node_modules/.bin/vitest run <testFile>`，exit 0 才算过；最后删除注入文件。timeout 取 `timeoutSec * 1000`。
- CLI `--eval <path>`：`path` 是目录时走 `loadRealEvalSet`，并默认以 `--eval-repo` 或当前目录作为 git 仓库；`--eval-repo` 必填时可省略（默认 cwd）；帮助文本更新。
- **实现注记（2026-12-24）**：harness 在 worktree 里软链 `node_modules`，`.gitignore` 的 `node_modules/` 不匹配软链，`git status --porcelain` 会报 `?? node_modules`；`changedPaths` 因此忽略未跟踪的软链（`tests/eval-real.test.ts` 固定）。

**实现注记（2026-12-26，AU-100）**：eval 工作区依赖目录改为完整复制（不再软链宿主 `node_modules`），旧 `@model-hub/model-kit` 别名改为真实复制；eval 子进程以工作区为 cwd，并清理 `PWD`/`OLDPWD`/`INIT_CWD`、宿主路径环境变量与 PATH 条目。local 后端仍非文件系统沙箱，彻底宿主隔离待后续。详见 `docs/iteration/2026-12-26-au-100.md`。

**实现注记（2026-12-26，AU-101）**：workspace sandbox 增加 `--sandbox-read-isolation`：按 SBPL 最后匹配规则先 deny canonical HOME 的 `file-read-data`，再 allow 工作区、`/tmp`、`/private/tmp`、合成 HOME 与 Node 运行时；读隔离 shell 每次执行创建临时合成 HOME/TMPDIR 并清理 npm/XDG/Git 配置指针，结束后删除。eval/improve/memory-ab 在支持 `sandbox-exec` 的平台默认 sandbox + 读隔离，显式 `--backend local` 可退出；HOME 外绝对路径与 Linux/容器级隔离仍为后续工作。详见 `docs/iteration/2026-12-26-au-101.md`。

**实现注记（2026-12-26，AU-102）**：`exportRepoSnapshot` 的 `git archive` 增加 `-- . :!evals`，repo eval 快照不再携带 `evals/`（隐藏测试路径、goldenCommit、allowPaths 等尺子信息）；隐藏测试仍由父进程从宿主仓库的 golden 提交读取并在判分时注入。详见 `docs/iteration/2026-12-26-au-102.md`。

**实现注记（2026-12-26，AU-103）**：`isolateReads` 模式额外 deny `/tmp` 与 `/private/tmp` 的 `file-read-data`，读写白名单只保留工作区、合成 HOME、Node 运行时与显式 `readableDirs`；工作区位于 `/tmp` 下仍由 allow 规则放行。普通 sandbox 行为不变。详见 `docs/iteration/2026-12-26-au-103.md`。

**实现注记（2026-12-26，AU-104）**：`isolateReads` 的读规则改为全局 `(deny file-read-data)` + 窄白名单：`(literal "/")`、系统运行时目录（`/System`、`/usr`、`/bin`、`/sbin`、`/Library`、`/private/etc`、`/dev`、`/private/var/db`）、存在时的 `/Applications/Xcode.app`/`/opt/homebrew`/`/usr/local`、工作区、合成 HOME、Node 运行时与显式 `readableDirs`；所有路径 realpath 规范化去重。宿主 HOME、全局 `/tmp`、`/Volumes`、`/Users/Shared` 等绝对路径不可读；`node`/`npm`/`git` 仍可用（`git` 经 xcrun 会打印 Temp 缓存 warning 但退出 0）。普通 workspace sandbox 不变；Linux 无 sandbox-exec、local 非文件系统沙箱与隐藏测试宿主父进程执行仍是后续边界。详见 `docs/iteration/2026-12-26-au-104.md`。

**实现注记（2026-12-26，AU-105）**：repo-based eval 的 `EvalContext` 新增 `trustedDeps`（宿主 repoPath + 依赖目录），`hiddenTest` 在判分前从宿主检出重新复制 `node_modules` 等依赖目录，封堵 agent 篡改 gitignored 依赖（替换 vitest/插件）绕过判分；`runHiddenTest` 的 `resolveHiddenTarget` 逐段 `lstat` 拒绝符号链接/非目录父级、绝对路径/`..` 与逃逸目标。隐藏测试在 AU-105 后仍由宿主父进程在非沙箱环境中执行，AU-106 补齐 macOS 沙箱化，AU-107 补齐 Linux bwrap 路径。详见 `docs/iteration/2026-12-26-au-105.md`。

**实现注记（2026-12-26，AU-106）**：`runHiddenTest` 每次判分创建合成 `HOME`/`TMPDIR` 并用最小环境（PATH/locale/CI/NO_COLOR，清除模型密钥等宿主变量）；macOS 下经 `sandbox-exec` 运行，profile 为 `isolateReads` 默认拒绝宿主读，并新增 `allowLoopbackNetwork` 仅放行 localhost 的 bind/inbound/outbound（外部网络仍拒绝，本地 HTTP 测试服务器可用）。非 macOS 在 AU-107 前仅清洗环境与合成临时目录（AU-107 已补 Linux bubblewrap 路径）。详见 `docs/iteration/2026-12-26-au-106.md`。

**实现注记（2026-12-26，AU-107）**：新增 Linux `bubblewrap (bwrap)` 沙箱：`--backend sandbox` / `--sandbox workspace` 默认 `--ro-bind / /` + 私有 `--tmpfs /tmp`/`--tmpfs /var/tmp` + 工作区/`~/.auriga`/沙箱 HOME 读写绑定；`--sandbox-read-isolation` 从空 tmpfs 根只读绑定 `/usr`、`/bin`、`/sbin`、`/lib*`、`/etc`、Node 运行时与显式 readableDirs，读写绑定工作区与合成 HOME（宿主 HOME/全局 `/tmp` 不可见）；`allowNetwork` 用 `--share-net`，隐藏测试 loopback 预置 `ip/ifconfig lo up`，外部网络仍拒绝。`SandboxBackend`、`runHiddenTest`、eval/improve 在 Linux 有 bwrap 时自动同路径沙箱化，缺失时显式 sandbox fail closed。已在 Linux 容器（bubblewrap 0.8.0）实测全量与 golden 6/6。详见 `docs/iteration/2026-12-26-au-107.md`。

**实现注记（2026-12-26，AU-108）**：GitHub Actions `ubuntu-latest` 在测试前安装 `bubblewrap` 并打印 `bwrap --version`；`tests/sandbox.test.ts` 新增 `CI sandbox availability`，在 `CI=true && linux` 断言 `sandboxAvailable("linux")` 为真，确保 Linux workspace/读隔离/隐藏测试沙箱集成测试在 Node 22/24 矩阵实际运行而非静默跳过（run 51948574099 全绿）。详见 `docs/iteration/2026-12-26-au-108.md`。

**实现注记（2026-12-27，AU-109）**：新增 `sandboxBackendInfo()` 统一描述主机沙箱（wrapper/available/wrapperPath/readIsolationSupported/reason）；`auriga doctor` 增加 `sandbox` 检查（可用 ok，缺失 warn+原因）；`evalBackendChoice()` 在默认回落 local 时返回 `fallbackReason`，`--eval`/`--improve`/`--eval-memory-ab` 向 stderr 输出回落原因；新增 `--sandbox strict`（workspace sandbox + 读隔离，缺 wrapper 时退出 2，不回落 local；普通会话同样拒绝启动 sandbox）。详见 `docs/iteration/2026-12-27-au-109.md`。

**实现注记（2026-12-26，AU-99）**：repo-based eval 工作区改为 `git archive` 导出的单提交隔离快照（无宿主 `.git` refs/objects/remotes，替代共享 worktree）；`credential-paths` goal 明确只允许修改三个允许路径且不得改测试。详见 `docs/iteration/2026-12-26-au-99.md`。

**实现注记（2026-12-26，AU-98）**：`case.json` 增加 `goldenCommit`，loader 校验 golden 提交可解析且 `testFile` 存在于该提交；隐藏测试内容改为读取 `goldenCommit` 版本（不再读 HEAD，避免后续功能测试误判旧修复）；`npm test` 增加六例 golden PASS 门禁（临时 worktree 套 golden 允许路径 diff 后跑隐藏测试），详见 `docs/iteration/2026-12-26-au-98.md`。

**验收与证据**：
- 单测：loader 校验（坏字段 / 不存在 baseCommit / 不存在 goldenCommit / 不存在 testFile 报错）、`allowPaths` 判定、`git status` 解析。
- 手动三向验证（记录在 iteration 文档）：每个 case 在 `baseCommit` worktree 上判分失败；在 `HEAD` worktree 上判分通过（`testFile` 来自 HEAD）；`git worktree list` 无残留。
- 真实模型 6 例串行跑一次并记录（若无模型凭据/预算则记录未执行原因，不伪造结果）。

## 8. 任务拆分与提交计划

| 顺序 | 任务 | 主要文件 | 提交主题（英文 Conventional Commit） |
|---|---|---|---|
| 0 | 本方案 + 任务登记 | `docs/design/17-hardening-execution-plan.md`、`docs/README.md`、`handoff.md` | `docs(design): add hardening execution plan` / `docs(handoff): register hardening tasks` |
| 1 | S0 收口小修 | `src/cli.ts`、`src/host/acp/server.ts`、`src/tools/path.ts`、`src/context/compression.ts`、`src/model/summarizer.ts`、`src/session.ts`、`src/loop/loop.ts`、测试 | 按主题拆：`fix(cli): compensate turns when resuming`、`fix(acp): flush usage before exit`、`fix(acp): pass compress to sessions`、`fix(tools): resolve symlinks in path guard`、`fix(context): account summary usage`、`docs(design): mark reserved extension points` |
| 2 | S1a R1 | `src/context/budget.ts`（新）、`src/loop/loop.ts`、`src/log/events.ts`、`src/session.ts`、`src/host/runtime.ts`、`src/host/acp/server.ts`、`src/cli/args.ts`、`src/cli.ts`、`tests/budget-context.test.ts`（新） | `feat(context): add pre-request token budget` 等 |
| 3 | S1b R2 | `src/stats/aggregate.ts`、`src/cli/stats.ts`（新）、`src/cli/args.ts`、`src/cli.ts`、`tests/stats.test.ts`（新） | `feat(cli): add auriga stats command` |
| 4 | S2 AU-73 | `src/memory/{note,dedupe,read-memory,plugin}.ts`、`src/types.ts`、`src/loop/loop.ts`、`src/cli.ts`、`src/host/acp/server.ts`、`docs/decisions/ADR-0010-*.md`、测试 | `feat(memory): add write boundary and dedupe` 等 |
| 5 | S3a R3 | `src/tools/sandbox.ts`（新）、`src/tools/builtin/run-shell.ts`、`src/types.ts`、`src/session.ts`、`src/host/runtime.ts`、`src/loop/loop.ts`、`src/cli/args.ts`、`src/cli.ts`、`tests/sandbox.test.ts` | `feat(tools): add opt-in workspace sandbox` |
| 6 | S3b R5 | `src/eval/{real,runner,load}.ts`、`src/cli/eval.ts`、`src/cli.ts`、`evals/real/**`、`tests/eval-real.test.ts` | `feat(eval): add real-task eval set` |
| 7 | 收口发版 | `CHANGELOG.md`、`package.json`/`package-lock.json`、`docs/iteration/2026-12-24-*.md`、`docs/README.md`、`handoff.md` | `docs(iteration): record hardening round`、`chore(release): bump version to 0.3.0` |

每步验证门：`npm run typecheck && npm test && npm run build`。文档改动另跑 `git diff --check`；`handoff.md` 更新后按 000mycodes 约定保持表头 8 列与 `tier0:todos v1` 标记不变（不改块标记名，避免破坏现有检查）。

## 9. 版本与发布

四个批次全部绿后一起发一个版本：`0.3.0`（含未发布的 26 个提交 + 本方案新增能力，按 SemVer 有新增功能故升 minor）。发布步骤按 `docs/design/13-release-and-distribution.md` §6：更新 `CHANGELOG.md`（把 `[Unreleased]` 写全）、`package.json` 版本、提交 `chore(release): bump version to 0.3.0`；`dev` 推送 → `dev → main` PR → CI → merge commit → annotated tag `v0.3.0` → GitHub Release → `npm publish --access public`（需要 `bayjf` 账号登录；若本机未登录则停在 tag/Release 前并明确报告）。

**执行结果（2026-12-24）**：`dev → main` PR #40 已合并（merge `3a57525`），main CI Node 22 / 24 全绿（CI 补 `fetch-depth: 0`，`bc448eb`，供真实 eval 校验 baseCommit）；annotated tag `v0.3.0` 与 GitHub Release 已发（附 tgz + sha256）。`npm publish` 因本机 `npm` 未登录（`ENEEDAUTH`）未执行，npm latest 仍为 `0.2.2`；待 owner 用 `bayjf` 登录后发布。

## 10. 变更记录

- 2026-12-24：首版。基于 `dev` `675814b` 的代码事实与 2026-12-09 第二轮评审、2026-12-08 的 14/15/16 号方案，拆为 S0–S3 四个批次与 AU-73/78–82 六项任务。
- 2026-12-24（续）：S0–S3 四批全部落地并验证（104 文件 / 966 项）；补 §3.1、§6、§7.2 的实现注记。过程与证据见 `docs/iteration/2026-12-24-hardening-round.md`。