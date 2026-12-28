# 宿主接入契约：被多 agent 宿主发现与驱动（HR-09）

> 状态：active
> 最后核对：2026-12-05
> 事实源：本文档（对外契约与内部设计）。需求在 [`PRD`](../prd/PRD.md) §8；决策在
> [`ADR-0009`](../decisions/ADR-0009-host-integration-contract.md)；评估证据在
> [`../iteration/2026-12-05-au-52.md`](../iteration/2026-12-05-au-52.md)；先做哪个、每步怎么验收在
> [`12-host-integration-rollout.md`](12-host-integration-rollout.md)。

## 1. 讨论脉络与结论

本文是 owner 与 agent 在 2026-12-05 几轮讨论的完整记录。每一轮的问题、结论和落点：

| 轮 | owner 的问题 | 结论 | 落点 |
|---|---|---|---|
| 1 | auriga 能不能被 Orca、Multica 这类软件发现？要的是「可被发现的能力」，不强求这两家 | **现在不能，卡点是结构性的。** 这类宿主都按写死的名单识别 agent，新命令装到 PATH 上也不会被找出来。更深一层，auriga 也不满足「被驱动」的契约 | [迭代记录 AU-52](../iteration/2026-12-05-au-52.md) §1–§5 |
| 2 | 要在它们里添加 auriga，产品要预先怎么设计？应该有行业通用规范或协议 | **有，分三层。** 正式协议（ACP 会话协议、MCP 工具协议）；事实标准（Claude Code 的无头命令行惯例、hooks、`AGENTS.md`、Agent Skills）；发现渠道（ACP Registry） | 本文 §4 |
| 3 | 把诉求和方案记进 auriga 的项目文档，设计落地方案 | PRD v0.2 登记 HR-09；设计文档；ADR-0009；六个里程碑 H1–H6 | PRD §8、ADR-0009、本文 |
| 4 | 把方案记录详尽；排期、安排落地顺序；拿不定的说 | 方案落到文件级，并更正 9 处不准确（见变更记录）；顺序与日期见 12 号文档；剩 2 项需要 owner 拍板（§16） | 本文、[12 号文档](12-host-integration-rollout.md)、迭代记录 AU-53 |

第一轮里有一条被撤回的结论：我曾测出「auriga 会等到 stdin 关闭才退出」，复核后确认是测法错了（等的是管道所在的子 shell）。
它没有进入任何文档，教训记在 AU-52 §6。

**一句话结论**：auriga 要被这类宿主发现和驱动，靠三件事——讲 ACP（会话协议）、命令行守主流无头惯例（被脚本和
编排器驱动）、经 ACP Registry 登记（被发现）。内核 loop 不改，外面加一层宿主接口层。

## 2. 需求

**诉求（owner，2026-12-05）**：auriga 要能被 Orca、Multica 这类多 agent 宿主发现并驱动。要的是「可被发现的
能力」，不强求这两家——它们的名单是对方维护的，预先收录的一定是主流 agent。实现上应遵循行业通用的规范与协议，
而不是为某一家做私有适配。

**第四轮补充（owner，2026-12-05）**：方案已定，由 agent 排期并安排落地顺序；需要拍板而 agent 拿不定的，集中提给 owner。

**产品级验收**（全部满足才算达成）：

1. 一个讲 ACP 的客户端，不改代码就能从 ACP Registry 找到 auriga、安装、起一个会话，看到流式文本与工具调用，
   回答权限请求，中断，断开后续接。
2. 一个只认 Claude Code 式无头命令行的编排器，能用 `auriga -p --output-format stream-json …` 驱动 auriga，
   并靠退出码判断成败。
3. 一个只托管交互式界面的终端（Orca 式），能启动 auriga、注入提示词、通过 hooks 收到生命周期事件。

每条由哪个里程碑、用什么证明，见 [12 号文档](12-host-integration-rollout.md) §5 各里程碑的验收。

## 3. 目标与非目标

**目标**

- G1 命令行基线：退出码、参数惯例、自检，对任何集成方都成立。
- G2 会话协议：`auriga acp`，实现 ACP v1 基线与必要的可选项。
- G3 可被注入：会话按 id 续接；接收宿主递来的 MCP servers、系统提示、环境变量；自动读取工作区约定。
- G4 可安装、可登记：npm 包、`doctor` / `update`、ACP Registry 条目。

**非目标**

- 不做 A2A，不吸收编排能力（ADR-0006、HR-03 不变）。
- 不改内核 loop 的事件语义；宿主接口是外层适配（§6）。
- 不做 OS 沙箱（另案）。
- 不把「完整兼容 Claude Code」作为目标；它是私有格式，只考虑作可选桥接（§16）。
- 不实现 ACP 的客户端文件系统与终端能力：auriga 自己执行工具。
- ACP v1 里本方案**不做**的可选能力：计划（plan）、子代理（subagents）、斜杠命令、会话模式（已被配置项取代）、
  结构化询问（elicitation）、会话分叉与归档、附加工作目录、HTTP / SSE 传输的 MCP、ACP v2（Preview）。
  没实现的能力一律不声明。

## 4. 规范依据

| 层 | 规范 | 来源 | 用到什么 |
|---|---|---|---|
| 正式协议 | ACP v1（Agent Client Protocol） | agentclientprotocol.com，2026-12-05 核对 | 会话建立、提示轮次、流式更新、取消、权限请求、会话加载与续接、客户端系统提示 |
| 正式协议 | MCP（Model Context Protocol） | 同上 | 作为 client 接收宿主递来的工具服务器（stdio） |
| 发现渠道 | ACP Registry | github.com/agentclientprotocol/registry；当日快照 46 个 agent | 条目元数据与 npx 分发 |
| 事实标准 | Claude Code 无头命令行惯例 | 本机 Claude Code 2.1.231 的 `--help` | `-p`、`--output-format`、`--input-format`、`--resume` / `--session-id`、`--mcp-config`、`--append-system-prompt`、`--model`、免确认开关、`doctor`、`update` |
| 事件惯例 | hooks | Claude Code 的 hooks；本机 Orca 的 `~/.orca/agent-hooks/claude-hook.sh` 作兼容样本 | 生命周期事件执行外部命令，事件 JSON 走 stdin，权限类事件可返回裁决 |
| 文件约定 | `AGENTS.md`；Agent Skills（`SKILL.md`） | 官网，2026-12-05 | 工作区说明与技能的自动发现 |
| 宿主约定 | 环境变量 | Multica 文档（`MULTICA_TOKEN` 等） | 子进程原样继承，不按变量名过滤 |

**ACP v1 要点**（实现时以规范页为准）：

