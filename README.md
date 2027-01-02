# auriga

自有 Harness 产品（Auriga）：通用 agent harness / 执行引擎。

## 定位

- 大模型 + 工具调用循环 + 终端 / 文件系统 / 浏览器执行的执行引擎（对标 Claude Code / Codex / OpenCode / 豆包 CLI）。
- 分类 Tier 0（自研）。
- 定位与技术栈已拍板（HR-02 / HR-04，2026-11-30）：先做通用终端 coding agent harness，from scratch 全自研，参考 Pi / Hermes / OpenCode / Claude Code / Codex / 豆包 CLI 的设计；决策记录见 [`handoff.md`](./handoff.md) 的 AU-01 / AU-02 与 [`AGENTS.md`](./AGENTS.md)。

## 状态

- 版本：`0.11.0`（2026-12-30 已发布：PR #93 合入 `main`、annotated tag `v0.11.0` 与 GitHub Release 已上线；npm `@bayjf/auriga@0.11.0` 已发布，`latest = 0.11.0`）。`0.11.0` 汇总 AU-142～AU-149：MCP 调用方 `AbortSignal` 与服务端请求取消；repo-map 与 LSP diagnostics 在普通 CLI 与 ACP 会话默认开启（`--no-repo-map` / `--no-lsp` 可关闭，eval/improve/memory-ab 保持显式 opt-in）；`auriga doctor` 增加 TypeScript LSP 可用性与 `--lsp-config`、`--mcp-config`、`~/.auriga/settings.json` hooks 检查。`0.10.0` 汇总 AU-125～AU-141：MCP 传输与协议补齐（legacy SSE 通知排队与服务端 `retry:` 退避抖动、MCP stdio 请求超时、统一工具执行超时 120s、协议版本协商到 `2025-06-18`、列表分页与 `structuredContent` 回退、`outputSchema` 校验、资源模板、HTTP 会话 DELETE 清理与 404 重初始化、`completion/complete`、通知分发与资源订阅、GET SSE 监听流、服务端请求处理与 `ping`、`tools/list_changed` 动态刷新、资源订阅恢复、`roots/list`、超时取消通知）。`0.9.0` 汇总 AU-93～AU-124；`0.2.0` 是首个公开版本；主线 M0–M6 已闭环，RSI 的 L4/L5 两层 + 插件系统 + MCP client + Skill + 沙箱分级 D0–D3 + 流式输出 + Dream 记忆均已落地；宿主接入（HR-09）的 H1–H5 已完成；H6 登记与上游按 owner 决定后置。
- 验证：`npm run typecheck`、`npm test`（138 文件 / 1507 项，其中 1504 passed / 3 skipped，按平台跳过 3 项 sandbox 集成）、`npm run build` 全绿；CI 矩阵为 Node 22 / 24，并在 `ubuntu-latest` 安装 `bubblewrap` 强制运行 Linux 沙箱集成测试。真实模型验证：2026-12-30 经 model-hub 的当前默认模型 `agnes-flash`（Agnes 中国站 `agnes-3.0-flash`）全量 `evals/real` **4/6 PASS**（单样本、sandbox + loopback + read isolation，180 turns / 775,430ms / 6,670,165 tokens；`credential-paths`、`package-model-kit`、`usage-drain`、`zip-bomb-bound` 通过，`usage-gaps` 与 `usage-swallow` 失败），见 `docs/iteration/2026-12-30-real-eval-agnes-flash.md`；最高全量基线仍为 2026-12-29 `deepseek-v4.1-flash`（经 model-hub 下发）的 **6/6 PASS**（单样本、sandbox + loopback + read isolation，254 turns / 1,981,606ms / 11,229,609 tokens；`usage-gaps` 120 turns 触顶但隐藏测试全过），见 `docs/iteration/2026-12-29-real-eval-deepseek-v4.1-flash.md`；随后将 `usage-gaps` 用例 `maxTurns` 提高到 160 后单例复验 **PASS / reason=completed**（139 turns / 1,452,565ms / 10,830,034 tokens），见 `docs/iteration/2026-12-29-usage-gaps-completion.md`；此前 AU-120 的 `agnes-3.0-flash` **4/6 PASS**（182 turns / 806s / 8,003,327 tokens）及 goal 澄清记录见 `docs/iteration/2026-12-27-au-120.md`、`docs/iteration/2026-12-28-real-eval-goal-clarity.md`；v0.8.0 历史基线见 `docs/iteration/2026-12-25-real-eval-v080.md`。2026-12-31 对两个失败用例做单例复验（AU-150 收口、AU-151 待办）：`usage-gaps` 跨轮 2/2 FAIL 但失败形态漂移（49 轮只读未改 vs 160 轮 `max_turns` 越界改 `src/cli/args.ts` 且 0 次测试命令），是稳定瓶颈；`usage-swallow` 长窗口续验写出了正确的 `4` 状态码判断、`typecheck`/`build` 通过、隐藏测试 PASS（`passed: true`），仅收尾模型请求撞上游 HTTP 500（`reason: error`），证明其 12-30 失败为偶发而非稳定缺陷。通用默认提示候选本地全量门通过但因 `agnes-flash` 仍处每 5 分钟 1 次请求限速且间歇 500 未合并；本轮未改代码，4/6 仍是当前 `agnes-flash` 最新全量基线（`--eval` 子进程默认仍关闭 repo-map/LSP），见 `docs/iteration/2026-12-31-real-eval-recheck.md`。2027-01-01 00:05～00:35 守夜自动跑完 `usage-gaps` 候选默认提示 A/B：baseline 126 turns / 589,507ms / 11,564,311 tokens 但越界改 `docs/iteration/2026-12-07-usage-gaps.md` 判 FAIL；candidate 20 分钟 timeout（日志 113 次成功 `model_call`，尾部两次各约 300s 再撞限速，编辑均在 `allowPaths` 内但未收尾，报告 `turns=0` 为超时记账）。两臂均未 PASS，候选提示未合并，见 `docs/iteration/2027-01-01-au151-ab-real-result.md`。2027-01-02 00:00 日额度刷新后单跑 candidate（30 分钟上限）：116 turns / 478,484ms / 8,717,888 tokens 正常 `completed`，编辑全在 `allowPaths` 内，但隐藏测试 `tests/kit-adapter.test.ts` 14/15 失败（失败行 `degraded: true`，目标要求 `degraded stays false`）；候选默认提示最终拒绝、AU-151 关闭 `done`，同轮落地 AU-160 日额度 429 快速失败（`quota_exhausted` 不重试但可 fallback，见 `docs/iteration/2027-01-02-au-160-daily-quota-fast-fail.md`）。另落地 AU-161 显式沙箱启动前预检：缺 `sandbox-exec`/`bwrap` 时 `--backend sandbox` / `--sandbox workspace` / `--sandbox strict` 在会话或 eval 首次模型调用前退出 2，默认 eval 回落 local 不变（`c7a49b3`，见 `docs/iteration/2027-01-02-au-161-sandbox-preflight.md`）。另落地 AU-162 eval 基础设施错误独立标记：报告新增 `terminationReason`/`infraError`/`infraErrors`，检查通过与模型/传输/runner 错误不再混淆（`ad2f895`，见 `docs/iteration/2027-01-02-au-162-eval-infra-errors.md`）。另落地 AU-163 MCP sampling 内建支持（opt-in）：`--mcp-sampling` / ACP `mcpSampling` 开启后声明 `sampling` capability，以会话模型回答 legacy 服务端请求与 2026-07-28 MRTR `inputRequests`，文本-only、拒绝 tools、默认每会话 16 次上限，sampling 的 `usage` 与 fallback 审计事件写入会话日志（`e0fd2b3`，见 `docs/iteration/2027-01-02-au-163-mcp-sampling.md`）。
- `0.9.0` 发布记录：GitHub Release 附件 `bayjf-auriga-0.9.0.tgz`（501 文件，SHA-256 `20b3c96a…ce288`）与校验文件已上传并通过下载冒烟；npm `@bayjf/auriga@0.9.0` 已发布（`latest = 0.9.0`），注册表 tarball SHA-256 与 Release 附件一致，全新 cache 隔离安装冒烟 `--version` / `doctor` / `doctor --acp` 全过；详见 `docs/iteration/2026-12-28-release-v0.9.0.md`。
- `0.10.0` 发布记录：GitHub Release 附件 `bayjf-auriga-0.10.0.tgz`（507 文件，533,061 bytes，SHA-256 `cbe49719…d0fea`）与校验文件已上传并通过下载冒烟；npm `@bayjf/auriga@0.10.0` 已发布（`latest = 0.10.0`），注册表 tarball SHA-256 与 Release 附件一致，全新 cache 隔离安装冒烟 `--version` / `doctor` / `doctor --acp` 全过；详见 `docs/iteration/2026-12-30-release-v0.10.0.md`。
- `0.11.0` 发布记录：GitHub Release 附件 `bayjf-auriga-0.11.0.tgz`（513 文件，541,525 bytes，SHA-256 `7b9de099…d924`）与校验文件已上传并通过下载冒烟；npm `@bayjf/auriga@0.11.0` 已发布（`latest = 0.11.0`），注册表 tarball SHA-256 与 Release 附件一致，全新 cache 隔离安装冒烟 `--version` / `doctor` / `doctor --acp` 全过；详见 `docs/iteration/2026-12-30-release-v0.11.0.md`。
- 交互体验（2026-12-06）：行式 ANSI 增强——Markdown 流式渲染、工具卡片与 diff、spinner、状态行、斜杠命令、`@` 路径补全、D2/D3 交互确认；不做全屏 TUI（见 `docs/iteration/2026-12-06-ui.md`）。
- 当前定位：通用终端 coding agent harness；长期目标为可审计的自优化闭环（严格 RSI 的 eval 与回滚门槛已具备；eval 判分器已升级为行为断言，结果已可诊断、可对比、可多次采样）。18 号能力计划排期任务已全部完成并汇总在 v0.8.0，0.9.0 继续补强评测隔离、沙箱与 MCP/ACP；下一步是在模型端点/额度允许时以拆日或单臂方式复测真实 eval 基线，并验证 AU-160 在真实日额度耗尽下的快速失败行为；repo-map / LSP 多采样 A/B 证据已于 2026-12-30 补齐（3 样本/任务 + 真实仓），并已据此在 0.11.0 中默认开启（`--no-repo-map` / `--no-lsp` 可关闭）。
- 发布状态：`0.4.0` 已于 2026-12-25 发布至 GitHub Release 与 npm（PR #41，merge commit `55e24f1`）；`0.5.0` 的 GitHub tag / Release 已发布，但 npm 尚未发布（单独决定，不影响 `latest`）；`0.8.0` 已于 2026-12-25 合并 `main`（PR #43，merge commit `6f7edca`）、打 annotated tag `v0.8.0` 并发布 GitHub Release（tarball `bayjf-auriga-0.8.0.tgz`，SHA-256 `12ba4d38…539b1`），并于 2026-12-26 发布到 npm（`@bayjf/auriga@0.8.0`，`latest = 0.8.0`；注册表 tarball SHA-256 与 Release 附件一致；全新 cache 隔离安装冒烟 `--version`/`doctor`/`doctor --acp` 全过）；`0.9.0` 已于 2026-12-28 合入 `main`（PR #57，merge commit `23be6a0`）、打 annotated tag `v0.9.0` 并发布 GitHub Release（tarball `bayjf-auriga-0.9.0.tgz`，SHA-256 `20b3c96a…ce288`，下载冒烟通过），并发布到 npm（`@bayjf/auriga@0.9.0`，`latest = 0.9.0`；注册表 tarball SHA-256 与 Release 附件一致；全新 cache 隔离安装冒烟 `--version`/`doctor`/`doctor --acp` 全过）；`0.10.0` 已于 2026-12-30 合入 `main`（PR #80，merge commit `5d046c4`）、打 annotated tag `v0.10.0` 并发布 GitHub Release（tarball `bayjf-auriga-0.10.0.tgz`，SHA-256 `cbe49719…d0fea`，下载冒烟通过）与 npm（`@bayjf/auriga@0.10.0`，`latest = 0.10.0`；注册表 tarball SHA-256 与 Release 附件一致；全新 cache 隔离安装冒烟 `--version`/`doctor`/`doctor --acp` 全过）；`0.11.0` 已于 2026-12-30 合入 `main`（PR #93，merge commit `51c6731`）、打 annotated tag `v0.11.0` 并发布 GitHub Release（tarball `bayjf-auriga-0.11.0.tgz`，SHA-256 `7b9de099…d924`，下载冒烟通过）与 npm（`@bayjf/auriga@0.11.0`，`latest = 0.11.0`；注册表 tarball SHA-256 与 Release 附件一致；全新 cache 隔离安装冒烟 `--version`/`doctor`/`doctor --acp` 全过）。上一版 `0.3.0` 于 2026-12-24 发布。`0.2.1` 因打包缺少运行时依赖已弃用；`0.2.0` 于 2026-12-06 首发。当前源码从 `0.2.1` 起采用 Apache-2.0；`0.2.0` 及更早的已分发快照没有 LICENSE，仍按当时的 all rights reserved 处理。
- 详细进度与待办见 [`handoff.md`](./handoff.md)；讨论底稿见 `bayjf/docs/tier0/Tier0-自有Harness产品-讨论-2026-11-30.md`。

