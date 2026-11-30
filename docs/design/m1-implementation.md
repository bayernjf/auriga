# auriga M1 实现方案（施工图）

> 状态：**v0.1**。Step 4 编码前的施工图：工程脚手架 / 内置工具语义 / CLI 形态 / ModelAdapter 接入 / loop 检测器。
> 模块拆分见 [`agent-loop.md`](./agent-loop.md)；接口 `Tool/ToolCall/ToolResult/Termination` 以该文为准。

## 1. 工程脚手架

```
src/
├── types.ts                 # M1-1 核心类型
├── session.ts               # M1-2 Session / ContextAssembler
├── tools/
│   ├── registry.ts          # M1-3 ToolRegistry
│   ├── builtin/
│   │   ├── read-file.ts
│   │   ├── write-file.ts
│   │   └── run-shell.ts
│   └── executor.ts          # M1-4 ToolExecutor + truncateOutput
├── model/
│   ├── adapter.ts           # M1-5 ModelAdapter 接口
│   ├── mock.ts              # mock 适配器（测试/无网跑通）
│   └── openai.ts            # OpenAI 兼容适配器（model-hub 后接）
├── loop/
│   ├── loop.ts              # M1-6 runAgentLoop
│   └── loop-detector.ts     # M1-8 loop 检测器（待拍板）
└── cli.ts                   # M1-7 CLI 入口
test/
├── tools.test.ts
├── loop.test.ts             # 死循环保护
└── e2e.test.ts              # 空目录闭环验收
```

**脚本**（对齐 AGENTS.md 验证门）：

```json
{
  "type": "module",
  "scripts": {
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "build": "tsc -p tsconfig.build.json"
  }
}
```

**运行时依赖：M1 几乎为零**——`run_shell` 用 Node 内置 `child_process`、模型调用用 Node 22 内置 `fetch`、argv 手写解析。不引 node-pty（M2 交互式 shell 才用）、不引 commander（只有两个参数）。dev 依赖仅 `typescript` + `vitest` + `@types/node`。

## 2. 内置 3 工具语义（含路径安全）

**统一路径安全（M1 最小，M4 再上分级沙箱）**：所有文件路径 `path.resolve` 后必须落在 `cwd` 内，否则 fail-closed 返回 `error`。symlink 逃逸 M1 不防，留 M4。

| 工具 | 参数 | 行为 | ToolResult |
|---|---|---|---|
| `read_file` | `{ path }` | 读文件，超 8K 截断（留头尾） | `ok=true, output=内容, truncated` |
| `write_file` | `{ path, content }` | 写文件（覆盖） | `ok=true, output=写入路径+字节数` |
| `run_shell` | `{ command }` | `spawn(command, { shell:true, cwd, timeout:30s })` | `ok=(exitCode===0), output=stdout+stderr, error` 含退出码 |

- 路径越界、工具抛错、超时 → `ok=false` + 结构化 `error`，不崩内核（fail-closed）。
- `run_shell` 输出合并 stdout/stderr，统一走 8K 截断（ADR-0004）。

## 3. M1 CLI 最小形态

| 模式 | 命令 | 行为 |
|---|---|---|
| 交互式 | `auriga "<目标>"` | 流式输出模型文本；工具调用回显 `→ run_shell: npm test`；结果截断显示。**M1 不做 diff 高亮**，只显示改动的文件路径（diff 高亮留 M2） |
| 非交互 | `auriga -p "<目标>"` | stdout 只输出最终结果：`lastOutput` + 终止原因（对齐 codebuddy `-p`，供 agent-ops 调度） |

- argv 手写解析：`-p` 或第一个非 flag 参数为目标；`--max-turns` / `--max-output-tokens` 可选覆盖（ADR-0003/0004 可配置）。

## 4. ModelAdapter 接入（mock-first，已拍板）

- **M1 先接 mock 适配器跑通**（返回预设 assistant 消息），真实 model-hub 后接，不阻塞编码。
- `openai.ts` 用 Node 内置 `fetch` 走 OpenAI 兼容协议：`POST {base}/chat/completions`，body `{ model, messages, tools }`。
- 鉴权走 env（`MODEL_HUB_BASE_URL` / `MODEL_HUB_API_KEY` / `MODEL_NAME`），密钥不进代码、不进日志、不进证据。

## 5. loop 检测器（已拍板纳入）

- 记录最近 3 轮的 assistant 输出签名（`文本 + toolCalls 名称与参数` 的归一化哈希）；连续 3 轮签名相同 → 强停 `reason=loop_detected`。
- 与 MAX_TURNS=50 互补：前者防"每轮相同"，后者防"每轮不同但永不收敛"。
- 已固化进 ADR-0003 护栏；M1-8 加 mock 测试（实现约 30 行）。

## 6. 实施顺序（Step 4 commit 切分，英文原子提交）

1. `chore: scaffold m1 project structure`
2. `feat: add core types`（M1-1）
3. `feat: add session and context assembler`（M1-2）
4. `feat: add tool registry and builtin tools`（M1-3）
5. `feat: add tool executor with output truncation`（M1-4）
6. `feat: add model adapter (mock + openai)`（M1-5）
7. `feat: add agent loop`（M1-6）
8. `feat: add cli entry`（M1-7）
9. `test: loop protection and e2e acceptance`（M1-8）

每个 commit 后跑 `npm run typecheck && npm test && npm run build`。

## 7. M1 硬验收（不变）

空目录「读 README → 改文件 → 跑命令 → 完成」全程无人工干预；超 50 轮强停留四样证据（原因/轮数/最后输出/产物位置）。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-30 | v0.1 首版：脚手架 + 工具语义 + CLI 形态 + ModelAdapter mock-first + loop 检测器方案 + commit 切分 |