- **传输**：stdio，一行一条 JSON（换行分隔，不是 Content-Length 头）；stdout 只能写 ACP 消息，日志走 stderr。
- **基线必须**：`session/new`、`session/prompt`、`session/cancel`、`session/update`；prompt 里必须接受 `text` 与
  `resource_link` 两种内容块；必须能连 stdio 方式的 MCP server。
- **握手**：客户端发一个 `protocolVersion`（整数）；agent 支持就原样返回，否则返回自己支持的最新版本。
- **能力声明**：`loadSession`、`sessionCapabilities.{list, resume, close, delete, additionalDirectories, systemPrompt}`、
  `promptCapabilities`、`mcpCapabilities.{http, sse}`、`auth.logout`。省略即不支持；没声明的能力门控方法要回 `-32601`。
- **停止原因**：`end_turn`、`max_tokens`、`max_turn_requests`、`refusal`、`cancelled`。
- **错误码**：`-32601` 方法未实现、`-32602` 参数无效、`-32603` 内部错误、`-32000` 需要认证、`-32002` 资源不存在、
  `-32800` 请求被取消。
- **模型**：`session/new` 没有 `models` 字段。模型是配置项（`configOptions`）里 `category: "model"` 的一个下拉项，
  用 `session/set_config_option` 切换；没有 `session/set_model`。
- **官方 SDK**：`@agentclientprotocol/sdk`（H2-0 实测 2.12.1），默认入口讲 v1；自身不带依赖，peer 依赖 `zod`（必需）与
  `@modelcontextprotocol/server`（可选）。API 是 `agent()` / `client()` 构建器加 `connect` / `connectWith`；
  `connectWith` 的回调直接拿到上下文（`AgentContext` / `ClientContext`），不是带 `.agent` / `.client` 的包装。
- **一致性测试**：`acp-tck`（Python，经 `uvx` 运行），把 agent 当子进程按线上流量判定，不依赖 SDK；实验性，
  且按上游草稿 schema 校验，通过不代表官方一致。

**Claude Code 无头惯例**是私有格式，没有规范可依，随时可能变。本方案只取其中通用的开关名与语义，不承诺完整兼容。

## 5. 现状基线（代码事实，2026-12-05 读码）

| 事实 | 位置 | 对方案的影响 |
|---|---|---|
| `-p` 路径从不设置退出码，运行失败也是 0；帮助文本写的是「0 成功，2 用法或配置错误」 | `src/cli.ts` 的 print 分支 | H1 |
| 参数解析把任何 `-` 开头的 token 记为未知选项 | `src/cli/args.ts` 末尾分支 | H1 认 `--` |
| 位置参数用空格拼成 goal | `src/cli/args.ts` | `--` 的语义 |
| `Permission.check` 已可返回 Promise，执行器已经是 `await` | `src/types.ts`、`src/tools/executor.ts` | H2 只需新增「问客户端」的实现 |
| `ModelHubAdapter` 与 `MockAdapter` 都没有 `generateStream` | `src/model/hub.ts`、`src/model/mock.ts` | 走 model-hub 时现在没有文本流；H2 要补 |
| 插件 hooks 被收集，但 CLI 只取了 registry，没把 hooks 传给 loop | `src/cli.ts` 的 `makeRegistry`、`src/plugin/host.ts` | H5 先接通 |
| 事件日志是唯一事实源，loop 的每次状态变化都先写日志；文本增量不在日志里 | `src/loop/loop.ts`、`src/log/events.ts` | 内部事件流 = 日志分流 + `onDelta`，内核不改 |
| `sessionId` 是每次驱动 loop 时生成的随机 UUID，不落日志 | `src/loop/loop.ts` | 对外的会话 id 要另建并持久化 |
| 轮数从日志里数，跨多次运行累计 | `src/loop/loop.ts` | ACP 每个 prompt 要单独计上限 |
| MCP transport 不接受 `env`；协议版本与客户端版本号是硬编码 | `src/mcp/stdio.ts`、`src/mcp/client.ts` | H3 扩展 |
| 工具注册表每进程一个，后注册的同名工具会覆盖先注册的 | `src/cli.ts`、`src/tools/registry.ts` | ACP 多会话要每会话一个；MCP 工具不能遮蔽内置工具 |
| `--eval` 子进程把 goal 放在最后一个参数；结果从事件日志回读，不依赖退出码 | `src/cli/eval.ts` | H1 改退出码不影响 `--eval`；顺手在 goal 前加 `--` |
| `run_shell` 默认 30 秒超时 | `src/tools/builtin/run-shell.ts` | 既有问题，不在本方案范围 |
| `package.json`：`private: true`、没有 `files`、没有 `license`、`engines >=22` | `package.json` | H1、H6 |
| 仓库没有 LICENSE，也没有图标文件 | 仓库根 | H6 |

## 6. 架构：宿主接口层

### 6.1 分层

```
宿主：ACP 客户端（编辑器 / Multica 类平台）   Claude Code 式无头 CLI 调用方   终端 TUI 宿主（Orca 式）
        │ ACP（stdio，一行一条 JSON）          │ -p --output-format stream-json      │ 交互 REPL（PTY）+ hooks
        ▼                                       ▼                                    ▼
宿主接口层  src/host/
  stream      内部事件流（src/host/stream.ts）
  runtime     每会话装配（src/host/runtime.ts）
  acp         ACP server（src/host/acp/）
  session     会话存储（src/host/session/）
  hooks       用户 hooks 配置与执行（src/host/hooks/）
        ▼
内核 loop（不改）+ 事件日志（onDelta 提供日志里没有的文本增量）
```

现有 CLI（交互、`-p`、`--improve`、`--eval`、`--dream`）继续走原路径；`--eval` 与 apollo 的集成
（`auriga -p -C <cwd> <prompt>`）保持兼容。

### 6.2 内部事件流

宿主接口层只消费一条内部事件流。它由两部分拼出来，loop 不改：

```ts
export type HostEvent =
  | { type: "text_delta"; messageId: string; text: string }
  | { type: "tool_start"; call: ToolCall }
  | { type: "tool_end"; call: ToolCall; result: ToolResult }
  | { type: "usage"; usage: TokenUsage }
  | { type: "stopped"; term: Termination };
```

- **日志分流** `tapLog(log, sink)`：包一层 `EventLog`，每次 `append` 先把事件按下面的映射转成 `HostEvent` 再落盘。
  映射是纯函数 `hostEventFor(event)`，单独可测。
- **文本增量**：把 loop 的 `onDelta` 包一层，归到当前的 `messageId` 下。

| 日志事件 | 内部事件 |
|---|---|
| `tool_intent` | `tool_start` |
| `tool_settled` | `tool_end` |
| `tool_error` | `tool_end`，`result.ok = false` |
| `usage` | `usage` |
| `termination` | `stopped` |
| `assistant` | 不直接产出；用来结掉当前消息 |
| 其余（`goal`、`steering`、`verify`、`compaction`、`model_call`） | 无 |