## 安装

分两种渠道，均需 Node ≥ 22：npm `latest` 为 `0.11.0`（仅历史版本 `0.5.0` 未发布到 npm）；GitHub Release 当前提供 `bayjf-auriga-0.11.0.tgz`，也可从源码构建。

从 npm 安装（当前 `latest` 为 `0.11.0`）：

```bash
npm i -g @bayjf/auriga@0.11.0
# 或
npx @bayjf/auriga@0.11.0 --version
```

从 GitHub Release tarball 安装 `0.11.0`：

```bash
npm i -g ./bayjf-auriga-0.11.0.tgz
auriga --version
```

从源码：

```bash
git clone https://github.com/bayernjf/auriga
cd auriga
npm ci
npm run build
npm link          # 或 npm i -g .
auriga --version
```

从构建产物（tarball）：

```bash
npm pack          # prepack 会先构建；当前源码产出 bayjf-auriga-0.11.0.tgz
npm i -g ./bayjf-auriga-0.11.0.tgz
```

首次运行先跑 `auriga doctor`；模型配置见下文「模型配置」，没有配置时 `-p` 会拒绝隐式 mock（退出 2）。平台只在 macOS / Linux 验证过，Windows 未验证。

### 用自己的模型端点（BYO key）

外部用户不需要本机的 model-hub。任选一种方式配置，然后先跑 `auriga doctor`：

