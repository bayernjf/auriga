# auriga CLI/TUI UX 评审（2026-12-01）

> 范围：`src/cli.ts`、`src/cli/args.ts`、`src/cli/improve.ts` 的交互式/非交互式命令行体验。
> 方法：`ui-ux-pro-max`（键盘/反馈/错误就近）、`redesign-existing-projects`（内容与状态真实性）。
> 边界：auriga 没有自定义图形界面；本次“UI/UX”指 CLI 的可发现性、反馈、错误恢复与可自动化性。未实际运行长任务。

## 结论

auriga 的 CLI 是“能用的工程工具”，但不是“好用的产品”：没有 `--help`，帮助文本是一行 500+ 字符的 usage；交互模式没有提示符，流式输出与工具事件混在一起；出错时能给出原因，但错误路径的下一步不够清楚。非交互模式的 mock 防误用设计很好，值得保留。

## 发现

| 编号 | 优先级 | 问题 | 证据 | 影响 | 建议 | 验收 |
|---|---|---|---|---|---|---|
| AU-01 | P1 | `--help` 不存在，会被当成 goal 执行 | `parseArgs` 仅识别已知 flag，未知参数进入 `rest`；`--help` 未处理；只有无 goal 时打印一行 usage | 用户按惯例执行 `auriga --help` 会启动一次任务（可能是 mock demo），而不是看帮助 | 增加 `--help/-h` 分支，输出分节帮助；未知 `--*` 参数报错并提示 `--help` | `auriga --help` 退出码 0，打印命令/示例/环境变量；`--unknown` 退出码 2 |
| AU-02 | P1 | 交互模式无提示符，输入时机不明确 | `runInteractive` 打印“type to steer…”，随后 `onDelta` 直接 `stdout.write(text)`，工具开始 `\n→ name`；没有 `auriga>` 或状态行 | 用户不知道何时该输入；流式文本与自己的输入混在一起；多轮后难以区分 | 增加固定提示符/状态行（如 `auriga ›`），流式输出前换行；工具事件用统一前缀；结束时打印摘要与下一步 | 交互模式始终有可见提示符；用户输入不回显到模型输出中 |
| AU-03 | P2 | 帮助文本单行、无示例、无分组 | `src/cli.ts` usage 一行包含全部 flag；无 `--help` 分节；无常用示例 | 新用户需逐段拆解；难以发现 `--improve`/`--dream` 的组合约束 | 用分节帮助：基础、交互、改进、记忆、模型、示例；每个 flag 一行说明 + 默认值 | `--help` 输出 ≤80 列，含 3 个典型示例 |
| AU-04 | P2 | 长任务无进度/阶段反馈（非交互模式） | `--print` 只输出最终 `lastOutput` 与 `[reason] turns=N` 到 stderr；无阶段/工具进度 | CI 日志长时间空白，无法判断卡住还是运行中；排障困难 | 增加 `--progress`（stderr 人类可读）与 `--quiet`；默认非交互保持机器友好，但提供 `--verbose` 工具事件 | CI 可选择进度输出；默认 stdout 仍只有结果，便于管道 |
| AU-05 | P2 | 错误信息缺少“下一步” | 模型未配置时输出“configure one of...”较完整；但 `--improve`/`--dream` 的缺参错误只说 requires，未给示例 | 用户需回 README 查找命令组合 | 每条错误追加一行可复制示例；缺模型时给出最小 env 组合 | 错误信息含“原因 + 修复命令 + 文档路径” |
| AU-06 | P2 | 无 `--json` 机器可读摘要 | 非交互输出为纯文本 `[reason] turns=N`；无结构化结果 | 上层编排需解析自然语言；难以稳定集成 | 增加 `--json` 输出 `{reason, turns, lastOutput, logFile?}`；stdout 只放 JSON | `--json` 可被 `jq` 解析；退出码语义不变 |
| AU-07 | P2 | 交互式 Readline 无历史/多行 | 使用 `node:readline` 默认，无历史文件、无多行编辑、无快捷键说明 | 长 prompt 输入体验差；重复输入无法回溯 | 增加历史（`~/.auriga/history`）、`Ctrl+C` 二次确认退出、`/help` 斜杠命令 | 上下键可回溯历史；Ctrl+C 不丢当前会话 |
| AU-08 | P2 | 权限拒绝/危险操作的 CLI 反馈需确认 | `DangerLevelPermission` 在执行层拦截，但 CLI 未统一展示“被拒绝的原因与如何调整 `--danger-level`” | 用户只看到工具失败，不知道是权限策略 | 工具失败时区分“权限拒绝”与“执行错误”，给出当前 danger level 与调整建议 | 拒绝信息含 policy 原因与可操作建议 |

## 正面证据

- 非交互模式检测到 mock 且未显式 `--mock` 时拒绝运行，避免 CI 假成功；错误信息明确列出三种模型配置方式。
- `--improve` 缺 `--log-file`、`--dream` 缺日志路径时给出具体原因与退出码 2。
- 交互模式支持运行中 steering 与完成后 follow-up，符合 agent 工作流。
- 工具开始/结束用 `→`/`✓`/`✗`，在纯文本终端可读。

## 建议实施顺序

