# auriga M1 设计：agent loop 最小闭环

> 状态：**v0.1（Step 3 任务拆分）**。M1 = agent loop + 工具协议 + 3 工具 + CLI。
> 决策依据：ADR-0001～0008；正式 PRD `docs/prd/PRD.md`；架构矩阵 `docs/design/architecture.md`。
> 技术栈：TypeScript（严格全开）+ Node ≥ 22 + ESM（import 带 `.js`）。

## 0. M1 一句话验收

```
一个 goal 进来 → 读文件/跑命令/改文件 → 模型不再调工具就结束 → 超 50 轮强停留证据
```

## 1. 模块总览与依赖

```
M1-1 核心类型（零依赖）
   ↓
M1-2 Session/Context ──┐
M1-3 Tool 注册表 ──────┼──→ M1-6 loop 主循环 ──→ M1-7 CLI 入口
M1-4 工具执行器 ───────┤        ↑
M1-5 ModelAdapter ─────┘        │
M1-8 死循环保护 + M1 验收测试 ←─┘（用 mock model 测 loop）
```

## 2. 模块拆分（可执行粒度）

### M1-1 核心类型（types）

零依赖，所有模块的公共协议。

```ts
type Role = "system" | "user" | "assistant" | "tool";

interface Message {
  role: Role;
  content: string;
  toolCalls?: ToolCall[];        // assistant 可带；数组预留并行（ADR-0002）
  toolCallId?: string;            // tool 角色消息关联的调用 id
}

interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

interface ToolResult {
  ok: boolean;
  output: string;                 // 已截断
  truncated: boolean;             // ADR-0004 截断标记
  error?: string;
}

type TerminationReason = "completed" | "max_turns" | "loop_detected" | "error";

interface Termination {
  reason: TerminationReason;
  turns: number;                  // 已执行轮数
  lastOutput: string;             // 最后输出
  artifactPath?: string;          // 产物位置
}
```

**验收**：类型编译通过；`Termination` 四字段与 ADR-0003 一致。

### M1-2 Session / Context

```ts
interface SessionConfig {
  maxTurns: number;               // ADR-0003，默认 50，0/负数回退 50
  maxOutputTokens: number;        // ADR-0004，默认 8000
  cwd: string;
}

interface Session {
  id: string;
  config: SessionConfig;
  messages: Message[];            // 全量历史（ADR-0001 全量回喂）
  turns: number;
}

// 上下文装配接口（M1 全量；未来压缩/repo map 换实现，内核不动，ADR-0005 扩展点）
interface ContextAssembler {
  build(session: Session, tools: Tool[]): Message[];
}
```

**职责**：持有会话状态 + 装配 system 提示、工具定义、全量消息。

**验收**：`build()` 输出 = system + 工具定义 + 全量 messages；无压缩、无截断（截断只在工具输出层）。

### M1-3 Tool 注册表

```ts
interface ToolContext {
  cwd: string;
  // 未来扩展点（M4 权限档位 / M3 证据收集器），M1 只放 cwd
}

interface Tool {
  name: string;
  description: string;
  inputSchema: object;            // JSON Schema（对齐 MCP，ADR-0006）
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}

interface ToolRegistry {
  register(tool: Tool): void;
  get(name: string): Tool | undefined;
  list(): Tool[];
  isAllowed(name: string): boolean;   // 白名单，fail-closed
}
```

**内置 3 工具**：`read_file`（读文件）、`write_file`（写文件）、`run_shell`（跑命令）。

**验收**：未注册工具 `get()` 返回 undefined、`isAllowed()` 返回 false（fail-closed）；3 个内置工具已注册。

### M1-4 工具执行器（含 8K 截断）

```ts
interface ToolExecutor {
  run(call: ToolCall, ctx: ToolContext): Promise<ToolResult>;
}

// ADR-0004：留头尾、中段省略、标 [truncated]
function truncateOutput(text: string, maxTokens: number): { output: string; truncated: boolean };
```

**验收**：超长输出被截断、头尾保留、中段省略、`truncated=true`；`maxTokens` 可配置（ADR-0004 护栏）。