```bash
# 方式一：配置文件（建议 chmod 600）
mkdir -p ~/.auriga
cat > ~/.auriga/model.json <<'JSON'
{
  "baseUrl": "https://api.openai.com/v1",
  "apiKey": "sk-...",
  "model": "gpt-4.1"
}
JSON
chmod 600 ~/.auriga/model.json

# 方式二：环境变量
export MODEL_HUB_BASE_URL=https://api.openai.com/v1
export MODEL_HUB_API_KEY=sk-...
export MODEL_NAME=gpt-4.1
```

任何 OpenAI 兼容端点都可以，`baseUrl` 要带 `/v1`。没有配置时 `-p` 会拒绝隐式 mock（退出 2）；`--mock` 只用于演示。

## 开发

需要 Node ≥ 22（`engines`；开发与 CI 用 22 / 24）。ESM，import 路径带 `.js` 后缀。

```bash
npm run typecheck
npm test
npm run build
```

打包：`npm pack` 只收 `dist/`（外加 npm 必带的 `package.json`、`README.md`），`prepack` 会先构建一次；`private` 已移除，`publishConfig.access` 为 `public`，首发前先跑 `npm publish --dry-run`。

## 命令行

### 交互模式

直接 `auriga`（或 `auriga "第一个目标"`）进入会话，可以一直待着：