`messageId` 按轮生成：一条 assistant 消息一个 id，首次出现文本增量时创建，`assistant` 事件到达时结束。
`assistant` 事件到达时如果这一轮还没有任何增量（适配器不支持流式，或模型只发了工具调用而没有文本），就把整条
文本作为一个增量发出。这样不管适配器能不能流式，上层都能拿到完整的文本块。

### 6.3 每会话装配

现在 `src/cli.ts` 的 `main()` 把注册表、执行器、装配器、日志的构建写在一处，每进程一份。ACP 一个进程里会有多个
会话，各会话的 MCP 工具、模型、权限记忆都不同，所以要抽成按会话构建：

```ts
buildRuntime({
  cwd, dangerLevel, maxTurns, maxOutputTokens,
  mcpServers,            // 宿主或 --mcp-config 递来的
  skills, memoryFile,    // 既有能力
  promptFile,            // 版本化 prompt（RSI）
  systemPromptAppend,    // AGENTS.md、--append-system-prompt、ACP 客户端系统提示
  hooks,                 // 插件 hooks + settings.json hooks
  log,                   // 事件日志
}) => { registry, executor, permission, assembler, model, hooks, close() }
```

CLI 的 `-p` 与交互模式、ACP server 都调它。`close()` 负责关掉这个会话启动的 MCP 子进程。

权限是一条链，从外到内：hooks 裁决（H5，可选）→ 客户端裁决（有 ACP 客户端时）→ 危险等级策略（现有）。

### 6.4 计划新增的文件

| 文件 | 内容 | 里程碑 |
|---|---|---|
| `src/cli/exit.ts` | 终止原因到退出码的映射 | H1 |
| `src/cli/doctor.ts` | 自检 | H1 |
| `src/host/stream.ts` | `HostEvent`、`hostEventFor`、`tapLog` | H2 |
| `src/host/runtime.ts` | `buildRuntime` | H2 |
| `src/host/permission.ts` | 客户端裁决 | H2 |
| `src/host/acp/` | ACP agent 与 `auriga acp` 入口 | H2 |
| `src/host/session/store.ts` | 会话存储 | H3 |
| `src/context/workspace.ts` | `AGENTS.md` 与技能发现 | H4 |
| `src/context/system-prompt.ts` | 系统提示合成 | H4 |
| `src/host/hooks/{settings,runner,permission}.ts` | 用户 hooks | H5 |

动手时以实际为准。

## 7. ACP server

子命令 `auriga acp`，用官方 SDK 实现（§16 记录了这个选择和它的代价）。只声明已实现的能力。

### 7.1 能力声明

| 能力 | 握手里的字段 | 里程碑 |
|---|---|---|
| 基线：`session/new`、`session/prompt`、`session/cancel`、`session/update` | 无需声明 | H2 |
| 权限请求 `session/request_permission` | 无需声明（对客户端是可选方法） | H2 |
| 认证 `authenticate` | `authMethods: [{ id, name, description }]` | H2 |
| 加载历史 `session/load` | `loadSession: true` | H3 |
| `session/list` / `resume` / `close` / `delete` | `sessionCapabilities.list` / `.resume` / `.close` / `.delete`（各为 `{}`） | H3 |
| 模型切换 | `configOptions` 里的模型下拉项；方法 `session/set_config_option` | H3 |
| 客户端系统提示（只追加） | `sessionCapabilities.systemPrompt: {}` | H4 |

不声明：图片 / 音频 / 内嵌上下文的 prompt、附加工作目录、登出、系统提示的 `override` 模式、
计划、子代理、通知与压缩更新。客户端发来未声明的能力门控方法时回 `-32601`。

握手响应：

```json
{
  "protocolVersion": 1,
  "agentInfo": { "name": "auriga", "version": "<package.json 的版本>" },
  "agentCapabilities": { "…": "按上表" },
  "authMethods": [{ "id": "model-config", "name": "Model configuration", "description": "…配置 model-hub token 的指引…" }]
}
```

### 7.2 方法矩阵

| 方法 | 规范要求 | 里程碑 | auriga 的行为 |
|---|---|---|---|
| `initialize` | 必须 | H2 | §7.1 |
| `session/new` | 必须 | H2 | `cwd` 必须是存在的目录的绝对路径，否则 `-32602`。生成 UUID 作会话 id，构建运行时，连 MCP servers（§7.5） |
| `session/prompt` | 必须 | H2 | 内容块转成一段提示词（下表），跑一轮 loop，按 §7.6 响应 |
| `session/cancel` | 必须（通知） | H2 | 中止该会话正在进行的轮次；原 `session/prompt` 以 `cancelled` 响应 |
| `session/update` | 必须（通知） | H2 | §7.3 |
| `session/request_permission` | 可选 | H2 | §7.4 |
| `authenticate` | Registry 只收支持认证的 agent | H2 | §7.7 |
| `session/load` | 可选 | H3 | 回放历史后响应（§7.8） |
| `session/list` | 可选 | H3 | 列出会话存储里（指定 `cwd` 时只列该目录）的会话 |
| `session/resume` | 可选 | H3 | 不回放，直接恢复（§7.8） |
| `session/close` | 可选 | H3 | 等同取消后释放资源；幂等 |
| `session/delete` | 可选 | H3 | 删除会话文件；幂等 |
| `session/set_config_option` | 可选 | H3 | 只支持 `configId: "model"`；其他回 `-32602` |

prompt 内容块到提示词的转换：

| 内容块 | 处理 |
|---|---|
| `text` | 取 `text`（忽略 `annotations`） |
| `resource_link` | 转成一行 `<resource name="…" uri="…">描述</resource>`，模型据此用工具去读 |
| 其他类型（未声明） | `-32602` |

多块之间用空行拼接。同一个会话的多个 prompt 共用一份事件日志，所以第二轮请求自然带上第一轮的对话。
每个 prompt 单独计轮数上限（`config.maxTurns` = 这轮开始时的累计轮数 + 上限）。一个会话同一时间只跑一个 prompt：
已有轮次在进行时又收到 `session/prompt`，回 `-32603`。

### 7.3 事件映射

| 内部事件 | ACP `session/update` |
|---|---|
| `text_delta` | `agent_message_chunk`：`content: { type: "text", text }`、`messageId` |
| `tool_start` | `tool_call`：`toolCallId`、`title`、`name`、`kind`、`status: "in_progress"`、`rawInput`；写文件时带 `locations` |
| `tool_end` 成功 | `tool_call_update`：`status: "completed"`，内容见下表 |
| `tool_end` 失败 | `tool_call_update`：`status: "failed"`，`content` 为错误文本 |
| `usage`（知道上下文窗口大小时） | `usage_update`：`used` = 最近一次请求的 prompt tokens，`size` = 窗口大小 |
| 终止 `completed` | `session/prompt` 响应 `stopReason: "end_turn"` |
| 终止 `max_turns` | `stopReason: "max_turn_requests"` |
| 终止 `aborted`（收到取消） | `stopReason: "cancelled"` |
| 终止 `error`、`loop_detected` | JSON-RPC error `-32603`，`data` 带 `reason` 与 `lastOutput` |