### M1-5 ModelAdapter（OpenAI 兼容）

```ts
interface ModelAdapter {
  generate(messages: Message[], tools: Tool[]): Promise<Message>;
}
```

**职责**：把消息 + 工具定义发给模型，返回 assistant 消息（可能带 `toolCalls`）。M1 接本机 model-hub（OpenAI 兼容协议）；流式输出放 CLI 层体验增强，不影响内核接口。

**验收**：mock 适配器可替换真实适配器（ADR-0005 扩展点）；`tools` 以 JSON Schema 传给模型。

### M1-6 loop 主循环（内核）

```ts
interface LoopDeps {
  assembler: ContextAssembler;
  model: ModelAdapter;
  registry: ToolRegistry;
  executor: ToolExecutor;
  config: SessionConfig;
}

async function runAgentLoop(goal: string, deps: LoopDeps): Promise<Termination>;
```

**伪代码**：

```
turns = 0
loop:
  messages = assembler.build(session, tools)      // 全量回喂（ADR-0001）
  msg = model.generate(messages, tools)           // 调模型
  session.messages.push(msg)
  turns += 1
  if msg.toolCalls 为空 → return completed        // 模型不再调工具
  call = msg.toolCalls[0]                          // 串行，取第一个（ADR-0002）
  if !registry.isAllowed(call.name) → fail-closed  // 白名单
  result = executor.run(call, ctx)                // 执行 + 截断（ADR-0004）
  session.messages.push({ role:"tool", toolCallId:call.id, content:result.output })
  if turns >= maxTurns → return max_turns         // 强停（ADR-0003）
  if loopDetected(lastOutputs) → return loop_detected  // 建议，见 §6
```

**验收**：goal → 读/改/跑 → completed；超 50 轮返回 `max_turns` 且带 `Termination` 四字段；未注册工具零调用。

### M1-7 CLI 入口

```ts
// auriga "<目标>"   交互式：流式文本 + 工具步骤回显 + diff 高亮（基础 TUI）
// auriga -p "<目标>" 非交互：只输出最终结果（对齐 codebuddy -p，供 agent-ops 调度）
```

**验收**：两种模式都能跑通一个 goal；`-p` 模式下 stdout 输出最终结果 + 终止原因。

### M1-8 死循环保护 + M1 验收测试

- `max_turns` 强停：mock 模型恒返回同一 tool call → 第 50 轮强停、`reason=max_turns`。
- loop 检测（见 §6 待拍板）：mock 模型连续返回相似文本 → 强停、`reason=loop_detected`。
- `Termination` 四字段完整性。
- 8K 截断头尾保留。
- 白名单 fail-closed。
- **E2E**：空目录「读 README → 改文件 → 跑命令 → 完成」全程无人工干预。

## 3. 构建顺序（依赖拓扑）

1. M1-1 types → 2. M1-2 Session/Context → 3. M1-3 Tool 注册表 → 4. M1-4 工具执行器 → 5. M1-5 ModelAdapter → 6. M1-6 loop → 7. M1-7 CLI → 8. M1-8 测试（mock model）。

## 4. M1 整体硬验收

- 空目录里「读 README → 改文件 → 跑命令 → 完成」全程无人工干预。
- 超 50 轮强停并留下四样：终止原因 + 已执行轮次 + 最后输出 + 产物位置。

## 5. 与 ADR 对应

| 模块 | 对应 ADR |
|---|---|
| M1-2 全量回喂 | ADR-0001 |
| M1-3/6 串行 + 白名单 | ADR-0002、ADR-0006 |
| M1-6/8 轮次上限 + 终止证据 | ADR-0003 |
| M1-4 截断留头尾 | ADR-0004 |
| M1-3/5 扩展点 | ADR-0005 |

## 6. loop 检测器（已拍板纳入）

- 连续 3 轮 assistant 输出签名（文本 + toolCalls 名称与参数）相同即强停、`reason=loop_detected`（2026-11-30 拍板，见 ADR-0003）。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-30 | v0.1 首版：8 模块拆分 + 接口 + 依赖 + 验收；loop 检测器列为待拍板 |