- 提示符上方一行 dim 状态：模型 · 工作区 · 危险等级 · 已用 token（有变化才重印）。
- 模型输出按 Markdown 渲染（标题 / 列表 / 代码块 / 行内代码），半截的 `**` 不会错渲染。
- 工具调用是一张卡片：`⏺ write_file(src/a.ts)` + 结果摘要 + 耗时；`write_file` 改已有文件时跟一段 gutter diff，`run_shell` 跟几行输出预览。
- 等模型时有一个可被任何输出清掉的 spinner；轮末一行 `── completed · 2 turn(s) · 3.1s · 6,088 tokens`。
- `@` 补全工作区路径（一次一层，目录优先，`.` 开头要自己打点）；输入 `/` 自动展示命令菜单，Tab 补全命令；`/model <TAB>` 补全模型别名、`/skill <TAB>` / `/skill:<TAB>` 补全 Skill 名。
- 一次运行中可以继续打字做 steering；一轮结束后输入的内容是下一个 goal。
- 行尾 `\` 续行；`Ctrl+C` 第一次提示、第二次停当前轮，空闲时连按两次退出。

斜杠命令（`/help` 列全表，Tab 可补全）：

| 命令 | 作用 |
|---|---|
| `/help` | 列出命令 |
| `/clear` | 清屏；会话本身不丢 |
| `/new` | 开一个新会话；当前会话仍在磁盘上 |
| `/model [alias]` | 列出目录，或切到某个 alias |
| `/cost` | 本终端累计的 token |
| `/status` | 模型 / 工作区 / 危险等级 / 会话 id / token / 本会话 always 放行的工具 |
| `/danger <0-3>` | 改当前的危险等级上限，下一次调用即生效 |
| `/plan` | 进入只读计划模式；模型只能读取、搜索并更新计划草案 |
| `/approve` | 批准当前草案并退出计划模式；执行用 `auriga plan execute <id>` |
| `/plan-status` | 查看当前计划与步骤状态 |
| `/checkpoint` | 给当前工作区与计划状态创建 checkpoint |
| `/skill [name] [input]` | 列出 Skill 或显式调用（`/skill:<name>` 同义）；名称可用 Tab 补全 |
| `/exit` | 退出（`/quit` 同义） |

**审批**：默认 D1 下，`run_shell`（D3）不再直接拒绝，而是问一次：

```
? allow this call?  tool "run_shell" requires danger level 3, but the allowed maximum is 1
[y] allow once  [a] always this session  [n] no  ›
```

`y` 放行这一次，`a` 本会话内不再问这个工具，`n` 拒绝（拒绝原因会带回给模型）。只在真实终端里问：`-p`、管道、ACP 都保持「等级不够就拒绝」。

无头模式（`-p`）的退出码是给集成方看的契约：

| 退出码 | 含义 |
|---|---|
| 0 | 运行正常结束 |
| 1 | 运行未正常结束（模型失败、超时、达到轮数上限等） |
| 2 | 用法或配置错误（未知 flag、非法取值、缺值、两者冲突、显式配置文件不存在） |

- `--`：之后的 token 一律当提示词，`auriga -p -- "say --hi"` 不再报 `unknown option`。
- `--output-format text|json|stream-json`：`json` 输出单个 JSON 对象（`reason` / `turns` / `lastOutput` / `logFile` / `sessionId` / `usage`），`text` 输出纯文本，`stream-json` 每行一个 JSON 对象（见下）；`--json` 是 `json` 的别名，两者同时给且不一致时退出 2。
- `--input-format stream-json`：stdin 每行一条 `{"type":"user","message":{"role":"user","content":"…"}}`，每行在同一会话上起一轮；stdin 关闭且最后一轮结束后退出，退出码按最后一轮的结果。它不与命令行 goal、`--resume`、`--continue` 同用（给了就退出 2）。
- `--output-format stream-json`：stdout 每行一个 `{sessionId, update}`，`update` 就是 ACP 的 `session/update` 参数（与 `auriga acp` 同一套编码），最后一轮以 `{sessionId, stopReason, usage}` 收尾。两种格式都隐含非交互模式，stdout 只有 JSON。
- 危险等级：默认 `--danger-level 1`（只写工作区）；要执行 shell 必须显式 `--danger-level 3`。`--dangerously-skip-permissions` 与 `--permission-mode bypassPermissions` 等价 `--danger-level 3`；`--permission-mode default` 保持当前档位，其他取值退出 2。
- 工具超时：executor 对每次工具执行默认设 120 秒上限，超时返回失败结果（`tool "<name>" timed out after <ms>ms`）并 abort 传给工具的 signal，避免插件/自定义工具挂死占住 loop；`Tool.timeoutMs` 可按工具覆盖（`0` 表示工具自管超时，`run_shell` / `http_fetch` / `run_skill_script` 与 MCP 工具已 opt out）；`--tool-timeout <ms>` 可调整默认值（非负整数，缺省 120000，`0` 关闭默认保护），并透传 ACP 与 eval/improve/memory-ab/regression 子进程。
- `auriga doctor`：逐项检查 Node 版本对 `engines`、模型配置来源与 endpoint（不打印 token）、会话目录 `~/.auriga/sessions` 是否可写、当前平台沙箱 wrapper 与读隔离支持、TypeScript LSP 的 `typescript-language-server` 是否在 `node_modules/.bin` 或 `PATH` 可执行（缺失为 warn，不失败），`--mcp-config` 文件的结构合法性（不启动 server，不输出 `env`/`headers` 值；非法配置为 fail），可选的用户级 `~/.auriga/settings.json` hooks 配置（合法为 ok 并报告事件/命令数，不打印命令；非法为 warn，与会话继续运行一致），以及 `--lsp-config` 文件（非法配置为 fail 退出 1；合法时报告每个自定义 server 的命令是否 available/missing，不打印 args）与内置 TS server 状态；有失败退出 1。
- `auriga auth login`：通过浏览器登录 model-hub（loopback 回调 + PKCE S256）；成功后把 access/refresh token 写入 `~/.auriga/identity.json`（0600），不打印 token。需要 `MODEL_HUB_URL` + `MODEL_HUB_TOKEN`（或 hub 形态的 `~/.auriga/model.json`）；未登录时其余命令行为不变。
- 会话：每次运行默认落一份会话到 `~/.auriga/sessions/<cwdKey>/<sessionId>.jsonl`。`--session-id <uuid>` 指定新会话的 id（与 `--log-file`、`--resume`、`--continue` 互斥）；`--resume <uuid>` 按 id 续接并带上新 goal，`--continue` 续接本目录最近一次会话（两者都要给 goal）；不带 id 的 `--resume` 仍是从 `--log-file` 恢复未完成的工具调用。
- 会话运维：`auriga sessions verify [<会话>]` 校验 sha-256 哈希链；`auriga sessions search <关键词...>` 支持 `--project`、`--since` 与 `--failure permission|tool|model|verify|budget|termination|any`，命中结果带 `session:line`；`auriga sessions tree [<会话>]` 展示 fork 父子关系、完整性标签与当前分支；`auriga sessions fork <会话> --at <行号>` 从源日志的 1-based 物理行创建一条独立重链的新会话，原日志字节不变。从 fork 恢复沿用 pending-effects 语义：已 settle 的副作用不重跑，未 settle 的只执行一次。
- 执行后端：`--backend local|sandbox` 选择执行后端（默认 `local`；`--backend sandbox` 等价 `--sandbox workspace`，与 `--sandbox` 冲突退出 2，旧 `--sandbox <mode>` 保持兼容）。`LocalBackend` 统一负责 shell/技能脚本执行、超时、取消、输出上限与工作区文件操作（含凭据路径拒绝）；`SandboxBackend` 在 macOS 用 `sandbox-exec`、Linux 用 `bubblewrap (bwrap)` 限制写入与网络、过滤凭据类环境变量：Linux 默认根只读、`/tmp` 与 `/var/tmp` 为私有 tmpfs，只把工作区/`~/.auriga`/合成 HOME 等白名单 bind 可写；并可用 `--sandbox-loopback` 在拒绝外网时只放行 localhost 测试服务、用 `--sandbox-read-isolation` 默认拒绝宿主读取（macOS 用默认拒绝 + 窄白名单，Linux 用空根只读绑定 `/usr`、`/bin`、`/sbin`、`/lib*`、`/etc`、Node 运行时目录与显式 readableDirs，读写绑定工作区与合成 HOME；宿主 HOME、全局 `/tmp`、`/Volumes`、`/Users/Shared` 等在各自平台不可读），缺少 wrapper 的平台 fail closed。文件工具、`search_files`、文档读取、`run_shell`、`run_skill_script` 和 loop 的 verify 命令均经同一后端；`query_sqlite` 与技能脚本要求本地文件后端。eval/improve/memory-ab 子进程透传 `--backend`、`--sandbox-loopback` 等沙箱参数；平台有 `sandbox-exec` 或 `bwrap` 时默认使用 sandbox + 读隔离。**注意 `local` 后端不是 OS 文件系统沙箱**：`LocalBackend` 的工作区路径与凭据路径检查只约束进程内文件工具及 shell 的 `cwd`，spawn 出的 shell 子进程仍以宿主用户权限运行、可读写工作区外路径且网络不受 wrapper 限制；需要 OS 级隔离请用 `--backend sandbox` / `--sandbox workspace`，或在不可信代码/CI 场景用 `--sandbox strict`（缺 wrapper 直接退出 2，绝不回落）。
- 工作区上下文（自动，无需 flag）：`AGENTS.md` 从 git 根逐级收到 cwd（近的在后、优先级高），最前面是 `~/.auriga/AGENTS.md`；不在 git 仓库里时只取 cwd 这一级；总量上限 32 KB，超出时丢掉最早的文件并在文本里点名。
- Repo map（普通 CLI 与 ACP 默认开启）：在每轮模型请求前注入按当前目标排序的仓库符号摘要；支持 TypeScript/JavaScript、Python、Go、Rust、Java/Kotlin/C# 与 C/C++ 的常见声明。`--no-repo-map` 可关闭，`--repo-map-tokens <n>` 控制总 token 上限（默认 2048），`--repo-map-symbols <n>` 控制符号数上限（默认 250）；超出时明确写出省略数量。索引跳过 `node_modules`、构建产物、隐藏目录与符号链接，读取失败只降级、不阻断运行。关闭时不改变原有上下文；开启后顺序固定为 base prompt → AGENTS.md → memory index → host appendix → repo map → 工具/技能清单，历史压缩仍只作用于消息历史。`--eval` / `--improve` / `--eval-memory-ab` 子进程默认仍关闭以保持既有基线可复现，显式传 `--repo-map` 才开启。
- LSP 诊断（普通 CLI 与 ACP 默认开启）：在 `write_file` / `edit_file` 成功后同步获取语言服务器诊断，并把 `[diagnostics]` 系统消息回喂模型（下一次模型请求前可见）；`--no-lsp` 可关闭。内置 TypeScript/JavaScript profile（需要 `typescript-language-server` 在 PATH 或工作区 `node_modules/.bin`；缺失时静默跳过，不阻断编辑）。其他语言用 `--lsp-config <path>` 配置（JSON `servers` 数组，隐含 `--lsp`；配置的 server 优先于内置 TS）。LSP 启动、诊断等待、退出均有超时；服务崩溃或超时只记录一条 `diagnostics` 事件，不阻断编辑和主循环；只诊断工作区内路径（`..` 与符号链接逃逸会被拒绝）。ACP 默认开启；`--eval` / `--improve` / `--eval-memory-ab` 子进程默认仍关闭以保持既有基线可复现，显式 `--lsp` / `--lsp-config` 才开启，eval 报告记录 `settings.lsp`。`auriga doctor` 会报告 `typescript-language-server` 是否可执行（缺失为 warn）；带 `--lsp-config` 时还会校验配置文件并报告每个自定义 server 的命令是否可执行。
- 计划模式（可选）：`--plan` 或交互式 `/plan` 进入只读计划模式，只放行 D0 工具与 `update_plan`，写文件和 shell 在执行前被拒绝。计划保存在 `.auriga/plans/<id>.json`，包含目标、步骤、风险、验证命令与允许修改路径；人审后执行：

  ```bash
  auriga -p --plan "先分析认证流程，再给修改方案"
  auriga plan list
  auriga plan approve <id>
  auriga plan execute <id>
  ```

  每个步骤使用独立会话，已完成步骤跳过；中断的 `running` 步骤会续接同一会话，已 settle 的副作用不会重复。`auriga plan execute` 开始前和每个步骤完成后自动创建 checkpoint。
- checkpoint：`auriga checkpoint create|list|show <id>` 管理工作区快照，`auriga checkpoint restore <id> --out <dir>` 先展示 added/modified/deleted 差异，再恢复到工作区外的新建或空目录。它不会覆盖 live workspace；非空目录、工作区子目录和指向工作区的符号链接都会被拒绝。快照跳过依赖/构建目录、隐藏目录、符号链接、大于 8 MiB 的文件与潜在凭据文件，并保存文件 mode 与可选计划状态。
- 技能发现（自动）：`<git 根>/.agents/skills/*/SKILL.md` 与 `~/.agents/skills/*/SKILL.md` 与 `--skills` 合并；同名时显式指定的优先，其次项目级，最后用户级；加载失败的技能只报一条 stderr，不影响其他。
- Skill 2.0 能力包：`SKILL.md` frontmatter 可声明 `version`、`source` 与 `permissions`（例如 `permissions: shell`）；技能目录支持 `scripts/`、`references/`、`assets/` 资源解析，`read_skill` 传 `path` 可读取资源（拒绝 `..`、绝对路径与符号链接逃逸）。`run_skill_script` 是 D3 工具，只有声明 `permissions: shell` 的技能脚本可执行，并且必须经过统一 executor 的 D0–D3 权限门、审批与 workspace sandbox。交互式支持 `/skill:<name> [input]` 显式调用、`/skill` 列出并热重载技能定义；旧 `SKILL.md` 保持兼容。
- `--append-system-prompt TEXT`：宿主要追加的指令，排在 auriga 自有指令与 `AGENTS.md` 之后、工具与技能清单之前。
- `--model <alias|model>`：覆盖本次运行的模型（hub 形态给 alias 或模型代码，直连形态给模型名）；mock 模式下退出 2。ACP 会话里同一个值是会话的起始模型，之后可用 `session/set_config_option` 切换。
- `--fallback-models <a,b,...>`：可选 fallback 模型链；主模型遇到临时失败（超时、连接错误、408、429、5xx、未产生输出的流中断）后按顺序切换，400/401/403/404 与调用方中止不切换。切换记录为 `model_switch` 事件（含原因与失败尝试 usage），`model_call` / `usage` 事件带最终 `model` 字段。
- `--mcp-config a.json,b.json`：注入 MCP server（同名 server 后文件覆盖）。支持 stdio（`command` / `args` / `env`）、Streamable HTTP（`url` / `headers`，或 `type: "http"`）与 legacy SSE（`type: "sse"` + `url` / `headers`）；其他 `type` 与 `command`/`url` 混用退出 2。`initialize` 协商协议版本：stdio / Streamable HTTP 首选 `2025-06-18`，legacy SSE 首选 `2024-11-05`，接受 `2024-11-05` / `2025-03-26` / `2025-06-18`（其他版本或缺失显式失败）；协商到 `2025-06-18` 后所有后续 HTTP 请求（含 SSE POST/重连 GET）带 `MCP-Protocol-Version` 头；服务端声明 `resources` / `prompts` 能力时额外注册只读工具 `mcp__<server>__list_resources` / `list_resource_templates` / `read_resource` / `list_prompts` / `get_prompt`。工具以 `mcp__<server>__<tool>` 注册，不遮蔽内置工具；`env` 与 HTTP `headers` 的值不出现在模型上下文、update 流与错误消息里。HTTP transport 支持 JSON 与 SSE 响应、`Mcp-Session-Id` 回放与 30 秒超时，关闭时对服务端分配的会话发送 best-effort DELETE（忽略 405/404/网络错误且幂等）；legacy SSE transport 通过长连接 GET 接收 `endpoint` / `message` 事件并向 endpoint POST JSON-RPC（支持 headers 透传、相对/绝对 endpoint 解析、30 秒超时、断线后携带 `Last-Event-ID` 自动重连与重连期间请求/通知排队、解析服务端 `retry:` 字段作为退避基础并带 ±20% 随机抖动）；stdio transport 同样默认 30 秒请求超时，服务端卡死、退出或 `close()` 时拒绝 pending 请求，迟到响应被忽略且连接可继续使用。三种 transport 都可在 `--mcp-config` 中按 server 配正整数 `timeoutMs`（毫秒，默认 30000；非法值退出 2）；三种 transport 的请求都接受调用方 `AbortSignal`（`McpRequestOptions`）：进行中的请求可被主动取消，发送 `notifications/cancelled` 并以 `AbortError` 拒绝；MCP 工具执行时自动透传 `ToolContext.signal`。反向亦支持：服务端向客户端发起的自定义请求（`setRequestHandler`）收到 `context.signal`，对端发送 `notifications/cancelled` 会中止 handler 并抑制迟到响应。运行结束（含中断）时关闭子进程或在途请求。会话启动前可用 `auriga doctor --mcp-config <file>` 只校验配置结构与可读性（不启动 server、不打印 secret 值）。
- **MCP `2026-07-28` stateless 协议（opt-in）**：在 `--mcp-config` 对应 server 里加 `"protocolVersion": "2026-07-28"`（或在 `McpClientOptions` 传 `preferredProtocolVersion`）即可显式启用双时代无状态协议；**默认首选仍为 `2025-06-18`**，legacy SSE 仅支持 `2024-11-05`（给它配 `2026-07-28` 会在 `connect` 明确报错）。启用后客户端按官方双时代矩阵探测 `server/discover`（默认 3s 探测超时）：stdio 遇到非现代错误（如 `-32601`）或超时回退 legacy `initialize`，HTTP 遇到不含现代错误码的普通 4xx 回退 `initialize` 并恢复 legacy `Mcp-Session-Id` / `MCP-Protocol-Version`；返回 `-32020` / `-32021` 视为现代服务端错误直接报错不回退，`-32022` 按 `data.supported` 选互容版本重试，无现代但有重叠 legacy 版本时回退对应 legacy 版本，完全无交集则拒绝。现代模式下：每个请求 `_meta` 携带 `io.modelcontextprotocol/protocolVersion` 与 `clientCapabilities`；HTTP 请求带 `MCP-Protocol-Version`、`Mcp-Method` 与按需 `Mcp-Name`（非纯安全 ASCII / 首尾空白 / 换行 / `=?base64?` 包裹字符串自动转 `=?base64?<utf8-base64>?=`）；不建 session（无 `Mcp-Session-Id`、关闭不发 DELETE、不开 GET 流、不做 `Last-Event-ID` 恢复）；取消通过关闭该请求的 SSE 流完成（不发 `notifications/cancelled`；stdio 仍发 `notifications/cancelled`）；`ping` 已移除（现代模式本地拒绝）。支持 `resultType`（缺失视为 `complete`）与 MRTR：`tools/call` / `resources/read` / `prompts/get` 返回 `input_required` 时用 `roots/list` 或自定义 handler 计算 `inputResponses`（置于 `params` 顶层）并逐字回显 `requestState`（未带则不传），换用新 JSON-RPC id 重试，最多 8 轮防死循环。资源订阅与 `tools/list_changed` 改用 `subscriptions/listen` 流：换 filter 先等 `notifications/subscriptions/acknowledged` 再原子关闭旧流；空 filter 直接关流不开空流；stdio 按 `subscriptionId` 关联通知并发 `notifications/cancelled` 关流；异常断流/错误响应按 100ms～5s 退避自动重发 `subscriptions/listen`，服务端优雅 response 结束则不热重连。相关规范：https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning 与 https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions
- **MCP 资源订阅跨进程持久化**：CLI 与 ACP（`connectMcpServers`）默认开启期望资源 URI 持久化，落盘到 `~/.auriga/mcp-subscriptions.json`（也可用 `subscriptionFile` 指定绝对路径，`persistSubscriptions: false` 显式关闭）；直接 `loadMcpServer` 默认关闭，仅当 `persistSubscriptions: true` 或设置 `subscriptionFile`（且未显式 false）时启用。文件 schema 为 `{"version":1,"servers":{"<name>:<hash16>":["uri",...]}}`：key 只用 server 名加非凭证连接参数（`command`+`args` 或 `transport`+`url`）的 SHA-256 短摘要，`env` / `headers` 密钥与原 URL 明文绝不写进 key；写盘采用进程内同路径共享串行队列 + 写前重读磁盘合并（多 server / 多进程写互不覆盖）+ 临时文件 `rename` 原子替换（权限 `0600`），文件损坏时按空状态处理并在下次写入自愈。每个 `McpClient` 实例只在首次连接时合并一次持久化集合，随后每次 connect/reconnect 在服务端声明 `resources.subscribe === true` 时自动恢复（legacy 发 `resources/subscribe`，现代发 `resourceSubscriptions` 的 `subscriptions/listen`）；恢复失败 best-effort 且不删磁盘记录，订阅/退订仅在服务端操作成功后落盘（落盘失败不影响已生效的订阅，退订失败也不删记录）。详见 `docs/iteration/2026-12-31-au-152.md` 与 `docs/iteration/2026-12-31-au-153.md`。
- **MCP sampling（opt-in）**：CLI 加 `--mcp-sampling`（ACP 对应 `AcpOptions.mcpSampling` / `auriga acp --mcp-sampling`）才启用；未启用时不声明 `sampling` capability 并拒绝 `sampling/createMessage`（`-32601`，仍可由 `setRequestHandler()` 自定义处理）。启用后内建处理 legacy 服务端请求与 2026-07-28 MRTR `inputRequests`：只接受 `user`/`assistant` 文本消息，拒绝非文本内容、非空 `tools` 与 `toolChoice`，`maxTokens` 必须为正整数；handler 用会话当前模型（空工具列表）生成 assistant 文本结果，`finishReason === "length"` 映射 `stopReason: "maxTokens"`，否则 `endTurn`；默认每个 handler 最多 16 次请求，支持 `AbortSignal`，调用期间 `model.feature="mcp-sampling"` 并在结束后恢复；sampling 的 `usage` 事件（仅在模型提供用量时）与 fallback `model_switch` 事件追加到当前会话日志（`auriga stats` 可统计），但不计入主 loop 的 `Termination.usage`。`maxTokens`/`temperature`/`stopSequences` 目前只校验不强制，`elicitation/create` 未内建。
- `auriga acp`：以 stdio 服务 ACP v1——`initialize`、`session/new`、`session/prompt`、`session/cancel` 与 `session/update` 流；stdout 只写 ACP 消息，诊断走 stderr。默认 `--danger-level 0`（只读），D1 及以上的工具调用交给客户端的 `session/request_permission` 裁决（四个选项：本次允许 / 本会话总是允许 / 本次拒绝 / 本会话总是拒绝；任何非明确放行都按拒绝处理），`--danger-level 3` 或免确认开关时不问。握手声明 `authMethods: [model-config]`，`authenticate` 只能确认模型配置可用，不会替用户登录。会话方法：`session/list`（可按 `cwd` 过滤）、`session/load`（按事件顺序回放 `session/update` 后返回；未完成的工具调用以 `tool_error` 结案，不重跑）、`session/resume`（不回放）、`session/close`（取消并释放，幂等）、`session/delete`（关闭并删除文件，幂等）。握手声明 `loadSession: true` 与 `sessionCapabilities`（`list` / `resume` / `close` / `delete`）。启动时加 `--plan` 可让每个 ACP 会话从只读计划模式开始；ACP 暂无原生审批方法，批准计划仍使用 CLI `auriga plan approve <id>`。

客户端系统提示：`session/new` / `load` / `resume` 可带 `systemPrompt: { mode: "append", content: [{ type: "text", text }] }`，与 `--append-system-prompt` 走同一入口（客户端的排在 flag 之后）；握手只声明 append 模式，`override`、非文本块与空内容回 `-32602` 且不创建会话。

握手 `mcpCapabilities` 声明支持 HTTP 与 SSE MCP server。模型配置项：`session/new` / `load` / `resume` 的响应带 `configOptions` 里的模型下拉项（hub 可达时是 hub 目录，否则只有当前配置），`session/set_config_option` 切换后下一个 prompt 生效，每个会话有自己的适配器；未知 configId、非法值、不在选项里的值回 `-32602`。`session/new` / `load` / `resume` 接受 `mcpServers`（stdio：`env` 是 `[{name, value}]` 数组；Streamable HTTP：`type: "http"`、`url`、`headers` 是 `[{name, value}]` 数组；legacy SSE：`type: "sse"`、`url`、`headers` 数组，标记为 SSE transport；headers 都折叠成映射），请求里的同名 server 覆盖 `--mcp-config` 的基线；未知 `type` 与畸形项回 `-32602`。模型配置里配了 `contextWindowTokens` 才会发 `usage_update`（`used` / `size`）。

prompt 接受 `text` 与 `resource_link` 两种内容块；工具调用以 `tool_call` / `tool_call_update` 上报，写文件带 diff，路径一律绝对；失败的运行回 JSON-RPC error 而不是 `stopReason`。没实现的能力一律不声明（图片 / 音频 / 内嵌上下文 prompt 等），客户端发来未声明的门控方法回 `-32601`。
- `auriga doctor --acp`：另起一个 `auriga acp` 子进程完成握手，打印协议版本与声明的能力；握手失败时 `[fail]` 且退出 1。
- `auriga update`：已占位，退出 2 并指向 H6。

## 模型配置

解析顺序：`MODEL_HUB_URL` + `MODEL_HUB_TOKEN` → `MODEL_HUB_BASE_URL` + `MODEL_HUB_API_KEY` + `MODEL_NAME` → `--model-config` → `~/.auriga/model.json` → mock（`-p` 模式拒绝隐式 mock，演示需显式 `--mock`）。

开发机可以走 model-hub：`~/.auriga/model.json` 为 hub 形态（`hubUrl=http://127.0.0.1:8791`，`model:"code"`）。外部用户按上面的 BYO-key 配直连端点即可，不需要这个服务。