1. **AU-01 `--help`**：最高性价比，直接消除误执行风险。
2. **AU-02 提示符/输出分层**：交互体验的核心。
3. **AU-03/AU-05 帮助与错误可操作化**。
4. **AU-04/AU-06/AU-07/AU-08**：进度、JSON、历史、权限反馈。

## 待确认

- auriga 的目标用户是“终端熟练开发者”还是“通用办公用户”？若后者，AU-02/AU-07 的交互投入需要加大；若前者，可保持纯文本，但仍需 `--help`。
- 是否要提供 TUI（全屏）？当前无；在全屏 TUI 前，先把 CLI 基础体验补齐。

## 修复记录（2026-12-02）

状态：AU-01～AU-08 已完成。

| 编号 | 状态 | 实现 | 验收证据 |
|---|---|---|---|
| AU-01 | 完成 | `parseArgs` 识别 `-h/--help`；未知 `-` 开头参数记入 `unknownOption`；`main` 在加载模型前处理帮助与未知参数，无 goal 时把分节帮助写到 stderr 并退出 2 | `node dist/cli.js --help` 退出 0；`node dist/cli.js --unknown` 退出 2，输出 unknown option 与 `auriga --help` 提示 |
| AU-02 | 完成 | 交互模式固定 `auriga ›` 提示符；模型流式文本前加 `[model]`；工具事件统一 `[ tool ] → name`；每轮结束打印 `[auriga] reason · turns`；读取行与模型输出分层 | PTY 实测提示符可见；`/help` 后提示符恢复；`/exit` 正常退出 |
| AU-03 | 完成 | 分节帮助：Usage/Run/Model/Output/Context and improvement/Help/Examples/Docs；每项含说明与默认值；4 个典型示例 | `--help` 输出无超过 80 列的行；包含 `--json`、`--progress`、`--improve`、`--dream` 示例 |
| AU-04 | 完成 | 新增 `--progress`（stderr 输出 start、tool、✓/✗）、`--verbose`、`--quiet`；默认 stdout 仍只有最终结果；`--quiet` 也抑制进度 | `-p --mock --json --quiet` stderr 0 字节；`-p --mock --progress --danger-level 1` 输出阶段事件 |
| AU-05 | 完成 | 模型解析失败、`--improve` 缺 `--log-file`、`--dream` 缺日志路径三类错误均附“原因 + 可复制示例 + 文档路径”；模型未配置提示列出三种配置方式 | `--improve`/`--dream` 错误含示例与 `docs/iteration/2026-12-01.md`；mock 防误用提示含 model setup hint |
| AU-06 | 完成 | `--json` 输出 `{reason,turns,lastOutput,logFile}`；stdout 只放 JSON；退出码语义不变 | Python `json.load` 解析成功，键为 `lastOutput/logFile/reason/turns` |
| AU-07 | 完成 | 保留 history 与 `/help`；新增反斜杠续行多行编辑器（`\` 结尾进入 `... `，其余行提交整段）；`LoopDeps.signal` 贯穿 model fetch 与 `run_shell`，运行中首次 Ctrl+C 提示、二次 abort 当前 turn（`reason=aborted`），空闲时二次 Ctrl+C 退出 | PTY 实测 `first line \` → `... second line` 合并为一次输入并跑完；慢模型 PTY 二次 Ctrl+C 输出 `aborted · 0 turn(s)`；36 文件 215 测试通过 |
| AU-08 | 完成 | `permissionHint` 识别 `danger level`/`denied by permission`，解析所需等级并给出 `--danger-level N` 建议；进度输出对相同建议去重 | `--progress --danger-level 1` 对 D3 工具输出一次 `current maximum is D1 ... rerun with --danger-level 3` |

验证命令与结果：

- `npm run typecheck`：通过。
- `npm run build`：通过。
- `npm test`：34 个测试文件、208 个测试全部通过（新增 3 个参数解析测试）。
- `node dist/cli.js --help`：退出 0，帮助文本 ≤80 列。
- `node dist/cli.js --unknown`：退出 2。
- `node dist/cli.js -p --mock --json --quiet ...`：stdout 为可解析 JSON，stderr 为空。
- PTY：`auriga ›`、`/help`、`/exit`、history 文件写入均实测通过。

保留项：多行输入与运行中二次 Ctrl+C 中止已由 AU-07 关闭（见下节），无剩余实现项。

### AU-07 多行与运行中中止（2026-12-02）

- 多行：`appendInputLine` 以“行尾单个反斜杠”为续行符，`composedText` 保留中间换行；CLI 在续行时显示 `... `，提交后作为一条 steering/goal 消息。纯函数覆盖 4 例（单行、续行、转义反斜杠、空续行）。
- 中止：`LoopDeps` 增加 `signal?: AbortSignal`，`runAgentLoop` 在 turn 边界、model 调用、tool settle 后检查；`OpenAIAdapter`/`ModelHubAdapter` 把 signal 传入 `fetch`；`ToolContext` 增加 signal，`run_shell` 收到 abort 时 `SIGTERM` 子进程并返回 `aborted by user`。
- Ctrl+C：运行中首次只提示，二次 `AbortController.abort()`；空闲时仍是二次退出。终止原因新增 `aborted`，失败分类视为非失败，不触发自我改进。
- 验收：`npm run typecheck`、`npm run build` 通过；`npm test` 36 文件 215 测试通过；PTY 实测多行合并输入与慢模型二次 Ctrl+C 中止。
