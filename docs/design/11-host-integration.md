# 宿主接入契约：被多 agent 宿主发现与驱动（HR-09）

> 状态：draft
> 最后核对：2026-12-05
> 事实源：本文档（方案与落地计划）。需求在 [`../prd/PRD.md`](../prd/PRD.md) §8；决策在
> [`ADR-0009`](../decisions/ADR-0009-host-integration-contract.md)；评估证据在
> [`../iteration/2026-12-05-au-52.md`](../iteration/2026-12-05-au-52.md)

> draft 的含义：方案已成形但尚未拍板，不可作为实现依据。待拍板项见 §8；拍板后把本文档改为 active、
> ADR-0009 改为 Accepted。

## 1. 需求

**诉求（owner，2026-12-05）**：auriga 要能被 Orca、Multica 这类多 agent 宿主发现并驱动。要的是「可被发现的
能力」，不强求这两家——它们的名单是对方维护的，预先收录的一定是主流 agent。实现上应遵循行业通用的规范与协议，
而不是为某一家做私有适配。

**现状**：不能被发现，也不满足被驱动的契约。原因是结构性的，证据见迭代记录 §1–§5。

**产品级验收**（全部满足才算达成）：

1. 一个讲 ACP 的客户端，不改代码就能从 ACP Registry 找到 auriga、安装、起一个会话，看到流式文本与工具调用，
   回答权限请求，中断，断开后续接。
2. 一个只认 Claude Code 式无头命令行的编排器，能用 `auriga -p --output-format stream-json …` 驱动 auriga，
   并靠退出码判断成败。
3. 一个只托管交互式界面的终端（Orca 式），能启动 auriga、注入提示词、通过 hooks 收到生命周期事件。

## 2. 目标与非目标

**目标**

- G1 命令行基线：退出码、参数惯例、自检，对任何集成方都成立。
- G2 会话协议：`auriga acp`，实现 ACP v1 基线与必要的可选项。
- G3 可被注入：会话按 id 续接；接收宿主递来的 MCP servers、系统提示、环境变量；自动读取工作区约定。
- G4 可安装、可登记：npm 包、`doctor` / `update`、ACP Registry 条目。

**非目标**

- 不做 A2A，不吸收编排能力（ADR-0006、HR-03 不变）。
- 不改内核 loop 的事件语义；宿主接口是外层适配。
- 不做 OS 沙箱（另案）。
- 不把「完整兼容 Claude Code」作为目标；它是私有格式，只考虑作可选桥接（见 §8）。
- 不实现 ACP 的客户端文件系统与终端能力：auriga 自己执行工具。

## 3. 规范依据

| 层 | 规范 | 用到什么 |
|---|---|---|
| 正式协议 | ACP v1（Agent Client Protocol；JSON-RPC，stdio；现行版，v2 为 Preview） | 会话建立、提示轮次、流式更新、取消、权限请求、会话加载与续接 |
| 正式协议 | MCP（Model Context Protocol） | 作为 client 接收宿主递来的工具服务器（stdio 方式） |
| 发现渠道 | ACP Registry | 条目元数据与 npx 分发 |
| 事实标准 | Claude Code 无头命令行惯例 | `-p`、`--output-format`、`--input-format`、`--resume` / `--session-id`、`--mcp-config`、`--append-system-prompt`、`--model`、免确认开关、`doctor`、`update` |
| 事件惯例 | hooks | 生命周期事件执行外部命令，事件 JSON 走 stdin，权限类事件可返回裁决 |
| 文件约定 | `AGENTS.md`；Agent Skills（`SKILL.md`） | 工作区说明与技能的自动发现 |
| 宿主约定 | 环境变量（如 `MULTICA_TASK_ID`、`MULTICA_TOKEN`） | 子进程原样继承，不按变量名过滤 |

## 4. 设计

### 4.1 分层：内核不动，外层加「宿主接口层」