hub 形态在运行时按需 `import("@model-hub/model-kit")`，而这个包没有发布到 npm，所以它只挂在仓库的 `devDependencies` 上（`file:../model-hub/packages/model-kit`）：从源码跑、或在仓库里 `npm ci` 之后软链出的 `auriga` 能用 hub；`npm i -g @bayjf/auriga` 装出来的全局副本解析不到它，走 hub 会报一句话提示、改配直连端点即可。等 kit 的 usage 契约定稿、且有第二个产品要装它，再发 npm 并改成版本范围。

可选字段 `contextWindowTokens`（正整数）：模型的上下文窗口；配了才会发 `usage_update`（`used` / `size`），不配不发。

可选字段 `requestTimeoutMs`（正整数，毫秒）：单次尝试的模型请求上限（含流式响应体）；缺省 600000（600 秒），`0` 表示不设上限。到点报 `model request timed out after Nms`。

可选字段 `firstResponseTimeoutMs`（正整数，毫秒）：单次尝试从发请求到首个流式输出增量（或非流式完整响应）的上限；缺省不启用，仅受 `requestTimeoutMs` 约束。到点报 `model first response timed out after Nms`，按超时策略重试，配置了 `fallbackModels` 时可切换到备用模型。注意重试次数会叠加等待时间。