`kind` 由工具推断：`read_file` / `read_dir` / `read_skill` / `read_memory` → `read`；`write_file` → `edit`；
`run_shell` → `execute`；MCP 工具与其余 → `other`。

`title`：`run_shell` 取命令（截到 120 字符），文件类工具取路径，其余取 `工具名(参数 JSON)`。

成功的 `tool_call_update` 带什么内容：

| 工具 | 内容 |
|---|---|
| `write_file` | `{ type: "diff", path, oldText, newText }`。`oldText` 是写之前的文件内容，不存在则为空；宿主接口层在 `tool_start` 时先读一次 |
| `run_shell` | `{ type: "content", content: { type: "text", text: 输出 } }`，输出截到 32 KB 并标注 |
| 读类工具 | 不带内容，只在 `tool_call` 上带 `locations` |

`usage_update` 需要 `size`，而 auriga 现在没有任何地方知道上下文窗口有多大。H3 给模型配置加一个可选项
`contextWindowTokens`，配了才发 `usage_update`，不配就不发。

### 7.4 权限请求

`auriga acp` 默认会问客户端：基础策略按 `--danger-level 0`（只读），D1 及以上的调用交给
`session/request_permission`。带 `--danger-level 3` 或免确认开关时不问。理由是宿主的界面就是审批入口；而没有审批
界面的编排器会传免确认开关（Orca 每个 agent 配一个，Multica 强制下发 `--permission-mode`）。

流程（`ClientPermission.check`）：

1. 危险等级策略放行 → 直接放行（免确认开关走的就是这条路）。
2. 本会话里这个工具已被「总是拒绝」→ 拒绝，不再问。
3. 本会话里这个工具已被「总是允许」→ 放行。
4. 发 `session/request_permission`，`toolCall` 带 `toolCallId`、`title`、`kind`、`status: "pending"`、`rawInput`，
   `options` 四个：

   | `optionId` | `kind` | `name` |
   |---|---|---|
   | `allow_once` | `allow_once` | Allow once |
   | `allow_always` | `allow_always` | Allow `<工具>` for the rest of this session |
   | `reject_once` | `reject_once` | Reject once |
   | `reject_always` | `reject_always` | Reject `<工具>` for the rest of this session |

5. 结果处理：

   | 客户端的回应 | auriga 的动作 |
   |---|---|
   | 选中 `allow_once` | 只放行当前这一次调用；下一次调用重新问 |
   | 选中 `allow_always` | 放行，并记住「本会话内这个工具不再问」——范围就是选项名里写的 |
   | 选中 `reject_once` / `reject_always` | 拒绝；`reject_always` 记住 |
   | `cancelled`（轮次被取消） | 拒绝 |
   | 不认识的 `optionId`、JSON-RPC 错误（含客户端没实现这个方法）、连接断开 | **一律拒绝** |

护栏：宿主可能自动放行权限请求，auriga 不能假设有人在看，所以默认值不放宽、不认识的结果当拒绝、
「只允许一次」就只执行被批准的那一次操作（命令或目标变了就是另一次调用，会重新问）。

被拒绝的调用在回放给模型的结果里是 `tool_error`，在客户端看到的是一条 `status: "failed"` 的 `tool_call_update`。
没有 ACP 客户端时（`-p`、交互模式）行为不变：超出危险等级直接拒绝。

### 7.5 MCP 注入

`session/new` 的 `mcpServers[]`（stdio 条目的 `name`、`command`、`args`、`env` 四个字段都必填，`env` 是
`[{ name, value }]` 数组）走和 `--mcp-config` 同一个加载函数（§9.3）。转换：`env` 数组转成键值对象，
和进程环境合并后启动子进程。

- 只按声明的 `command` 与 `args` 启动，不过 shell；`command` 是可执行文件路径。
- HTTP（`type: "http"`）与 legacy SSE（`type: "sse"`）条目使用 `url` 与 `headers`（数组转成键值映射），由 AU-112 / AU-122 起接受；legacy SSE 断线后携带 `Last-Event-ID` 自动重连（AU-124），解析服务端 `retry:` 字段作为退避基础、重连延迟带 ±20% 随机抖动（可配置 `jitterRatio`），重连期间 `notify()` 排队到 endpoint 恢复后 POST（AU-125）。
- 某个 server 启动失败：会话照常建立，失败记到 stderr；不在日志、更新、错误、模型上下文里出现 `env` 的值。
- 会话结束或被关闭时关掉这些子进程。

### 7.6 取消与错误

| 情形 | 对 `session/prompt` 的响应 |
|---|---|
| 正常完成 | `{ stopReason: "end_turn" }` |
| 达到轮数上限 | `{ stopReason: "max_turn_requests" }` |
| 收到 `session/cancel`，或该请求被 `$/cancel_request` 取消 | 先把剩余的 `session/update` 发完，再回 `{ stopReason: "cancelled" }`；loop 抛出的中止异常要接住，不能变成错误响应 |
| 模型调用失败（含 hub 不可达、超时） | `-32603`，`data: { reason: "error", lastOutput }`，`lastOutput` 带 AU-50 的原因链 |
| 模型配置缺失，或 hub 返回 401 / 403 | `-32000`，`data: { methodId: "model-config" }` |
| 检测到重复循环 | `-32603`，`data: { reason: "loop_detected" }` |
| 会话不存在或已关闭 | `-32002`，`data: { sessionId }` |
| 参数不合法（`cwd` 不存在、未声明的内容块、未知的配置项） | `-32602` |

取消时如果正卡在权限请求上，客户端按规范回 `cancelled`，auriga 当拒绝处理，随后 loop 因中止信号结束。

### 7.7 认证

auriga 的「认证」就是有可用的模型凭据。握手声明一个非终端方法 `model-config`，描述里写清怎么配置
（`~/.auriga/model.json` 的 `hubUrl` + `hubToken`，或 `MODEL_HUB_URL` + `MODEL_HUB_TOKEN`）。

`authenticate { methodId: "model-config" }`：模型配置可用则回 `{}`；不可用回 `-32603`，消息里重复配置指引。
auriga 不会替用户登录，所以这个方法只能确认，不能修复。未知的 `methodId` 回 `-32602`。

### 7.8 会话生命周期（H3）