```
宿主：ACP 客户端（编辑器 / Multica 类平台）   Claude Code 式无头 CLI 调用方   终端 TUI 宿主（Orca 式）
        │ ACP（stdio JSON-RPC）                 │ -p --output-format stream-json      │ 交互 REPL（PTY）+ hooks
        ▼                                       ▼                                    ▼
宿主接口层  src/host/
  acp/       ACP server（官方 TypeScript SDK）
  stream/    NDJSON 事件流编码（与 ACP session/update 同构）
  session/   会话存储与按 id 续接
  hooks/     用户 hooks 配置与执行
        ▼
内核 loop（不改）+ 现有事件流（onDelta / onToolStart / onToolSettle / 事件日志）
```

现有 CLI（交互、`-p`、`--improve`、`--eval`）继续走原路径；`--eval` 与 agent-ops 的集成
（`auriga -p -C <cwd> <prompt>`）保持兼容。

### 4.2 内部事件流

宿主接口层只消费一条统一的内部事件流，由 `LoopDeps` 已有的回调和 `Termination` 拼出，loop 不改：

```ts
type HostEvent =
  | { type: "text_delta"; messageId: string; text: string }
  | { type: "tool_start"; call: ToolCall }
  | { type: "tool_end"; call: ToolCall; result: ToolResult }
  | { type: "usage"; usage: TokenUsage }
  | { type: "stopped"; term: Termination };
```

`messageId` 按轮生成（一轮里模型只出一条 assistant 消息）。到 ACP 的映射：

| 内部事件 / 状态 | ACP |
|---|---|
| `text_delta` | `session/update` 的 `agent_message_chunk`（带 `messageId`） |
| `tool_start` | `session/update` 的 `tool_call`：`toolCallId`、`title`、`name`、`kind`、`status: in_progress`、`rawInput` |
| `tool_end` 成功 | `tool_call_update`：`status: completed`；`write_file` 附 diff 内容，并带文件 `locations` |
| `tool_end` 失败 | `tool_call_update`：`status: failed`，内容为错误文本 |
| `usage`（上下文窗口大小已知时） | `usage_update`（`used`、`size`） |
| 终止 `completed` | `session/prompt` 响应 `stopReason: end_turn` |
| 终止 `max_turns` | `stopReason: max_turn_requests` |
| 终止 `aborted`（收到 `session/cancel`） | `stopReason: cancelled` |
| 终止 `error`、`loop_detected` | JSON-RPC error，消息带 AU-50 的原因链，`data` 里带 `reason` 与 `lastOutput` |

`kind` 由工具推断：`read_file` / `read_dir` / `read_skill` → `read`，`write_file` → `edit`，`run_shell` → `execute`，
搜索类 → `search`，其余 → `other`。

### 4.3 ACP server

子命令 `auriga acp`，用官方 SDK `@agentclientprotocol/sdk` 实现，按规范要求声明能力，不声明没实现的。

| 方法 | 规范要求 | 里程碑 | 说明 |
|---|---|---|---|
| `initialize` | 必须 | H2 | `protocolVersion: 1`；能力按实际实现声明 |
| `session/new` | 必须 | H2 | `cwd` 必须是绝对路径；`mcpServers` 在 H3 接入 |
| `session/prompt` | 必须 | H2 | 基线只保证 `text` 内容块 |
| `session/cancel` | 必须 | H2 | 接到现有的 `AbortController` |
| `session/update` | 必须 | H2 | 见 §4.2 |
| `session/request_permission` | 可选 | H2 | 见 §4.4 |
| `authenticate` | Registry 只收录支持认证的 agent | H2 | 认证即模型凭据：声明一个方法，指引配置 model-hub token |
| `session/list` / `session/load` / `session/resume` / `session/close` | 可选 | H3 | 依赖 §4.5 的会话存储；`session/load` 把事件日志回放成更新流 |
| 模型切换（Session Config Options 的 model 类别） | 可选 | H3 | 映射到 model-hub 的 alias |

一个进程可同时持有多个会话。ACP 的取消与错误语义以规范页为准；SDK 锁定 v1，v2 出正式版前不追。

### 4.4 权限

现状：`Permission.check` 是同步的，`DangerLevelPermission` 按「工具危险等级 ≤ 上限」放行，否则拒绝。

设计：

