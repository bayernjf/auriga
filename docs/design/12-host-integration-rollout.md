# 宿主接入落地排期（H1–H6）

> 状态：active
> 最后核对：2026-12-05
> 事实源：本文档（顺序、拆解、目标日期）。方案与规格在 [`11-host-integration.md`](11-host-integration.md)；
> **进度状态只在 [`../../handoff.md`](../../handoff.md) 的待办表里维护**，本文档不记进度。

## 1. 这份文档回答什么

方案（[`11-host-integration.md`](11-host-integration.md)）定的是「做成什么样」。本文档定「先做哪个、每个里程碑拆成哪些任务、
怎么验收、什么时候需要谁的决定」。依据是 owner 2026-12-05 的指令：方案已定，由 agent 排期并安排落地顺序，拿不定的再问。

## 2. 排期原则

1. **先修「假成功」**。`-p` 失败时退出码是 0，现有调用方会把失败读成成功。H1 小而独立，排第一。
2. **先能被驱动，再谈被发现**。登记（H6）只是让人找得到；找回来却驱动不了，等于白登记。所以契约（H2、H3）排在登记前。
3. **风险大的先做**。H2 引入新的协议层和第一个运行时依赖，是全套里技术不确定性最高的一块，排在 RSI 支线之前验证。
4. **主干串行，支线并行**。宿主主线在一个会话里按序推进；文件不重叠的工作可以放到另一个会话并行。
5. **每个里程碑是一次独立迭代**。功能提交自带测试，文档另提，提交前过验证门（`npm run typecheck && npm test && npm run build`）。
6. **对外动作逐项授权**。发布到 npm、提 PR、提 issue，每一项单独取得 owner 同意后再做。

## 3. 落地顺序

「工作段」= 一个专注会话（约半天）能完成的量。目标日期按 2026-12-06 开工、每天至少推进一个工作段估算，
是目标不是承诺。

| 序 | 批次 | 里程碑 | 待办 | 会话 | 前置 | 工作段 | 目标日期 |
|---|---|---|---|---|---|---|---|
| 1 | 先行 | H1 命令行基线 | AU-54 | 主 | 无 | 1–2 | 2026-12-06（至迟 12-07） |
| 2 | 主干 | H2 ACP server | AU-55 | 主 | H1 | 2 | 2026-12-07 ～ 12-08 |
| 2′ | 支线 | RSI：`--improve` 接 `--eval` 运行器 | AU-60 | 副 | H1 | 1–2 | 2026-12-07 ～ 12-08（与 H2 并行） |
| 3 | 主干 | H3 会话、注入、多轮 | AU-56 | 主 | H2 | 2–3 | 2026-12-09 ～ 12-11 |
| 4 | 补全 | H4 上下文与技能 | AU-57 | 主 | H3 | 1 | 2026-12-12 |
| 4′ | 补全 | H5 hooks | AU-58 | 副 | H3 | 1 | 2026-12-12（与 H4 并行） |
| 5 | 对外 | H6 登记与上游 | AU-59 | 主 | H1–H5、许可证 | 1，另有外部等待 | 2026-12-13 起 |

依赖关系：

```
H1 ──► H2 ──► H3 ──┬──► H4 ──┐
 │                 └──► H5 ──┴──► H6 ──► （等上游响应）
 └──► AU-60（RSI 支线，文件不与 H2 重叠）
```

### 为什么是这个顺序

- **H1 第一**：它修的是一个已经存在的隐患，而且后面每个里程碑的验收都要靠退出码判断成败。
- **H2 紧跟 H1**：ACP 是诉求的核心，也是最大的技术不确定点（官方 SDK 在 Node 20 上能否用、hub 路径有没有文本流）。
  H2 的第一个任务就是技术验证，结论不理想时只影响 H2 自己。
- **H3 排在 H2 后**：会话存储、多轮、MCP 注入都挂在 H2 建立起来的会话对象上。
- **H4、H5 排在 H3 后**：H4 的「客户端下发系统提示」和 H5 的 hooks 载荷（会话 id、日志路径）都依赖 H3 的会话存储。
  两者互不依赖、改动的文件不重叠，可以并行。