| 方法 | 行为 |
|---|---|
| `session/load { sessionId, cwd, mcpServers }` | 从会话存储加载；把历史按顺序以 `session/update` 回放（用户消息发 `user_message_chunk`，助手文本发 `agent_message_chunk`，工具调用发 `tool_call` + `tool_call_update`）；全部发完后回 `{}` |
| `session/resume { sessionId, cwd, mcpServers }` | 同上加载，但不回放，直接回 `{}` |
| `session/list { cwd? }` | 返回 `{ sessions: [{ sessionId, cwd, title, updatedAt }] }`；`title` 取第一条 goal 的前 80 个字符 |
| `session/close { sessionId }` | 取消进行中的轮次，关 MCP 子进程，从内存移除；会话文件保留 |
| `session/delete { sessionId }` | 关闭并删除会话文件；不存在时静默成功 |

与 CLI `--resume` 的一个刻意的差别：CLI 的 `--resume` 会重跑没完成的工具调用（M4-3），ACP 的 `load` / `resume`
**不重跑**，而是给每个未完成的调用补一条 `tool_error`（「会话被中断，未执行完」）结案。加载历史不应该产生副作用；
之后的 prompt 里模型会看到这些错误并自行决定是否重试。

### 7.9 模型与配置项（H3）

`session/new` 与 `session/load` 的响应带：

```json
{ "configOptions": [{ "id": "model", "name": "Model", "type": "select", "category": "model",
                      "currentValue": "<当前 alias>", "options": [{ "value": "code", "name": "code" }] }] }
```

选项来自 model-hub 的模型目录，在握手或建会话时尽力获取一次；拿不到就只列当前值。`session/set_config_option
{ configId: "model", value }` 换掉这个会话的模型，下一个 prompt 生效；不在选项里的值回 `-32602`。
每个 ACP 会话有自己的模型适配器实例，互不影响。

### 7.10 客户端系统提示（H4）

客户端可以在 `session/new` / `load` / `resume` 里带 `systemPrompt: { mode: "append", content: [{ type: "text", text }] }`。
它和 `--append-system-prompt` 走同一个入口，优先级规则见 §10。auriga 只声明追加模式；`override` 与非文本内容回 `-32602`，
且不创建会话。

### 7.11 进程与传输纪律

- `auriga acp` 模式下 stdout 只写 ACP 消息；现有的 `[auriga] …` 提示本来就走 stderr，新增输出也要走 stderr。
- stdin 关闭：中止所有会话、关掉所有 MCP 子进程、退出 0。
- 用法错误退出 2；进程级致命错误退出 1。
- `--mock` 在 `acp` 模式下只用于测试；没有真实模型也没带 `--mock` 时，`session/new` 回 `-32000`。

## 8. 命令行基线

### 8.1 开关总表

| 能力 | 开关 | 取值与默认 | 现状 | 里程碑 |
|---|---|---|---|---|
| 一次性运行 | `-p` / `--print` | — | 已有 | — |
| 输出格式 | `--output-format` | `text`（默认）\| `json` \| `stream-json`；`--json` 是 `--output-format json` 的别名 | 只有 `--json` | H1（`stream-json` 在 H3，之前传它退出 2） |
| 分隔符 | `--` | 之后的 token 一律当提示词 | 报 `unknown option: --` | H1 |
| 会话 | `--session-id <id>`、`--resume [id]`、`--continue` | 见 §9.2 | 只有 `--log-file` + `--resume` | H3 |
| 模型 | `--model <alias\|code>` | 映射到 model-hub 的 alias 或模型代码 | 只有 `--model-config` | H3 |
| 权限 | `--permission-mode`、`--dangerously-skip-permissions` | §8.5 | 只有 `--danger-level` | H1 |
| 工具注入 | `--mcp-config <file…>` | 逗号分隔 | 无 | H3 |
| 系统提示 | `--append-system-prompt <text\|file>` | 值是存在的文件路径时读文件 | 无 | H4 |
| 子命令 | `acp`、`doctor`、`update` | 第一个不以 `-` 开头的 token | 无 | H2 / H1 / H6 |
| 上限、工作目录、版本 | `--max-turns`、`-C` / `--cwd`、`--version` | — | 已有 | — |

规则：

- 子命令只在其恰好是第一个不以 `-` 开头的 token 时才算子命令。
- `--` 之前的位置参数和 `--` 之后的全部 token 一起用空格拼成提示词。
- `--output-format` 与 `--json` 给了不同的值时退出 2。

### 8.2 退出码

| 场景 | 退出码 | 里程碑 |
|---|---|---|
| 运行正常结束（`completed`） | 0 | 现状 |
| 运行没有正常结束（`error`、`max_turns`、`loop_detected`、`aborted`） | 1 | H1 |
| 用法或配置错误：未知选项、缺值、非法值、`-p` 下没有真实模型且未带 `--mock` | 2 | 现状 |
| 未捕获的异常 | 1 | 现状（Node 默认） |
| `--eval`：全过 / 有失败 / 用法错误 | 0 / 1 / 2 | 现状不变 |
| `doctor`：全部通过 / 有检查失败 | 0 / 1 | H1 |
| 交互模式 `/exit` | 0 | 现状 |
| `acp`：正常结束 / 致命错误 / 用法错误 | 0 / 1 / 2 | H2 |

### 8.3 `--output-format json` 的结果对象

现有键保持不变，H3 追加两个；键名沿用既有的驼峰风格：

```json
{ "reason": "completed", "turns": 3, "lastOutput": "…", "logFile": "/…/x.jsonl", "sessionId": "…", "usage": { "promptTokens": 0, "completionTokens": 0, "totalTokens": 0 } }
```

`--output-format stream-json`（H3）：stdout 每行一个 JSON 对象，就是 ACP 的 `session/update` 参数
（`{ sessionId, update }`），编码与 ACP 适配器共用；最后一行是 `{ sessionId, stopReason, usage }`。
`--input-format stream-json`（H3）：stdin 每行一个 `{"type":"user","message":{"role":"user","content":"…"}}`，
每行在同一会话上起一轮；stdin 关闭且最后一轮结束后进程退出，退出码按最后一轮的结果。

### 8.4 文本模式

保持现状：stdout 只有最终输出，stderr 一行 `[reason] turns=n`（`--quiet` 时不写）。

### 8.5 权限开关

| 开关 | 等价于 |
|---|---|
| `--dangerously-skip-permissions` | `--danger-level 3` |
| `--permission-mode bypassPermissions` | `--danger-level 3` |
| `--permission-mode default` | 保持当前档位 |
| `--permission-mode` 的其他值 | 退出 2 |

`auriga acp` 的默认档位是 0（会问客户端，§7.4）；其他模式仍是 3。

### 8.6 `doctor`

逐项检查，每项一行 `[ok]` / `[warn]` / `[fail]`；没有 `fail` 时退出 0。