- `DefaultToolExecutor` 的权限裁决改为可等待（返回值或 Promise 都接受），同步实现不受影响。
- 新增 `ClientPermission`：超出 `--danger-level` 的调用不直接拒绝，而是发 `session/request_permission`，选项为
  `allow_once` / `allow_always` / `reject_once` / `reject_always`；被拒则回 `tool_error`。`allow_always` 的记忆由
  auriga 负责，作用域到会话结束。
- 没有客户端时行为不变（交互与 `-p` 模式仍是 fail-closed 拒绝）。
- 免确认开关：新增 `--dangerously-skip-permissions` 与 `--permission-mode bypassPermissions`，都是
  `--danger-level 3` 的别名；`--permission-mode default` 保持当前档位。

护栏：不认识的授权结果一律当拒绝；宿主可能自动放行权限请求，auriga 不能假设有人在看，默认值不因此放宽；
只执行被批准的那一次操作，命令或目标变了要重新请求。

### 4.5 会话

现状：只有显式的 `--log-file <path>` + `--resume`（布尔，从该文件续接），没有默认落盘，也没有会话 id。

设计：

- 会话存储：默认目录 `~/.auriga/sessions/<cwd 摘要>/<sessionId>.jsonl`，直接复用 `FileEventLog` 的 JSONL 格式。
  `-p` 与 ACP 模式默认落盘；显式传了 `--log-file` 时沿用现有语义，不影响 `--eval` 与 agent-ops。
- 会话 id 用 UUID。`--session-id <id>` 新建指定 id 的会话。
- `--resume` 不带值保持旧义；`--resume <id>` 按 id 续接；`--continue` 续接当前目录最近一次。
- `-p --json` 的结果对象增加 `session_id` 与 `usage`。

### 4.6 MCP 注入与环境变量

- `--mcp-config <file…>`：读 `{"mcpServers": {"<name>": {"command", "args", "env"}}}`，交给现有的
  `loadMcpServer` → `registerMcpTools`。
- ACP `session/new` 的 `mcpServers[]` 走同一个加载函数。只支持 stdio 方式，不声明 HTTP / SSE 能力。
- 工具子进程原样继承进程环境，不按变量名过滤。宿主靠 `MULTICA_TOKEN` 这类变量向 agent 交付任务身份，
  过滤会让 agent 调不了宿主的工具。
- MCP 的 `env` 与 `headers` 是凭据：不写日志、不进模型上下文、不出现在更新与错误里。

### 4.7 命令行基线

| 能力 | 惯例 | auriga 目标 | 现状 |
|---|---|---|---|
| 一次性运行 | `-p` | 已有 | 有 |
| 输出格式 | `--output-format text\|json\|stream-json` | 新增；`--json` 保留为 `--output-format json` 的别名 | 只有 `--json` |
| 分隔符 | `-- <prompt>` | 新增，`--` 之后一律当提示词 | 报 `unknown option: --` |
| 退出码 | 0 成功，非零失败 | 0 成功；1 运行未正常结束（`error`、`max_turns`、`loop_detected`、超时、中止）；2 用法或配置错误 | 失败也是 0 |
| 会话 | `--session-id`、`--resume [id]`、`--continue` | 见 §4.5 | 只有 `--log-file` + `--resume` |
| 模型 | `--model` | 映射到 model-hub 的 alias | 只有 `--model-config` |
| 权限 | `--permission-mode`、`--dangerously-skip-permissions` | 作为 `--danger-level` 的别名 | 只有 `--danger-level` |
| 工具注入 | `--mcp-config` | 见 §4.6 | 无 |
| 系统提示 | `--append-system-prompt` | 见 §4.9 | 无 |
| 上限 | `--max-turns` | 已有 | 有 |
| 工作目录 | `-C` / `--cwd` | 已有 | 有 |
| 自检与更新 | `doctor`、`update` | 新增 | 无 |
| 版本 | `--version` | 保持 `x.y.z` | 有 |

`--eval` 的退出码保持现状（0 全过、1 有失败、2 用法错误）。

### 4.8 事件流输出