- **H6 最后**：登记需要可发布的包（许可证、发布授权）和能被驱动的东西（H2、H3）。提前发布一个驱动不了的 agent 没有意义。
- **RSI 支线与 H2 并行**：`--improve` 接运行器改的是 `src/cli/improve.ts`、`src/improvement/`、`src/eval/runner.ts`，
  与 `src/host/` 不重叠。RSI 仍是长期定位（HR-08），不让它无限期排在宿主接入后面。

没有采用的做法：

- H1 之后立刻发布（H6 提前）：那时还没有 `auriga acp`，宿主拿到也驱动不了。
- 宿主接入全部做完再回 RSI：连续 5 个里程碑不碰主线，风险是「尺子」和噪声标定（AU-46～AU-51）的上下文断掉。

## 4. 什么时候需要谁的决定

| 决定 | 谁 | 截止 | 不给的后果 |
|---|---|---|---|
| 许可证（Registry 必填） | owner | 2026-12-12，H6 开工前 | H6 只能做不依赖许可证的部分；H1–H5 不受影响 |

npm 发布授权与包名已拍板（2026-12-05）：公开发布，包名 `@bayjf/auriga`。

其余事项已按 owner 的授权由 agent 定下，清单见 [`11-host-integration.md`](11-host-integration.md) §16。

## 5. 各里程碑拆解

「计划文件」是按现有代码预计要新增或修改的位置，动手时以实际为准。

### H1 命令行基线（AU-54）

目标：任何集成方都能靠退出码判断成败；命令行向主流无头惯例靠拢；包具备可发布的形态。规格见设计 §8、§12。

| 编号 | 任务 | 计划文件 | 测试 |
|---|---|---|---|
| H1-1 | `-p` 失败时非零退出（0 成功 / 1 运行未正常结束 / 2 用法或配置错误） | 新增 `src/cli/exit.ts`；`src/cli.ts` 的 print 分支 | 新增 `tests/cli-exit.test.ts`：用构建产物起子进程，覆盖 0 / 1 / 2 三类 |
| H1-2 | 认 `--`，之后的 token 一律当提示词 | `src/cli/args.ts`；`src/cli/eval.ts` 的 `evalChildArgv` 在 goal 前加 `--` | `tests/cli-args.test.ts`、`tests/cli-eval.test.ts` |
| H1-3 | `--output-format text\|json`；`--json` 保留为别名 | `src/cli/args.ts`、`src/cli.ts` | 同上 |
| H1-4 | 免确认开关别名：`--dangerously-skip-permissions`、`--permission-mode default\|bypassPermissions`（设计 §8.5） | `src/cli/args.ts`、`src/cli.ts` | 与 `--danger-level 3` 等价；其他取值退出 2 |
| H1-5 | `doctor` 子命令 | 新增 `src/cli/doctor.ts` | 新增 `tests/cli-doctor.test.ts`（注入 home 与 env，不联网） |
| H1-6 | 包可发布：`files`、`prepack`；`private` 留到 H6 再去掉 | `package.json` | `npm pack --dry-run` 的文件清单 |
| H1-7 | Node 下限实测：CI 矩阵 20 / 22 / 24，本地用 fnm 三个版本各过一遍验证门，按结果下调 `engines` | `.github/workflows/ci.yml`、`package.json` | 本地三版本验证门 |
| H1-8 | 文档 | `README.md`、`handoff.md`、迭代记录、素材 | — |

提交切分：`fix(cli)` 退出码 → `feat(cli)` `--` → `feat(cli)` `--output-format` → `feat(cli)` 权限开关别名 →
`feat(cli)` `doctor` → `chore` 包与 CI → `docs`。前五个各带自己的测试。

验收（全部满足）：

1. `auriga -p --mock -C <临时目录> "say hi"` 退出 0。
2. `MODEL_HUB_URL=http://127.0.0.1:9 MODEL_HUB_TOKEN=x auriga -p -C <临时目录> "say hi"` 退出 1，stdout 仍有 `"reason":"error"`。
3. `auriga -p --mock -- "say --hi"` 不再报 `unknown option: --`。
4. `--output-format json` 输出单个 JSON 对象，`text` 输出纯文本；两者与 `--json` 冲突时退出 2。
5. `--dangerously-skip-permissions`、`--permission-mode bypassPermissions` 与 `--danger-level 3` 行为一致；`--permission-mode` 的其他取值退出 2。
6. `auriga doctor` 逐项输出，无失败时退出 0；用 `--model-config` 指向不存在的文件时退出 1，且输出里没有 token。
7. `npm pack` 的包解开只有 `dist/`、`package.json`、`README.md`；`npx <tgz> --version` 能输出版本号。
8. `--eval` 相关测试全绿（子进程加 `--` 后不回归）。
9. Node 20.20.2、22.23.1、24.22.2 下验证门各过一遍。

