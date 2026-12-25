# 2026-12-24：核心加固四批落地（S0–S3）

本轮按 `docs/design/17-hardening-execution-plan.md` 的 1→2→3→4 顺序推进四批：S0 收口小修、S1（R1 token 预算 + R2 `auriga stats`）、S2 记忆 P1（AU-73）、S3（R3 沙箱 + R5 真实任务 eval）。全部在 `dev` 分支上按原子提交落地，验证门收口为 **104 文件 / 966 项测试通过 + typecheck + build 全绿**。

## 提交清单

| 批次 | 提交 | 说明 |
|---|---|---|
| 方案 | `1d71b00` / `1c21b92` | 17 号方案与 AU-73/78–82 任务登记 |
| S0 | `36a1d11` | CLI 续接轮数补偿、ACP 退出前 flush usage、ACP 透传 `--compress` |
| S0 | `ea16916` / `704043f` | `resolveWithinCwd` realpath 校验 + 不存在 cwd 的最深存在前缀解析 |
| S0 | `16bf8f5` | 压缩摘要 usage 入账并写 `usage` 事件 |
| S0 | `456e4e2` | 文档标注无贡献者的扩展点与无生产调用者的 compact/rotate |
| S1a | `b746ec5` | 请求前 token 预算（`src/context/budget.ts` + `budget` 事件 + CLI/ACP 接线） |
| S1b | `638a848` | `auriga stats`（流式聚合、`--since`/`--cwd`/`--json`） |
| S2 | `a32770c` / `a822071` | `memory_note` 写边界 + 去重 + `read_memory` 扩展 + ADR-0010 |
| S3a | `6357bd2` | `run_shell` 可选 `sandbox-exec` 工作区沙箱 |
| S3b | `d525318` | 真实任务 eval 集 `evals/real/`（6 例）与判分 |

## S0 收口小修

- CLI `--resume` / `--continue` / `--resume --log-file` 的 `maxTurns` 按已用 assistant 轮数补偿。
- ACP `runAcpCommand` 用 `try/finally` 包住 `connection.closed`，退出前调用 `flushHubUsage()`。
- ACP 透传 `--compress`：`AcpOptions.compress` → `sessionRuntime` → `buildRuntime`。
- `resolveWithinCwd` 对路径做 realpath 校验（逐级解析最深已存在前缀），并修复不存在 cwd 的回退；`tests/tool-path.test.ts` 增加软链逃逸用例。
- `CompressingAssembler` 记录摘要 usage，经 `ContextAssembler.takeUsage()` 交给 loop 写 `usage` 事件并累加；`ModelSummarizer` 暴露 `lastUsage`。
- 文档标注：`architecture.md` §2.1 插件 `registerHook` 无贡献者、§2.5 `compactLog` / `FileEventLog.rotate` 无生产调用者。
- 回归测试 `tests/acp-flush-usage.test.ts`（真实 ACP 子进程 + 假 hub 的 SSE 流式响应）：诚实记录——把 finally 改回旧写法该测试仍会通过（Node 事件循环会等 fetch 完成），它固定的是「退出前会调用 flush」而非必然复现旧 bug。

## S1：R1 请求前 token 预算

- `src/context/budget.ts`：`estimateTokens`（ASCII 4 字符/token、非 ASCII 1.5 字符/token）、`estimateRequest`、`availableTokens(window, outputReserve, safetyMargin=2048)`、`BudgetCalibrator`（EWMA 0.3，按 `actual / estimated` 校准）、`applyBudget` 四级阶梯 `trim-tools → drop-turns → compress → abort`。
- 实现注记：`drop-turns` 保留至少 2 个非 system 消息组（不只保留最后一组），否则压缩阶梯在单测里不可达；`trim-tools` 保留头 2000 + 尾 1000 字符并写 `[trimmed N chars]`。
- `budget` 事件写入事件日志；请求返回后追加一条带 `actual` 的预算事件；摘要 usage 写 `usage` 事件并入 `usageTotal`；abort 时以 `error` 终止并带 `context budget exceeded` 理由。
- CLI：`--context-window <n>`、`--no-budget`；窗口来源 `--context-window` > 模型配置 `contextWindowTokens` > 关闭（非 mock 未配窗口时 stderr 提示一次）。ACP 会话通过 `contextWindowTokens` / `noBudget` 透传。
- 已知小缺口：`--eval` 子进程未透传 `--context-window`。