`--output-format stream-json`：stdout 每行一个 JSON 对象，内容就是 ACP 的 `session/update`（`sessionId` + `update`），
最后一行是 `{"stopReason": …, "usage": …}`。这样 ACP 适配器与命令行输出共用一套编码，只测一次。
Grok CLI 也是这个做法（它的流式格式即一行一条 ACP 更新）。

`--input-format stream-json`（多轮）在 H3 定义，与 `--session-id` 配套。

### 4.9 上下文与技能

- 自动读取 `AGENTS.md`：当前目录向上到 git 根，外加 `~/.auriga/AGENTS.md`；由上下文装配层注入系统提示。
- 技能自动发现：`<git 根>/.agents/skills/` 与 `~/.agents/skills/`，与显式 `--skills` 并存（后者优先）。
  `SKILL.md` 的 frontmatter 解析已有。
- `--append-system-prompt <text>`：追加在 auriga 自有指令之后；ACP 的会话系统提示（append 模式）走同一入口。
- 优先级：自优化沉淀的版本化 prompt（`--prompt-file`）是基底，其上是 `AGENTS.md`，再上是宿主追加的提示。
  RSI 主线依赖版本化 prompt 生效，这条规则要有单测。

### 4.10 hooks

配置放 `~/.auriga/settings.json`，事件名沿用 Claude Code 的 hooks，便于宿主复用现有脚本：

| 事件 | 触发点（现有挂点） |
|---|---|
| `SessionStart` | `beforeRun` |
| `UserPromptSubmit` | `beforeTurn` |
| `PreToolUse` | 工具 intent（执行前，可返回裁决） |
| `PostToolUse` | 工具 settled |
| `Stop` | `afterRun` |

事件 JSON 走 stdin；`PreToolUse` 可输出裁决。实现上是一个读配置的内置插件，走现有 `PluginHost`。裁决的具体字段
以 Orca 的 `~/.orca/agent-hooks/claude-hook.sh` 为兼容样本，实现时核对。

### 4.11 发布、自检与登记

- **包**：沿用 `@bayjf/auriga`（HR-06）。去掉 `private`，加 `files: ["dist"]` 与发布前检查，`bin` 不变。
- **Node 版本**：GUI 宿主解析到的 node 可能低于 22（本机是 20.20.2）。H1 用 CI 矩阵实测 20 / 22 / 24，
  把 `engines` 下调到实测可用的下限，至少保证 `--version`、`--help` 与 ACP 握手在低版本可用。
- **`auriga doctor`**：检查 node 版本、模型配置是否就绪（不打印 token）、会话目录可写、`--mcp-config` 可解析；
  全部通过退出 0，否则 1。
- **`auriga update`**：对 npm 安装执行 `npm i -g @bayjf/auriga@latest`，打印前后版本。
- **ACP Registry 条目**（示意，版本号随发布）：

```json
{
  "id": "auriga",
  "name": "Auriga",
  "version": "0.2.0",
  "description": "可审计的自优化 coding agent harness",
  "repository": "https://github.com/bayernjf/auriga",
  "authors": ["bayernjf"],
  "license": "<待拍板>",
  "license_url": "https://github.com/bayernjf/auriga/blob/main/LICENSE",
  "distribution": { "npx": { "package": "@bayjf/auriga@0.2.0", "args": ["acp"] } },
  "icon": "<icon.svg 的 CDN 地址>"
}
```

## 5. 落地方案

六个里程碑，前三个是主干，后三个可穿插。每个里程碑对应 handoff 待办表的一行。