### H2 ACP server（AU-55）

目标：一个讲 ACP 的客户端不改代码就能起会话、看到流式文本与工具调用、回答权限请求、中断。规格见设计 §6、§7。

| 编号 | 任务 | 计划文件 | 测试 |
|---|---|---|---|
| H2-0 | **技术验证**：装官方 SDK，在 Node 20 与 22 上各完成一次 `initialize` 握手 | `package.json` | 结论写进迭代记录 |
| H2-1 | hub 适配器补 `generateStream`（现在走 model-hub 时没有文本流） | `src/model/hub.ts` | hub 路径下 `onDelta` 被调用 |
| H2-2 | 内部事件流：`HostEvent`、日志事件到事件的映射、日志分流 | 新增 `src/host/stream.ts` | 新增 `tests/host-stream.test.ts` |
| H2-3 | 每会话装配：从 `src/cli.ts` 抽出运行时构建，CLI 与 ACP 共用 | 新增 `src/host/runtime.ts`；`src/cli.ts` | 现有 CLI 测试不回归 |
| H2-4 | ACP server：`auriga acp`，基线四方法加 `session/update`；prompt 接受 `text` 与 `resource_link` 块；stdout 只写 ACP 消息 | 新增 `src/host/acp/` | 新增 `tests/acp-server.test.ts`：官方 SDK 客户端 + mock 模型走全链路；另有一条起真实子进程验证 stdio 接线 |
| H2-5 | 权限请求：`acp` 默认只读（`--danger-level 0`），D1 及以上问客户端；`ClientPermission` 与 `session/request_permission` | 新增 `src/host/permission.ts` | 放行一次、总是放行、拒绝、总是拒绝、取消、未知结果、客户端没实现这个方法 |
| H2-6 | 取消与错误映射 | `src/host/acp/` | 运行中取消 → `cancelled`；模型失败 → JSON-RPC error，进程不退出；会话不存在 → `-32002` |
| H2-7 | `authenticate` 与 `authMethods`（Registry 只收支持认证的 agent） | `src/host/acp/` | 握手声明；配置可用回 `{}`，不可用回带指引的错误 |
| H2-8 | 一致性：跑官方的 `acp-tck`（本机已有 `uvx`），失败项逐条判断；它按上游草稿校验，结果只作参考 | — | 结果写进迭代记录 |
| H2-9 | 真实模型冒烟一轮 | — | 迭代记录留证据 |
| H2-10 | `doctor` 加 ACP 自检；文档 | `src/cli/doctor.ts`、`README.md`、`handoff.md`、迭代记录、素材 | — |

H2-0 的决策规则：SDK 在 Node 20 与 22 上都能完成握手，就按本计划用 SDK；否则改为自研协议层、SDK 只作开发依赖
（类型与一致性测试），H2 增加 1 个工作段，后面的日期顺延。

验收：设计 §2 产品级验收第 1 条，由 `tests/acp-server.test.ts` 用官方 SDK 客户端证明；真实模型冒烟一轮通过。

### H3 会话、注入、多轮（AU-56）

目标：会话按 id 续接；宿主能递来 MCP servers、模型选择和多轮输入。规格见设计 §7.5、§7.8–§7.9、§9。

