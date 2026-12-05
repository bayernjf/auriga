# auriga

自有 Harness 产品（Auriga）：通用 agent harness / 执行引擎。

## 定位

- 大模型 + 工具调用循环 + 终端 / 文件系统 / 浏览器执行的执行引擎（对标 Claude Code / Codex / OpenCode / 豆包 CLI）。
- 分类 Tier 0（自研）。
- 定位与技术栈已拍板（HR-02 / HR-04，2026-11-30）：先做通用终端 coding agent harness，from scratch 全自研，参考 Pi / Hermes / OpenCode / Claude Code / Codex / 豆包 CLI 的设计；决策记录见 [`handoff.md`](./handoff.md) 的 AU-01 / AU-02 与 [`AGENTS.md`](./AGENTS.md)。

## 状态

- 版本 0.1.0；主线 M0–M6 已闭环，RSI 的 L4/L5 两层 + 插件系统 + MCP client + Skill + 沙箱分级 D0–D3 + 流式输出 + Dream 记忆 + 接入 Runtime 均已落地；宿主接入（HR-09）的 H1 命令行基线与 H2 ACP server 已完成（H3 起补会话存储与 MCP 注入）。
- 验证：`npm run typecheck`、`npm test`（56 文件 / 471 项）、`npm run build` 全绿；Node 20.20.2 / 22.23.1 / 24.22.2 三版本均通过。
- 当前定位：通用终端 coding agent harness；长期目标为可审计的自优化闭环（严格 RSI 的 eval 与回滚门槛已具备；eval 判分器已升级为行为断言，结果已可诊断、可对比、可多次采样，当前主线是让 `--improve` 跑在真实仓库集上，见 handoff §迭代路线图 P0）。
- 详细进度与待办见 [`handoff.md`](./handoff.md)；讨论底稿见 `bayjf/docs/tier0/Tier0-自有Harness产品-讨论-2026-11-30.md`。

## 开发

需要 Node ≥ 20.3（`engines`；开发与 CI 用 22）。ESM，import 路径带 `.js` 后缀。

```bash
npm run typecheck
npm test
npm run build
```

打包：`npm pack` 只收 `dist/`（外加 npm 必带的 `package.json`、`README.md`），`prepack` 会先构建一次；`private: true` 留到发布里程碑再去掉。

## 命令行

无头模式（`-p`）的退出码是给集成方看的契约：

| 退出码 | 含义 |
|---|---|
| 0 | 运行正常结束 |
| 1 | 运行未正常结束（模型失败、超时、达到轮数上限等） |
| 2 | 用法或配置错误（未知 flag、非法取值、缺值、两者冲突、显式配置文件不存在） |

- `--`：之后的 token 一律当提示词，`auriga -p -- "say --hi"` 不再报 `unknown option`。
- `--output-format text|json`：`json` 输出单个 JSON 对象（`reason` / `turns` / `lastOutput` / `logFile`），`text` 输出纯文本；`--json` 是 `json` 的别名，两者同时给且不一致时退出 2；`stream-json` 随 H3 提供。
- 免确认开关：`--dangerously-skip-permissions` 与 `--permission-mode bypassPermissions` 等价 `--danger-level 3`；`--permission-mode default` 保持当前档位，其他取值退出 2。
- `auriga doctor`：逐项检查 Node 版本对 `engines`、模型配置来源与 endpoint（不打印 token）、会话目录 `~/.auriga/sessions` 是否可写；有失败退出 1。
- `auriga acp`：以 stdio 服务 ACP v1——`initialize`、`session/new`、`session/prompt`、`session/cancel` 与 `session/update` 流；stdout 只写 ACP 消息，诊断走 stderr。默认 `--danger-level 0`（只读），D1 及以上的工具调用交给客户端的 `session/request_permission` 裁决（四个选项：本次允许 / 本会话总是允许 / 本次拒绝 / 本会话总是拒绝；任何非明确放行都按拒绝处理），`--danger-level 3` 或免确认开关时不问。握手声明 `authMethods: [model-config]`，`authenticate` 只能确认模型配置可用，不会替用户登录。prompt 接受 `text` 与 `resource_link` 两种内容块；工具调用以 `tool_call` / `tool_call_update` 上报，写文件带 diff，路径一律绝对；失败的运行回 JSON-RPC error 而不是 `stopReason`。没实现的能力一律不声明（图片 / 音频 / 内嵌上下文 prompt、MCP server、会话加载与续接等），客户端发来未声明的门控方法回 `-32601`。
- `auriga doctor --acp`：另起一个 `auriga acp` 子进程完成握手，打印协议版本与声明的能力；握手失败时 `[fail]` 且退出 1。
- `auriga update`：已占位，退出 2 并指向 H6。

## 模型配置

解析顺序：`MODEL_HUB_URL` + `MODEL_HUB_TOKEN` → `MODEL_HUB_BASE_URL` + `MODEL_HUB_API_KEY` + `MODEL_NAME` → `--model-config` → `~/.auriga/model.json` → mock（`-p` 模式拒绝隐式 mock，演示需显式 `--mock`）。

本地默认走 model-hub：`~/.auriga/model.json` 为 hub 形态（`hubUrl=http://127.0.0.1:8791`，`model:"code"`），当前 alias `code` 投影到 Ark Plan 的 `ark-code-latest`，`evolving` 为 `doubao-seed-evolving`（fallback）。

可选字段 `requestTimeoutMs`（正整数，毫秒）：单次模型请求的上限，含流式响应体；缺省 600000（600 秒），`0` 表示不设上限。到点报 `model request timed out after Nms`。

## 评估（eval）

`auriga --eval <set.json>` 用真实模型跑一套用例，输出通过率与成本（轮数 / 耗时 / token）的 JSON 报告；有用例未通过时退出码为 1。

```bash
auriga --eval evals/hard.json --eval-timeout 1800000 --eval-retries 1 \
  --eval-out .auriga/baseline.json          # 同时落盘，报告带 settings
auriga --eval evals/hard.json --eval-compare .auriga/baseline.json   # 对照基线：verdict + 逐例 delta
auriga --eval evals/hard.json --eval-runs 5 --eval-out .auriga/baseline.json   # 每个用例采样 5 次
```

- 真实仓库集加 `--eval-repo . --eval-link node_modules`：每个用例在独立的 git worktree 里以子进程运行，超时会真的杀掉。
- `--eval-compare` 用的是 `--improve` 同一套成本判据。退出码只反映用例是否通过，成本回归不改变退出码，要看 `compare.judgement`。
- 失败时先看报告里的 `reason` / `lastOutput`：模型请求失败会带完整原因链、耗时与请求体积。用例的事件日志（`--log-dir`，缺省 `.auriga/eval-logs`）里每次模型调用都有一条带时间戳的 `model_call`。
- **单次采样的成本数字不可信**：同一份代码连跑两次就可能相差两三成，hard 集 5 次采样里耗时的波动达到均值的四成。要下结论就两侧都加 `--eval-runs n`：每个用例采样 n 次，报告带 `spread`（实测的运行间波动），判据只认超出噪声带的成本差异。噪声带由两侧各自的波动和样本数算出，样本越多越窄。只采样一侧时，未采样那一侧按对侧的波动估计，门槛会很宽，结论里会点明。采样数很少时通过率要当「次数」读（`2/5 pass`），不要当比率读，见 [`docs/iteration/2026-12-05-au-51.md`](./docs/iteration/2026-12-05-au-51.md)。