| 里程碑 | 待办 | 内容 | 验收标准 | 规模 |
|---|---|---|---|---|
| H1 命令行基线 | AU-54 | 退出码；`--`；`--output-format text\|json`；`doctor`；包可发布（`npm pack` 只含 `dist`）；CI 矩阵 20 / 22 / 24 | 单测覆盖 0 / 1 / 2 三类退出码；真实模型指向死端口时退出 1；`npm pack` 产物用 `npx <tgz> --version` 可跑；agent-ops 的调用方式回归通过 | 小 |
| H2 ACP server | AU-55 | `auriga acp`：`initialize`、`session/new`、`session/prompt`、`session/cancel`、`session/update`、`session/request_permission`、`authenticate` | 用官方 SDK 的客户端侧写集成测试（mock 模型）：握手 → 建会话 → 提示 → 收到文本块与工具调用 → `end_turn`；取消 → `cancelled`；权限请求往返；模型失败 → JSON-RPC error。真实模型冒烟一轮 | 中 |
| H3 会话、注入、多轮 | AU-56 | 会话存储与按 id 续接；ACP `session/list` / `load` / `resume` / `close`；`--mcp-config` 与 ACP `mcpServers`；`--model`；`stream-json` 输出与输入 | ACP 客户端断开重连后 `session/resume` 上下文一致；`--mcp-config` 指向 `tests/fixtures/mcp-mock-server.mjs` 后工具可调用；shell 工具里读得到名字含 `TOKEN` 的环境变量 | 中偏大 |
| H4 上下文与技能 | AU-57 | `AGENTS.md`；`.agents/skills` 自动发现；`--append-system-prompt`；ACP 会话系统提示 | 不传 `--skills` 也能发现技能；系统提示含 `AGENTS.md` 内容；优先级规则有单测，版本化 prompt 仍生效 | 小到中 |
| H5 hooks | AU-58 | `settings.json` 的 hooks 与五个事件 | 注册一个把事件写到文件的 hook，跑一轮后文件按序出现五类事件；`PreToolUse` 返回拒绝时工具不执行 | 小 |
| H6 登记与上游 | AU-59 | 发布；ACP Registry 提 PR；Multica、Orca 的上游沟通 | Registry 条目可见，至少一个第三方 ACP 客户端能从 Registry 启动 auriga 完成一轮对话 | 代码小，取决于外部响应 |

每个里程碑是一个独立迭代：功能提交自带测试，文档另提，提交前过验证门（typecheck + test + build）。
H6 的对外动作（发布、提 PR、提 issue）每一项都单独取得授权后再做。

## 6. 风险与对策

| 风险 | 对策 |
|---|---|
| ACP 还在演进（v2 Preview） | 用官方 SDK、锁 v1、只声明已实现的能力；升级 SDK 时跑 H2 的集成测试 |
| 宿主自动放行权限请求，无人盯着 | 默认值不放宽；不认识的授权结果当拒绝；只执行被批准的那一次操作 |
| 宿主递来的 MCP 配置能启动进程 | 只按声明的 `command` + `args` 启动，不过 shell；凭据不落日志 |
| 上游名单是对方的人工决定 | 先满足入场条件再提；ACP Registry 是最开放的渠道，优先 |
| Node 版本碎片化 | CI 矩阵 + `doctor` 明确报出 node 版本问题 |
| 与 RSI 主线抢时间 | H1 很小且独立，先做；其余由 owner 排期（见 §8） |

## 7. 与 RSI 主线的关系

RSI 仍是 auriga 的长期定位，不因本方案改变。建议顺序：H1 立即做（小、独立，并且修掉一个真实的假成功隐患——
失败退出码是 0）；然后回到 RSI 主线（`--improve` 接采样运行器）；H2、H3 排在其后；H4、H5 穿插。
这只是建议，先后由 owner 拍板。

## 8. 待拍板（owner）

1. **排期**：宿主接入与 RSI 主线谁先，是否按 §7 的建议。
2. **许可证**：ACP Registry 必填，仓库目前没有 LICENSE 文件。
3. **npm 发布**：是否公开发布；`@bayjf` scope 能否公开，不能则改用无 scope 的包名。
4. **Claude Code 兼容桥**：是否为尽快进入 Multica 而兼容其无头协议（`claude` 族）。建议不做主路径，等上游支持
   通用 ACP 或新增 `auriga` 族；若要短期验证，再做一个只覆盖 Multica 实际用到的开关的桥。
5. **PRD 决策基线**：HR-05 定了「M1 只 CLI」，本方案把 ACP 提前。是否接受 PRD v0.2 的 HR-09 与 ADR-0009。
6. **对外身份**：Registry 的名称、一句话描述、图标。