可选字段 `streamIdleTimeoutMs`（正整数，毫秒）：流式响应中相邻 chunk 之间允许的最长静默时间；缺省不启用。到点报 `model stream idle timed out after Nms`；若已有部分输出，按 AU-90 语义不重试/不 fallback，只快速失败，避免中段停滞拖到整体超时。

可选字段 `fallbackModels`（数组）：可选 fallback 模型链，顺序即优先级。元素可以是字符串（沿用主配置 provider；直连形态复用同一 `baseUrl`/`apiKey` 仅替换模型名，hub 形态按 alias 解析到各自 assignment），也可以是对象 `{ model, baseUrl?, apiKey?, requestTimeoutMs?, firstResponseTimeoutMs?, streamIdleTimeoutMs? }`。对象提供 `baseUrl` 与 `apiKey`（必须成对出现）时构成独立直连 target，可跨 provider（例如 hub 主模型 + 直连 fallback）；不提供时沿用主配置 provider，只覆盖模型名/超时。未配置时等价于 `--fallback-models` 未给出。

请求重试策略：429 最多 6 次尝试（优先 `Retry-After`，支持最长 10 分钟冷却窗口——例如 `Retry-After: 298` 会完整睡到 298s 后再重试，避免提前在冷却期内空撞重试；无 `Retry-After` 时按 2s→4s→8s→16s→30s 退避约 60s，以跨过分钟级窗口；长睡期间用户取消/eval 超时仍可立即中断）；5xx 最多 3 次尝试（500ms→1s 退避，共 1.5s 窗口，扛短暂网关 500 波峰）；408、连接失败、超时与尚未输出任何内容的断流最多 3 次尝试（250ms→500ms 退避）；400/401/403/404 与协议错误立即失败。流式响应一旦已经输出文本或 tool call 增量，后续中断会显式失败且不再重试或 fallback，避免重复输出与重复工具副作用。