| 检查 | 失败时 |
|---|---|
| Node 版本不低于 `engines` 的下限 | `[fail]`，提示升级 |
| 模型配置：解析出来自环境变量还是配置文件，只显示来源与 `hubUrl`，**不显示 token** | `[fail]`，附配置指引 |
| 会话目录可写（不存在则创建） | `[fail]` |
| 每个传给 `--mcp-config` 的文件能解析，每个 server 有 `command` | `[fail]` |
| `~/.auriga/settings.json` 能解析（H5 起） | `[fail]` |
| hooks 里引用的命令在 PATH 上（H5 起） | `[warn]` |
| ACP 自检：起一个 `auriga acp` 子进程完成握手，打印协议版本与声明的能力（H2 起，`doctor --acp`） | `[fail]` |

### 8.7 `update`（H6）

通过 npm 全局安装时执行 `npm i -g @bayjf/auriga@latest`，打印前后版本；检测到不是 npm 安装（比如软链到源码）时
说明情况并跳过，退出 0。

## 9. 会话、注入与环境变量

### 9.1 会话存储（H3）

- 目录：`~/.auriga/sessions/<cwdKey>/<sessionId>.jsonl`。`cwdKey` 是会话工作目录绝对路径的 SHA-256 前 16 位十六进制。
- 文件就是 `FileEventLog` 的 JSONL，和 `--log-file` 写出的格式相同，所以 `--dream --log-dir`、`--improve --log-file`
  可以直接吃会话文件。
- 会话 id 是 UUID。没有自动清理；用 `session/delete` 或手工删。

### 9.2 CLI 的会话语义

| 调用 | 行为 |
|---|---|
| `auriga -p "<goal>"` | 新建会话，默认落到会话目录 |
| `--log-file <path>` | 沿用旧语义：日志写到指定文件，不写会话目录。`--eval` 子进程走的就是这条，不受影响 |
| `--session-id <id>` | 用指定的 id 新建；文件已存在时退出 2。与 `--log-file` 同时给也退出 2 |
| `--resume` | 旧语义不变：需要 `--log-file`，重跑没完成的工具调用后继续，不需要 goal |
| `--resume <uuid>` | 加载该会话，在其上跑新的 goal；找不到时退出 2。只有下一个 token 形如 UUID 时才当成 id，否则仍按无值的 `--resume` 处理 |
| `--continue` | 取当前目录最近的一个会话续跑；需要 goal；没有可续的会话时退出 2 |

`-p` 默认落盘是一个行为变化：apollo 每次派单都会多出一个会话文件。

### 9.3 `--mcp-config`（H3）

- 逗号分隔的文件列表，后出现的文件在同名的 server 上覆盖先出现的。
- 文件格式与主流惯例一致：

  ```json
  { "mcpServers": { "fs": { "command": "/path/to/server", "args": ["--stdio"], "env": { "API_KEY": "…" } } } }
  ```

- 只支持 stdio；出现 `type`、`url` 这类字段时退出 2。server 名只允许字母、数字、`-`、`_`。
- 工具注册名是 `mcp__<server>__<tool>`，描述以 server 名开头。内置工具的名字不会被遮蔽。
- `env` 是凭据：不写日志、不进模型上下文、不出现在错误里。

实现上把 `loadMcpServer` 的入参从 `(host, command, args)` 改成 `(host, { name, command, args, env? })`。

### 9.4 `--model`（H3）

解析出的模型来源是 hub 时改写 `model` 字段（alias 或模型代码），是直连配置时改写模型名。没有真实模型配置时
`--model` 退出 2。

### 9.5 环境变量

工具子进程原样继承进程环境，不按变量名过滤。宿主靠 `MULTICA_TOKEN` 这类变量向 agent 交付任务身份，过滤会让
agent 调不了宿主的工具。`run_shell` 现在就是继承的，这一条补文档和测试。

## 10. 上下文与技能（H4）

- **`AGENTS.md`**：从会话工作目录向上到 git 根，每一级的 `AGENTS.md` 都收，按从根到 cwd 的顺序拼接（近的在后、
  优先级高）；最前面放 `~/.auriga/AGENTS.md`。不在 git 仓库里时只取 cwd 这一级。总量上限 32 KB，超出时截掉头部并标注。
- **技能发现**：`<git 根>/.agents/skills/*/SKILL.md` 与 `~/.agents/skills/*/SKILL.md`，和显式的 `--skills` 合并；
  同名时显式指定的优先，其次项目级，最后用户级。加载失败隔离，不影响其他技能。`SKILL.md` 的 frontmatter 解析已有。
  `.agents/skills` 这个约定目录本轮没能联网复核，H4 开工时先核对。
- **`--append-system-prompt`**：追加在 auriga 自有指令之后。ACP 的客户端系统提示（§7.10）走同一入口。
- **系统提示的顺序**：版本化 prompt（`--prompt-file`，RSI 沉淀下来的指令）是基底，其上是 `AGENTS.md`，再上是宿主
  追加的提示，最后是现有的工具清单与技能清单。RSI 主线依赖版本化 prompt 生效，所以这条顺序要有单测：
  追加了别的东西之后，改版本化 prompt 仍然改变系统提示。

`AGENTS.md` 是会被读进系统提示的外部文本，信任边界见 §13。

## 11. hooks（H5）

配置只放用户级的 `~/.auriga/settings.json`，**不读仓库级配置**——否则克隆一个仓库就可能执行任意命令。

```json
{
  "hooks": {
    "SessionStart":       [{ "matcher": "startup|resume", "hooks": [{ "type": "command", "command": "…", "timeout": 30 }] }],
    "UserPromptSubmit":   [{ "hooks": [{ "type": "command", "command": "…" }] }],
    "PreToolUse":         [{ "matcher": "run_shell|write_file", "hooks": [{ "type": "command", "command": "…" }] }],
    "PostToolUse":        [{ "matcher": "run_shell|write_file", "hooks": [{ "type": "command", "command": "…" }] }],
    "PermissionRequest":  [{ "hooks": [{ "type": "command", "command": "…" }] }],
    "Stop":               [{ "hooks": [{ "type": "command", "command": "…" }] }]
  }
}
```

事件名沿用 Claude Code，便于宿主复用现有脚本。触发点都在宿主接口层，不改内核：

| 事件 | 触发点 | matcher |
|---|---|---|
| `SessionStart` | 运行时建好（新建或续接）时；ACP 每个会话只触发一次 | `startup` / `resume` |
| `UserPromptSubmit` | 每个提示词被接受时（CLI goal、ACP prompt、交互输入的一行） | 无 |
| `PreToolUse` | 权限链里、工具执行前；可以否决 | 工具名正则 |
| `PostToolUse` | `tool_end` | 工具名正则 |
| `PermissionRequest` | 调用超出危险等级、且没有 ACP 客户端可问时；可以裁决 | 工具名正则 |
| `Stop` | 运行终止时（正常完成可 block 重入） | 无 |