| 编号 | 任务 | 计划文件 | 测试 |
|---|---|---|---|
| H3-1 | 会话存储：目录规则、创建、按 id 加载、`--session-id` | 新增 `src/host/session/store.ts` | 落盘位置；id 冲突退出 2 |
| H3-2 | CLI 续接：`--resume <id>`、`--continue`；`-p --json` 增加 `sessionId` 与 `usage` | `src/cli/args.ts`、`src/cli.ts` | 第二轮请求带上第一轮的消息 |
| H3-3 | ACP 会话方法：`session/list` / `load` / `resume` / `close` / `delete`，声明对应能力；未完成的工具调用在加载时以 `tool_error` 结案，不重跑 | `src/host/acp/` | 回放顺序；重连后上下文一致；`close` 取消并释放；`delete` 幂等 |
| H3-4 | 模型配置项：`configOptions` 里的模型下拉项与 `session/set_config_option`；每个会话自己的模型适配器 | `src/host/acp/`、`src/model/hub.ts` | 切换后下一个 prompt 用新模型；未知值回 `-32602` |
| H3-5 | MCP 注入：transport 支持 `env`；`--mcp-config`；ACP `mcpServers`（`env` 是数组，转成映射）；MCP 工具加命名空间 `mcp__<server>__<tool>` | `src/mcp/stdio.ts`、`src/mcp/load.ts`、`src/host/runtime.ts` | mock server 经 `--mcp-config` 可调用；内置工具不被遮蔽；`env` 到达子进程；`env` 的值不出现在日志里 |
| H3-6 | `--model` | `src/cli/args.ts`、`src/cli.ts` | 映射到 hub 的 alias 或模型代码 |
| H3-7 | `stream-json` 输出与 `--input-format stream-json` 多轮 | `src/cli.ts` | 行的顺序；stdin 关闭后按最后一轮的结果退出 |
| H3-8 | 会话结束（含中断）时关闭 MCP 子进程 | `src/host/acp/`、`src/cli.ts` | 无残留进程 |
| H3-9 | 可选：模型配置加 `contextWindowTokens`，配了才发 `usage_update` | `src/model/config.ts`、`src/host/acp/` | 不配时不发；配了 `used` / `size` 正确 |
| H3-10 | 环境变量原样透传的文档与测试 | `src/tools/builtin/run-shell.ts`（仅注释）、`tests/` | shell 工具里读得到名字含 `TOKEN` 的变量 |
| H3-11 | 文档 | `README.md`、`handoff.md`、迭代记录、素材 | — |

验收：设计 §2 产品级验收第 1 条的后半（断开后续接）与第 2 条（无头命令行驱动）。

### H4 上下文与技能（AU-57）

目标：不显式传 `--skills` 也能发现技能；工作区的 `AGENTS.md` 自动进系统提示；宿主可以追加系统提示。规格见设计 §10。

| 编号 | 任务 | 计划文件 | 测试 |
|---|---|---|---|
| H4-1 | `AGENTS.md` 发现：cwd 到 git 根逐级收集，外加 `~/.auriga/AGENTS.md`，32 KB 上限 | 新增 `src/context/workspace.ts` | 多级目录的顺序；非 git 目录只取 cwd；上限 |
| H4-2 | 技能发现：`<git 根>/.agents/skills/` 与 `~/.agents/skills/`，与 `--skills` 合并 | `src/context/workspace.ts`、`src/skill/load.ts` | 同名时显式指定的优先 |
| H4-3 | 系统提示合成与 `--append-system-prompt`；ACP 客户端系统提示走同一入口 | 新增 `src/context/system-prompt.ts`、`src/session.ts`、`src/host/acp/` | 优先级规则；版本化 prompt 仍然生效 |
| H4-4 | 文档 | `README.md`、`handoff.md`、迭代记录、素材 | — |

### H5 hooks（AU-58）

目标：宿主靠 hooks 收到生命周期事件；`PreToolUse` 能否决工具调用。规格见设计 §11。

| 编号 | 任务 | 计划文件 | 测试 |
|---|---|---|---|
| H5-1 | 接通插件 hooks（现在被收集但没传给 loop） | `src/host/runtime.ts` | 注册的 Hook 在 CLI 路径被调用 |
| H5-2 | `~/.auriga/settings.json` 读取与校验；只读用户级配置 | 新增 `src/host/hooks/settings.ts` | 坏 JSON 报错不崩溃 |
| H5-3 | 事件执行器：按事件与 matcher 起命令，紧凑 JSON 走 stdin，带超时；六个事件 | 新增 `src/host/hooks/runner.ts` | 一个把事件写到文件的 hook，一轮后按序出现 SessionStart → UserPromptSubmit → PreToolUse → PostToolUse → Stop；另有一条用例触发 `PermissionRequest` |
| H5-4 | 裁决：`PreToolUse` 的 deny 让工具不执行，理由回给模型 | 新增 `src/host/hooks/permission.ts` | deny 时工具不执行 |
| H5-5 | 兼容样本：对照 `~/.orca/agent-hooks/claude-hook.sh` 的输入约定 | — | 手工：注册该脚本跑一轮不报错 |
| H5-6 | 文档 | `README.md`、`handoff.md`、迭代记录、素材 | — |