## Hooks

宿主和用户可以把生命周期事件接到外部命令。配置只读用户级的 `~/.auriga/settings.json`，**不读仓库级配置**，避免克隆一个仓库就执行任意命令。

```json
{
  "hooks": {
    "SessionStart": [{ "matcher": "startup|resume", "hooks": [{ "type": "command", "command": "my-hook session-start", "timeout": 30 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "my-hook prompt" }] }],
    "PreToolUse": [{ "matcher": "run_shell|write_file", "hooks": [{ "type": "command", "command": "my-hook pre-tool" }] }],
    "PostToolUse": [{ "matcher": "run_shell|write_file", "hooks": [{ "type": "command", "command": "my-hook post-tool" }] }],
    "PermissionRequest": [{ "hooks": [{ "type": "command", "command": "my-hook permission" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "my-hook stop" }] }]
  }
}
```

命令用 `sh -c` 在会话工作目录执行，环境原样继承，事件 JSON 以紧凑格式写到 stdin。公共字段是 `session_id`、`transcript_path`（会话文件或 `--log-file` 路径；ACP 会话使用 `SessionStore` 的会话日志路径）、`cwd`、`hook_event_name`、`permission_mode`；工具事件另带 `tool_name`、`tool_input`、`tool_use_id`，`PostToolUse` 带 `tool_response`。

- `PreToolUse` 可以返回 allow/deny：`{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"..."}}`。deny 时工具不执行，理由回给模型。
- `PermissionRequest` 在危险等级拒绝后触发，可返回 `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`。
- `Stop` / `UserPromptSubmit` 可返回 `{"decision":"block","reason":"..."}`。`Stop` 的 block 只在正常完成时生效：原因以 `Stop hook feedback: ...` 作为 user steering 消息回给模型并继续循环，重入后事件带 `stop_hook_active: true`，连续 block 最多 3 次（或到 `maxTurns`）后强制结束；其他终止原因仍触发 `Stop` 但忽略 block。
- 输出截断续跑保护（AU-157）：当模型某轮回复因输出 token 上限被截断（`finishReason: "length"`）且没有任何工具调用时，loop 不再直接当作正常 `completed` 结束，而是注入 user steering（提示模型停止长篇设计文字、直接用工具调用与文件修改推进）后继续，连续最多 nudge 3 次且受 `maxTurns` 与 abort 约束；正常 `stop` 与带工具调用的回复行为不变。
- `SessionStart` 在运行时打开时触发（`source` 为 `startup` 或 `resume`）；ACP 每个会话只在 `session/new` / `session/load` / `session/resume` 打开时触发一次，后续 `session/prompt` 不重复触发。
- 默认超时 60 秒；超时或非零退出时，信息类事件只报 stderr 并继续，裁决类事件回到危险等级策略。

只改用户级配置意味着 hooks 不会被仓库内容劫持；代价是每个使用该账号的会话共享同一套 hooks。

## 安全与隐私

- **默认危险等级 D1**：只能写当前工作区；执行 shell、写工作区外必须显式 `--danger-level 2` / `3` 或 `--dangerously-skip-permissions`。例外：`--eval` / `--improve` 的子进程在一次性 worktree 里默认 D3。
- **权限与沙箱**：D0–D3 是进程内权限门；默认 D1 只能写当前工作区，执行 shell 需显式 D3。可选 `--backend sandbox` / `--sandbox workspace`（macOS `sandbox-exec`，Linux `bubblewrap`）把 shell 写入限制在工作区，并默认禁止子进程网络（`--sandbox-network` 放开；`--sandbox-loopback` 在保持外网拒绝时只放行 localhost 本地测试服务）；加 `--sandbox-read-isolation` 还会默认拒绝宿主读取，仅放行工作区、合成 HOME、Node 运行时、系统运行时目录与显式白名单（宿主 HOME、全局 `/tmp`、`/Volumes`、`/Users/Shared` 等不可读）；Linux 普通模式 `/tmp`/`/var/tmp` 为私有 tmpfs。eval/improve/memory-ab 在主机有 `sandbox-exec` 或 `bwrap` 时默认启用 sandbox + 读隔离；缺 wrapper 时仅在未显式指定 `--backend`/`--sandbox` 的默认路径回落 `local`，stderr 会明确警告 `local` 不是文件系统沙箱，且 JSON 报告 `settings` 记录 `backend:"local"` 与 `sandboxFallback:true`（与显式传 `--backend local` 区分）；显式 `--backend sandbox` / `--sandbox workspace` 在缺 wrapper 时不悄悄回落而是逐次 shell fail-closed 报错；`--sandbox strict` 缺 wrapper 时跑模型前直接退出 2；普通会话 `--sandbox strict` 同样拒绝回落。`auriga doctor` 的 `sandbox` 检查项会报告当前平台 wrapper 与读隔离支持情况（缺失为 warn）。`http_fetch` 也遵守后端 `network` 能力：后端不允许网络或后端不可用时直接拒绝，不会绕过沙箱。不要在不信任的仓库或提示词上放开 D3。
- **会话落盘**：`~/.auriga/sessions/<cwdKey>/<sessionId>.jsonl` 保存完整对话与工具输出（可能包含代码片段）；不需要时直接删除对应文件。
- **计划与 checkpoint**：`.auriga/plans/` 与 `.auriga/checkpoints/` 位于工作区内但已被 Git 忽略；checkpoint 会复制工作区文件，可能包含源码。潜在凭据文件会被跳过，但仍应像对待会话日志一样保护该目录。
- **模型密钥**：`~/.auriga/model.json` 是明文，建议 `chmod 600`；不要把密钥写进仓库或 `AGENTS.md`。
- **无遥测**：当前不采集任何遥测。
- **平台**：只在 macOS / Linux 验证过，Windows 未验证。
- 漏洞报告方式见 [`SECURITY.md`](./SECURITY.md)。