## S1：R2 `auriga stats`

- `src/stats/aggregate.ts`：`StatsAccumulator` + `aggregateSessions` + `formatStats`；报告字段含 `sessions`、`terminations`、`turns{p50,p90,max}`、`tokens`、`tools`、`readMemoryCalls`、`errors`、`badLines`。
- `src/cli/stats.ts`：`parseSince` 支持 `Nd/Nh/Nm/YYYY-MM-DD`；`readline` 流式逐行解析，坏行计数不崩；`--cwd` 按 cwdKey、`--since` 按 mtime、`--json` 输出原始报告。
- 真实会话目录实测：143 sessions、terminationEvents=135、badLines=0、prompt=15,290,869 / completion=341,649 / cached=13,717,392 / total=15,632,518，terminations aborted=1 / completed=88 / error=40 / max_turns=6；独立 Python 脚本复核 sessions、prompt tokens、terminations 三项一致。

## S2：记忆 P1（AU-73）

- 写边界：`memory_note` 必须带 `ctx.sessionId`（否则 fail-closed），只写 `status:"unverified"`，永不写 active；provenance 记 `{sessionId, turn?}`。
- 去重：`src/memory/dedupe.ts` 同 hash 且 active/unverified 视为精确重复；英文词 + CJK 2-gram 的 Jaccard ≥ 0.8 视为近似重复（写入 `disputed` 并注明 similar to）。
- 读侧：`read_memory` 支持 `query/type/status/id/limit/history`；`history` 沿 `supersedes` / `supersededBy` 链按 createdAt 排序；非 active 条目输出带 status 标注。
- 决策记录：`docs/decisions/ADR-0010-memory-write-trust.md`（Accepted，2026-12-24）——写入按信任等级、Dream 是 active 唯一写者。
- 会话坐标注入覆盖 CLI、交互会话、ACP `session/prompt` 与 resume 路径。

## S3：R3 `run_shell` 最小隔离

- `src/tools/sandbox.ts`：`buildSandboxProfile` 生成 `(allow default)` → 可选 `(deny network*)` → `(deny file-write*)` → `(allow file-write* ...)`（cwd、`/private/tmp`、`/tmp`、`~/.auriga`、`/dev/null`）；`wrapShellCommand` 用 `/usr/bin/sandbox-exec -p <profile> /bin/sh -c <cmd>`。
- 实现实测（与原方案的两处偏差已修正）：
  1. SBPL 规则顺序在后写生效上成立（deny 之后写 allow 的白名单有效）；
  2. 子路径匹配的是内核看到的真实路径：macOS 的 `/var/folders/...` 必须 `realpathSync` 成 `/private/var/folders/...`，否则 cwd 内的写入也会被拒。profile 因此对每个可写目录 canonicalize 并去重（`/tmp` 与 `/private/tmp` 合并成一条）。
- CLI `--sandbox <off|workspace>`（默认 off）、`--sandbox-network`；`ctx.sandbox?.mode === "workspace"` 且平台支持时包装 spawn，否则直通并在 stderr 提示一次。默认行为与旧版逐字节一致。
- `tests/sandbox.test.ts` 8 项：profile/转义/路径/参数/平台 6 个单测 + macOS 集成 2 个（cwd 内写成功、外部文件写/删被拒；网络默认拒、`allowNetwork` 放行）。

## S3：R5 真实任务 eval