### H6 登记与上游（AU-59）

目标：能从 ACP Registry 找到 auriga、安装、启动。规格见设计 §12。对外动作逐项授权。

| 编号 | 任务 | 前置 | 产出 |
|---|---|---|---|
| H6-1 | 加 LICENSE，`package.json` 写 `license` | owner 定许可证 | 仓库里的 LICENSE 文件 |
| H6-2 | 去掉 `private`、`publishConfig`、版本号 | 已拍板：公开发布，包名 `@bayjf/auriga` | 可发布的包 |
| H6-3 | `auriga update` | H6-2 | 非 npm 安装时安全跳过 |
| H6-4 | 发布演练 `npm publish --dry-run`，核对包内容无密钥，确认 `@bayjf` scope 可以公开 | owner 在本机 `npm login`（登录已失效） | 演练记录 |
| H6-5 | 正式发布 | owner 逐项授权 | npm 上的包 |
| H6-6 | Registry PR：条目 JSON 与 SVG 图标（仓库目前没有图标，需要画一个） | owner 授权提 PR | PR 链接 |
| H6-7 | 端到端：从 Registry 条目启动，用第三方 ACP 客户端完成一轮 | H6-5、H6-6 合并 | 验证记录 |
| H6-8 | 上游沟通：Multica 请求通用 `acp` 协议族或新增 `auriga` 族；Orca 请求加入名单 | owner 逐项授权提 issue | issue 链接；是否收录由对方决定 |

验收：设计 §2 产品级验收第 1 条里的「从 ACP Registry 找到 auriga、安装」；第 3 条（Orca 式终端托管）在 H1、H5 完成后即可手工验证。

## 6. 分支与发布批次

`dev` 在 PR #29（`dev → main`）合并前是冻结的。开发全部在本地叠加分支上进行，不推送；合并由负责 git 的会话在发布窗口执行。

| 航班 | 内容 | 版本 | 条件 |
|---|---|---|---|
| A | AU-51（8 个提交）+ AU-52 / AU-53 文档 + H1（+ AU-60 若已完成） | 0.2.0 | PR #29 已合并，`dev` 与 `main` 一致 |
| B | H2 + H3 | 0.3.0 | 航班 A 已发布；首个可公开发布的版本 |
| C | H4 + H5 + H6 的代码部分 | 0.4.0 | 航班 B 已发布；对外动作另等授权 |

- 每个里程碑一个分支，从上一个里程碑的 tip 叠加：H1 从 `feature/au-52-host-integration` 起，之后依次叠加。
  并行的支线（AU-60、H5）从共同祖先起，合入时排在它所依赖的里程碑之后。
- 版本号在进入发布航班时统一递增。
- **2026-12-05 复核**：PR #29 一次把 H1 + H2 + H3 合进了 `main`，航班 A 与 B 的内容同批进入，无法再按原表分别发布。实际 tag 方案、公开上线清单与发布 Runbook 见 [`13-release-and-distribution.md`](./13-release-and-distribution.md) §5。
- **2026-12-06 拍板**：采用 `13` 号文档 §5.3 的 A′——`v0.2.0` = H1–H3 + 发布准备，打在发布准备合并后的 `main`；`v0.3.0` = H4 + H5；`v0.4.0` = H6。
- 一个窗口可以合并多个分支；合并顺序 = 本文 §3 的顺序。

## 7. 跟踪与重排

- 状态只在 `handoff.md` 待办表里改（`planned` → `open` → `done`），完成一个里程碑即更新，并在迭代记录与素材里留证据。
- 目标日期滑动：某个里程碑超出预估 1 个工作段以上，后面的日期顺延，并在 handoff 记一句原因。顺序默认不变。
- 顺序可以变的两种情形：
  - H2-0 技术验证不通过：H2 改自研，工期加 1 段，其余顺延。
  - 上游（Multica、Orca）主动回应：H6 的上游沟通提前，但发布与登记的顺序不变。
- 每个里程碑收尾：命令格式有变化的同步 `README.md` 与 `handoff.md`；迭代记录与素材各一份。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-05 | 首版：落地顺序、目标日期、各里程碑任务与验收、决策截止点、发布批次 |
| 2026-12-05 | owner 拍板 npm 公开发布（`@bayjf/auriga`）：从待决表移出，H6 的前置只剩许可证 |