## 评估（eval）

`auriga --eval <set.json>` 用真实模型跑一套用例，输出通过率与成本（轮数 / 耗时 / token）的 JSON 报告；有用例未通过时退出码为 1。

```bash
auriga --eval evals/hard.json --eval-timeout 1800000 --eval-retries 1 \
  --eval-out .auriga/baseline.json          # 同时落盘，报告带 settings
auriga --eval evals/hard.json --eval-compare .auriga/baseline.json   # 对照基线：verdict + 逐例 delta
auriga --eval evals/hard.json --eval-runs 5 --eval-out .auriga/baseline.json   # 每个用例采样 5 次
```

- `--eval-timeout <ms>` 显式覆盖所有用例的 wall-clock 上限（包括 `evals/real` 的 `case.json` 自带 `timeoutSec`）；不传时真实用例用自己的 `timeoutSec`，其他用例默认 600000ms。
- `evals/real` 用例加载时会把 `allowPaths` 明确写入给 agent 的 goal（`Scope: only modify these paths: ... Do not modify tests or any other files.`），已完整声明范围的用例不重复追加；判分仍会拒绝任何越界改动。
- `evals/real` 的 `case.json` 支持可选正整数 `maxTurns`（缺省沿用 `--max-turns`）；结果与报告会记录该用例级上限，当前 `usage-gaps` 设为 160。
- 真实仓库集加 `--eval-repo . --eval-link node_modules`：每个用例在独立的单提交 git 快照（无宿主 `.git` 历史）里以子进程运行，超时会真的杀掉。
- eval / improve 的子进程默认 `--danger-level 3`：用例要在一次性 worktree 里跑测试，D1 会把 `run_shell` 全部拒掉；需要收紧时显式传 `--danger-level`。
- `--eval-compare` 用的是 `--improve` 同一套成本判据。退出码只反映用例是否通过，成本回归不改变退出码，要看 `compare.judgement`。
- 失败时先看报告里的 `reason` / `detail` / `lastOutput`：隐藏测试失败会在 `detail` 里带退出码/耗时与输出尾部；模型请求失败会带完整原因链、耗时与请求体积。`evals/real` 用例自带 `goldenCommit`，`npm test` 中的 golden 门禁会验证每个判分器对 golden 修复能稳定 PASS。用例的事件日志（`--log-dir`，缺省 `.auriga/eval-logs`）里每次模型调用都有一条带时间戳的 `model_call`。
- **单次采样的成本数字不可信**：同一份代码连跑两次就可能相差两三成，hard 集 5 次采样里耗时的波动达到均值的四成。要下结论就两侧都加 `--eval-runs n`：每个用例采样 n 次，报告带 `spread`（实测的运行间波动），判据只认超出噪声带的成本差异。噪声带由两侧各自的波动和样本数算出，样本越多越窄。只采样一侧时，未采样那一侧按对侧的波动估计，门槛会很宽，结论里会点明。采样数很少时通过率要当「次数」读（`2/5 pass`），不要当比率读，见 [`docs/iteration/2026-12-05-au-51.md`](./docs/iteration/2026-12-05-au-51.md)。

## 自优化（--improve）

`auriga --improve --log-file <失败运行.jsonl>` 读一次失败的运行日志，生成一条改进提案，再用 A/B 判定它是否值得应用：基线与候选各跑一遍同一套用例，通过率不降、成本不超判据才交给你确认（y/n），批准后写回 `--prompt-file`。

```bash
auriga --improve --log-file .auriga/runs/failed.jsonl \
  --eval-set evals/hard.json --eval-repo . --eval-runs 3
```

- A/B 走的就是 `--eval` 的子进程运行器：每个用例是一个 `auriga -p` 子进程，在自己的单提交 git 快照工作区里跑，超时会真的杀掉。`--eval-repo` / `--eval-link` / `--eval-timeout` / `--eval-retries` / `--eval-runs` 对 `--improve` 同样生效。
- 两侧的系统提示各自写成一份变体文件，连同每个用例的事件日志一起落在 `--log-dir`（缺省 `.auriga/improve-logs`）：`.auriga/improve-logs/prompts/{baseline-1,candidate-2}.json`。判定之后还能读到当时到底跑的是哪份提示。
- 进度走 stderr，每行带 `baseline` / `candidate` 标记；提案与判据打印在 stdout。
- `--improve-proposal strategy` 让模型生成完整替换策略（JSON 校验失败时回落当前策略，人审可拒绝）；策略提案不做 A/B，直接走人审并按 `--strategy <path>` 版本化落盘（未给路径则仅内存生效）。不指定时默认 `prompt`。
- `--improve-pipeline <path>` 动态加载自定义改进流程 JS 模块（default 导出 pipeline 对象 `{ run(input) }` 或工厂，或命名导出 `pipeline`/`createPipeline`）；模块不存在/导入失败/形状不对时在花预算前退出 2。该参数仅本次运行生效；已批准的 `kind: "pipeline"` 提案会写入 `--pipeline-file`（默认 `.auriga/pipeline.json`）并在后续 `--improve` 自动加载，批准后还会先校验模块可加载再落盘。pipeline 提案与策略提案一样跳过 A/B、直接人审。`--pipeline-rollback <version>` 可把 `--pipeline-file` 恢复到历史版本（追加为新版本，不删除历史；未知版本列出全部可用版本）。
- 需要交互终端：批准这一步是人的决定，stdin 不是 TTY 时直接退出 2，不会先花掉整个 A/B 的预算。无人值守请用 `--eval`。
- 预算硬上限：默认每侧 20 次运行、单次 50 轮、累计 5 分钟；可用 `--improve-budget-runs` / `--improve-budget-turns` / `--improve-budget-time` / `--improve-budget-tokens` 调整（非法值退出 2）。开始前会做预检，runs / turns 明显放不下直接退出 2，时间上界超限只警告。超预算时打印已花掉的量并退出 1，提示文件保持不变，已跑完的用例日志留在 `--log-dir`。仓库级用例（单例 100–400 秒）建议显式放宽时间预算，见 [`docs/iteration/2026-12-06-au-60.md`](./docs/iteration/2026-12-06-au-60.md) 与 [`docs/iteration/2026-12-25-au-92.md`](./docs/iteration/2026-12-25-au-92.md)。

## License

从当前源码（`0.2.1` 起）采用 [Apache-2.0](./LICENSE)。`0.2.0` 及更早的已发布快照没有 LICENSE，不能倒推适用本许可证；需要那些版本的人应使用其原始发布物。

再分发时保留 [`LICENSE`](./LICENSE) 与 [`NOTICE`](./NOTICE)。

外部代码、文档和测试贡献在合并前需要同意 [CLA](./CLA.md)。CLA 不是版权转让：贡献者保留版权，但授予维护者包含再许可的广泛许可，以便项目未来调整许可证。具体流程见 [`CONTRIBUTING.md`](./CONTRIBUTING.md)。