执行规则：

- 命令用 `sh -c` 在会话工作目录里跑，环境原样继承（Orca 注入的 `ORCA_*` 变量就是这样到达脚本的）。
- 事件 JSON 写到 stdin，**紧凑序列化**（不留空格）。公共字段：`session_id`、`transcript_path`（会话文件或
  `--log-file` 的路径；ACP 会话通过 `SessionStore.pathFor(id)` 绑定会话日志路径，AU-124）、`cwd`、`hook_event_name`、`permission_mode`。各事件另带：`prompt`（`UserPromptSubmit`）、
  `tool_name` / `tool_input` / `tool_use_id`（工具类）、`tool_response`（`PostToolUse`）、`stop_hook_active`（`Stop`）。
- 默认超时 60 秒，可按条配置。超时或非零退出：信息类事件只把 stderr 报给用户、继续；裁决类事件（`PreToolUse`、
  `PermissionRequest`）当作没有裁决，回到危险等级策略（即拒绝）。
- 裁决从 stdout 的 JSON 读：

  | 事件 | 放行 | 否决 |
  |---|---|---|
  | `PreToolUse` | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}` | `permissionDecision: "deny"`，`permissionDecisionReason` 作为理由回给模型，工具不执行 |
  | `PermissionRequest` | `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` | `behavior: "deny"` |
  | `Stop`、`UserPromptSubmit` | 正常结束 | `{"decision":"block","reason":"…"}` |

- `Stop` 的 block 只在正常完成（`completed`）时重入：`reason` 以 `Stop hook feedback: …` 作为 user steering 消息回给模型并继续循环，重入后的 `Stop` 事件带 `stop_hook_active: true`；连续 block 最多 3 次（或触及 `maxTurns`）后强制结束。其他终止原因仍通知 `Stop` 但忽略 block。
- ACP 的 `SessionStart` 在 `session/new`（`startup`）或 `session/load` / `session/resume`（`resume`）打开 runtime 时触发一次，后续 `session/prompt` 不重复触发；CLI 与独立 loop 仍在每次 run 开始时触发。

这两条裁决形状是照着本机 Orca 的兼容样本写的（`~/.orca/agent-hooks/claude-hook.sh` 按紧凑 JSON 里的
`"hook_event_name":"PreToolUse"` 识别事件，并校验回包的上述前缀）。其余细节以 Claude Code 的 hooks 文档为准，
H5 开工时逐项核对。

H5 的第一件事是把插件 hooks 接通：现在 `MapPluginHost.hooks()` 收集到的 hooks 没有传给 loop。

## 12. 发布、自检与登记

**包**（沿用 `@bayjf/auriga`，HR-06）：

| 字段 | 现在 | 改成 | 里程碑 |
|---|---|---|---|
| `private` | `true` | 去掉 | H6 |
| `files` | 无 | `["dist"]` | H1 |
| `license` | 无 | owner 拍板的 SPDX 标识 | H6 |
| `engines.node` | `>=22.0.0` | 按实测下调；代码用了 `AbortSignal.any`，最多下调到 20.3 | H1 |
| `publishConfig` | 无 | `{"access":"public"}`（scoped 包需要） | H6 |
| `prepack` | 无 | `npm run build` | H1 |
| `bin` | `./dist/cli.js` | 不变 | — |

开发环境仍用 Node 22（AGENTS.md 的纪律不变）；下调的只是对运行环境的要求，因为 GUI 宿主解析到的 node 可能更低
（本机 fnm 默认别名是 20.20.2，Multica 的 daemon 用的就是它）。H1 用 CI 矩阵 20 / 22 / 24 和本地 fnm 实测来定下限。

**许可证**：ACP Registry 必填，仓库目前没有 LICENSE。MIT 与 Apache-2.0 在当日快照里各有 11 与 14 个，
proprietary 也有 18 个——不开源也行，但要写明。

**ACP Registry 条目**（字段以当日快照为准；版本号随实际发布）：

```json
{
  "id": "auriga",
  "name": "Auriga",
  "version": "<发布版本>",
  "description": "<一句话，建议英文>",
  "repository": "https://github.com/bayernjf/auriga",
  "authors": ["bayernjf"],
  "license": "<owner 拍板>",
  "license_url": "https://github.com/bayernjf/auriga/blob/main/LICENSE",
  "distribution": { "npx": { "package": "@bayjf/auriga@<发布版本>", "args": ["acp"] } },
  "icon": "https://cdn.agentclientprotocol.com/registry/v1/latest/auriga.svg"
}
```

- 当日快照里没有 `auriga` 这个 id。分发方式 46 个里 npx 23、二进制 24、uvx 2。
- 图标由 Registry 仓库托管（URL 是固定的 CDN 路径），所以提 PR 时要带一个 `auriga.svg`。**仓库现在没有图标，H6 要画一个。**
- 提交方式是 PR；按 2026-12-05 读到的说明，只收支持认证的 agent，所以 H2 的 `authenticate` 是登记的前提。

**npm 名字**（2026-12-05 查询）：`@bayjf/auriga` 未被占用；公开 npm 上查不到任何 `@bayjf` 包；本机 npm 当前未登录。
owner 已拍板公开发布，包名 `@bayjf/auriga`（§16）。
无 scope 的备选名里 `auriga`（2.7.0）和 `auriga-cli`（1.42.4）已被别人占用，`auriga-agent`、`bayjf-auriga` 是空的。

**版本号**：每个发布航班递增一次（0.2.0 → 0.3.0 → 0.4.0），见 12 号文档 §6。

## 13. 安全与护栏

| 风险 | 护栏 |
|---|---|
| 宿主自动放行权限请求，无人盯着 | `acp` 默认只读并逐次询问；不认识的结果当拒绝；「只允许一次」只放行那一次 |
| 宿主递来的 MCP 配置能启动进程 | 只按声明的 `command` + `args` 启动，不过 shell；凭据不落日志 |
| MCP 工具遮蔽内置工具 | 命名空间 `mcp__<server>__<tool>` |
| 克隆一个仓库就执行任意命令 | hooks 只读用户级配置 |
| 工作区的 `AGENTS.md` 是外部文本 | 它来自用户打开的目录，按指令对待；但有 32 KB 上限，且排在自有指令之后、不改变工具与权限配置 |
| 自检输出泄露凭据 | `doctor` 只显示配置来源与 `hubUrl` |

- 默认权限不放宽；只执行被批准的那一次操作。
- 对外动作（发布到 npm、提 PR、提 issue）逐项取得授权后再做。

## 14. 兼容性与调用方影响

| 调用方 | 影响 | 里程碑 |
|---|---|---|
| `--eval`（每例一个 `auriga -p` 子进程） | 无。结果从事件日志回读，不依赖退出码；子进程参数在 goal 前加 `--` | H1 |
| apollo / agent-ops（`auriga -p -C <cwd> <prompt>`） | 运行失败时开始返回非零退出码，这正是要的效果；调用方需要按退出码判失败。**本轮没核对到调用方的适配器源码**，H1 验收时补 | H1 |
| apollo 的每次派单 | 多出一个会话文件（§9.2） | H3 |
| 交互模式、`--improve`、`--dream` | 无 | — |
| `-p --json` 的消费者 | 追加 `sessionId`、`usage` 两个键，旧键不变 | H3 |
| 低版本 Node 的运行环境 | `engines` 下调后不再告警 | H1 |
| 仓库内的 MCP 加载函数 | `loadMcpServer` 入参形状变了（只被测试用到） | H3 |

## 15. 风险与对策

| 风险 | 对策 |
|---|---|
| ACP 还在演进（v2 是 Preview） | 用官方 SDK 的默认 v1 入口；只声明已实现的能力；升级 SDK 时重跑 ACP 集成测试 |
| 官方 SDK 在 Node 20 上不可用，或依赖冲突 | H2 第一个任务就是技术验证；不通过就改自研协议层，SDK 只作开发依赖（12 号文档 H2-0） |
| SDK 是 auriga 的第一个运行时依赖 | PRD §4 允许依赖通用库；代价与替代见 §16 |
| 上游名单是对方的人工决定 | 先满足入场条件再提；ACP Registry 是最开放的渠道，优先 |
| Node 版本碎片化 | CI 矩阵 + `doctor` 明确报出 node 版本问题 |
| 与 RSI 主线抢时间 | H1 先做；RSI 的 `--improve` 接运行器与 H2 并行（12 号文档 §3） |
| hooks 的载荷与裁决细节认错 | 以 Orca 的兼容样本和 Claude Code 文档为准，H5 开工时核对 |

## 16. 决策登记

### 已定（owner 2026-12-05 确认方案并授权排期；除标明 owner 拍板的以外，由 agent 定下，owner 可否决）

| 事项 | 决定 | 理由 |
|---|---|---|
| 排期与落地顺序 | H1 → H2 → H3 →（H4 ∥ H5）→ H6；RSI 支线与 H2 并行 | 12 号文档 §3 |
| ACP 的实现方式 | 用官方 SDK 作运行时依赖 | 一致性有保障、跟着规范演进；代价是引入 `zod`。PRD §4 允许依赖通用库，但这是第一个运行时依赖，所以留了 H2-0 的验证与退路 |
| Claude Code 兼容桥 | 不做主路径 | 私有格式；等 Multica 支持通用 `acp` 族或新增 `auriga` 族。要短期验证再做一个只覆盖 Multica 实际用到的开关的桥 |
| `acp` 的默认权限 | 只读 + 逐次问客户端 | §7.4 |
| Registry 对外身份 | id `auriga`、名称 `Auriga`；一句话描述用英文；图标 H6 画 | 可随时改 |
| HR-09 与 ADR-0009 | 接受；设计文档改 active，ADR 改 Accepted | HR-05 的「M1 只 CLI」由此扩展为「ACP 入口提前」 |
| Node 下限 | 按实测下调，开发环境仍是 22 | §12 |
| 结果对象的键名 | 新键用驼峰（`sessionId`），与既有的 `lastOutput`、`logFile` 一致 | 草案里写的 `session_id` 改掉 |
| npm 发布与包名 | **owner 拍板（2026-12-05）**：公开发布，包名 `@bayjf/auriga` | 沿用 HR-06 的命名。发布前做一次 `npm publish --dry-run` 核对包内容，并确认 `@bayjf` 这个 scope 可以公开 |

### 待 owner 拍板（拿不定的）

| 事项 | 为什么要 owner 定 | 已知事实 | 截止 |
|---|---|---|---|
| 许可证 | 法律与商业选择 | Registry 必填；仓库没有 LICENSE。owner 在 2026-12-05 被问过，选择暂不定 | 2026-12-12（H6 开工前） |

这一项只挡 H6，不影响 H1–H5。

## 17. 未验证项与边界

- 官方 SDK 没有声明 Node 版本要求；H2-0 已在 Node 20.20.2 与 22.23.1 上实测 stdio `initialize` 握手成功，
  未实现的方法由 SDK 自动回 `-32601`（见 [`iteration/2026-12-05-au-55.md`](../iteration/2026-12-05-au-55.md)）。
- `acp-tck` 按上游草稿 schema 校验，包含稳定版 v1 里没有的方法；跑出来的失败要逐条判断是不是真问题。
- ACP 规范页里没找到「同一会话并发 prompt」的成文规则，§7.2 的处理是 auriga 自己定的。
- `.agents/skills` 这个技能约定目录没联网复核。
- Multica「多数运行时走 ACP」是从二进制字符串推断的；它的工具对照页是前端渲染的，没抓到正文。
- Orca 的 PATH 解析机制没读到；两家软件的名单都变得很快，动手前要重新核对版本。
- 用真实模型时，流式输出在伪终端里与提示词的交错显示没测（H5 做完后用 Orca 手工验证）。
- `run_shell` 的 30 秒默认超时对真实编码任务偏短，是既有问题，本方案不处理。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-05 | draft 首版（AU-52）：需求、规范依据、设计要点、六个里程碑与验收 |
| 2026-12-05 | 详尽版并改为 active（AU-53）：补讨论脉络、代码事实、每会话装配、ACP 方法与事件映射的精确字段、权限流程、会话语义、hooks 配置、调用方影响、决策登记。更正：① 权限裁决不需要「改成可等待」，接口本来就可等待；② 走 model-hub 时没有文本流，H2 要给 hub 适配器补流式；③ 插件 hooks 从未接到 loop；④ ACP 的 `mcpServers[].env` 是数组；⑤ `session/new` 没有 `models`，模型是配置项；⑥ `usage_update` 需要上下文窗口大小；⑦ 新纳入客户端系统提示与 `session/delete`；⑧ 仓库里没有图标文件；⑨ 无 scope 的 `auriga` 已被占用。落地排期移到 [12 号文档](12-host-integration-rollout.md) |
| 2026-12-05 | owner 拍板：npm 公开发布，包名 `@bayjf/auriga`；许可证暂不定（§16） |
| 2026-12-05 | H2-0 技术验证（AU-55）：SDK 2.12.1 在 Node 20.20.2 / 22.23.1 上真实 stdio 握手成功，未实现方法自动回 `-32601`；按排期的决策规则用 SDK 作运行时依赖。补正 §4 的 SDK 事实（可选 peer `@modelcontextprotocol/server`、API 形状）与 §17 的 Node 20 未验证项 |