- 新增 `evals/real/` 六例：`zip-bomb-bound`、`credential-paths`、`usage-swallow`、`package-model-kit`、`usage-gaps`、`usage-drain`（case 名按目录排序；各例 `baseCommit`、`testFile`、`timeoutSec=180`、`allowPaths` 见各 `case.json`）。
- `src/eval/real.ts`：`parseRealCase` 校验字段与安全相对路径；`loadRealEvalSet(dir, repoPath)` 校验 `baseCommit` 可解析、`testFile` 存在于 repo；`changedPaths` 解析 `git status --porcelain`（含 rename 两侧）；`changesAllowed` 要求全部改动落在 `allowPaths`（精确文件或目录前缀）。
- 判分顺序：先查 `allowPaths`，再注入 repo 中 `testFile` 当前内容到 worktree 并跑 `node_modules/.bin/vitest run <testFile>`，最后删除注入文件；`timeoutSec` 作为 hidden test 超时。
- 运行器扩展：`EvalCase` 增加 `repoRef?: string` 与 `timeoutMs?: number`；`runEvalSet` 按 case 取 worktree ref，`sampleCase` 按 case 取超时；`makeWorkspace(caseName)` 外部 API 保持兼容。
- 实现注记：harness 在 worktree 里把 `node_modules` 做成软链，`.gitignore` 的 `node_modules/` 只匹配目录不匹配软链，`git status --porcelain` 会报 `?? node_modules`；`changedPaths` 因此忽略「未跟踪的软链」，`tests/eval-real.test.ts` 固定了这一点。
- CLI：`--eval <path>` 指向目录时走 `loadRealEvalSet`，`--eval-repo` 默认取 cwd；JSON 文件仍走旧 loader。
- **三向验证（手动实测）**：对每个 case 建 `baseCommit` worktree 与 `HEAD` worktree（软链 node_modules），调用 case 的 `check`：

| case | baseCommit | HEAD |
|---|---|---|
| `credential-paths` | false | true |
| `package-model-kit` | false | true |
| `usage-drain` | false | true |
| `usage-gaps` | false | true |
| `usage-swallow` | false | true |
| `zip-bomb-bound` | false | true |

  跑完 `git worktree list` 无新增残留。单测 `tests/eval-real.test.ts` 5 项（loader 6 例/坏字段/不存在 commit 与 testFile、allowPaths 判定、临时 git 仓库改动解析）。
- **未执行**：真实模型串行跑 6 例（本轮只做实现与三向判分验证，不额外消耗模型预算，未伪造结果）。

## 验证与未做项

- 收口验证门：`npm run typecheck` + `npm test`（104 文件 / 966 项）+ `npm run build` 全绿。
- 未做/后置：真实模型 eval 跑分；记忆 P2–P4（AU-74～76）；`--eval` 子进程透传 `--context-window`；非 macOS 沙箱（按设计直通并提示）。

## 发布与收口

- 版本提交：`39d9a8c chore(release): bump version to 0.3.0`（`CHANGELOG.md` 把 `[Unreleased]` 收口为 `[0.3.0] - 2026-12-24`，`package.json` / `package-lock.json` 升 0.3.0）。
- PR #40 `Release v0.3.0: hardening batch`：首次 CI 因 Actions 浅克隆缺少 `evals/real` 引用的 baseCommit，在 `tests/eval-real.test.ts` 失败；补 `.github/workflows/ci.yml` 的 `fetch-depth: 0`（`bc448eb`）后 Node 22 / 24 通过。
- 合并与发布：PR #40 以 merge commit 合入 `main`（`3a57525`），main CI 绿（run 51588361575）；annotated tag `v0.3.0` 推送；GitHub Release 创建并附 `bayjf-auriga-0.3.0.tgz`（375 文件）与 `.sha256`：https://github.com/bayernjf/auriga/releases/tag/v0.3.0 。tarball SHA-256：`f4784e5afdacacc16470e644fe9036fc22185c3a7ea3ffa19ff69044afdead1b`。
- **npm 发布完成（2026-12-24/25）**：用 `auriga-publish-local`（bypass-2FA granular token）在 `v0.3.0` 提交显式传 `--//registry.npmjs.org/:_authToken` 完成，`@bayjf/auriga` 的 npm latest 已为 `0.3.0`。此前本机 `npm whoami` / `npm publish` 报 `ENEEDAUTH`（classic token 需 OTP），换 bypass-2FA token 后解决。注：Release 附件 tarball 375 文件混入 3 个死文件 `dist/model/hub.*`（源码 `src/model/hub.ts` 已删），npm 包为干净 372 文件。