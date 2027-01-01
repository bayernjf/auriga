# 2026-12-31 agnes-flash real eval 单例复验（AU-150 阶段记录）

> 状态：done（AU-150 复验与决策完成；后续 A/B 转 AU-151）
> 最后核对：2026-12-31
> 事实源：本文档 + `.auriga/recheck-20261231/` 报告与 `.auriga/eval-logs/` 原始事件日志

## 1. 背景与前提核对

上一轮（2026-12-30）经 model-hub 当前默认模型 `agnes-flash`（Agnes 中国站 `agnes-3.0-flash`）跑 `evals/real` 全量为 **4/6 PASS**（`docs/iteration/2026-12-30-real-eval-agnes-flash.md`）：`usage-gaps` 49 turns 只读未改文件，`usage-swallow` 把 5xx 判为 REJECTED。本轮按建议先做 `usage-gaps`、`usage-swallow` 单例复跑，排除单次波动后再决定是否改 harness。

前提核对发现两点必须先澄清的事实：

1. **repo-map / LSP 默认开启不改变 `--eval` 基线**：v0.11.0 的 AU-144 / AU-145 只把默认开启应用在普通 CLI（`-p` / 交互）与 ACP；`src/cli/eval.ts` 的 `evalChildArgv()` 在未显式传 `--repo-map` / `--lsp` 时仍向 eval 子进程追加 `--no-repo-map` 与 `--no-lsp`。因此 2026-12-30 的 4/6 全量与当前 HEAD（`77cc0db`）在 eval 子进程配置上没有“默认开启前后”的差异，不需要为这一点重跑全量。
2. **本机缺少 `typescript-language-server`**：仓库 `node_modules/.bin` 与 `PATH` 中均未找到该可执行文件；即使显式传 `--lsp`，按 AU-145 设计也只会静默跳过诊断。

## 2. 复跑方法

- 基线代码：分支 `dev`，HEAD `77cc0db`；跑前执行 `npm run build` 与 `npm run typecheck` 通过。
- 不改受跟踪的 `evals/`：把两个用例的 `case.json` 原样复制到 gitignored 的 `.auriga/recheck-20261231/gaps-set/usage-gaps/` 与 `.auriga/recheck-20261231/swallow-set/usage-swallow/`，避免 `loadRealEvalSet` 扫描整个 `evals/real`。
- 与 2026-12-30 全量完全一致的运行参数，顺序执行（避免并发触发免费档 429）：

```bash
node dist/cli.js --eval .auriga/recheck-20261231/gaps-set --eval-repo . \
  --backend sandbox --sandbox-loopback --eval-timeout 1200000 \
  --eval-out .auriga/recheck-20261231/usage-gaps.json

node dist/cli.js --eval .auriga/recheck-20261231/swallow-set --eval-repo . \
  --backend sandbox --sandbox-loopback --eval-timeout 1200000 \
  --eval-out .auriga/recheck-20261231/usage-swallow.json
```

- 实际生效设置：`model={kind:"hub", model:"agnes-flash", endpoint:"http://127.0.0.1:8791"}`（默认读取 `~/.auriga/model.json`），全局 `maxTurns=50`（`usage-gaps` 用例覆盖 `160`），`dangerLevel=3`，`retries=0`，`runs=1`，`timeoutMs=1200000`，`backend=sandbox`，`sandboxLoopback=true`，`sandboxReadIsolation=true`，子进程 `--no-repo-map --no-lsp`。

## 3. 结果

| 用例 | 本轮状态 | 终止 / 判分原因 | turns / model_call | 耗时 | tokens | 与 12-30 对比 |
|---|---|---|---|---|---|---|
| `usage-gaps` | **FAIL（有效复跑）** | `term.reason=max_turns`；判分 `changed paths outside allowPaths: src/cli/args.ts`（范围检查短路，未跑隐藏测试） | 160 turns / 160 model_call（160 次全部 `ok:true`，平均约 3.5s，最大 63,332ms） | 562,270ms | total 20,057,554（prompt 20,040,814 / completion 16,740 / cacheReadTokens 19,764,992） | 12-30 为 49 turns `completed`、0 编辑；本轮开始实际编辑但越界 + 触顶。两次均 FAIL，但失败形态不同 |
| `usage-swallow` | **复跑无效（操作者中止，不计入模型基线）** | 无终止事件（上游额度耗尽进入限速后人工停止） | 仅 2 次 model_call 完成（第 1 次 1,247ms；第 2 次 301,358ms），第 3 次在途被中止 | 约 5.5 分钟（人工停止） | 第 1 轮 total 14,503（cacheRead 8,192） | 未测到模型完整执行，不能据此判 PASS 或 FAIL |

### 3.1 `usage-gaps` 轨迹细节

- 工具调用合计 160 次：`read_file` 61、`search_files` 51、`edit_file` 34、`read_dir` 8、`run_shell` 5、`update_plan` 1；`tool_error` 1 次（单轮发出多个工具调用，被运行器拒绝执行第 2 个）。
- 34 次 `edit_file` 分布在 9 个文件：`src/cli.ts` 11、`src/model/openai.ts` 7、`src/model/kit.ts` 6、`src/cli/args.ts` 5、`src/types.ts` / `src/model/usage.ts` / `src/cli/eval.ts` / `src/analysis/model-proposal.ts` / `src/memory/dream.ts` 各 1。
- 越界根因：模型自行增加 `--usage-feature` CLI 参数，5 次修改 `src/cli/args.ts`，而 `allowPaths` 不含该文件（goal 第 3 点要求的是 `ModelKitConfig.feature` 可配置，不要求新增 CLI flag）。最后一条 assistant 输出为 `"Wait, that's wrong — let me undo it and do it properly at the correct call sites.\n\n"`，说明 160 轮触顶时仍在撤销重做。
- **全程 0 次测试/类型检查命令**：5 次 `run_shell` 全是 `grep`/`sed`/`cat` 读取命令，没有任何 `vitest` / `tsc` / `npm test` / `npm run typecheck`，编辑后未做可执行验证并陷入反复改动。
- 沙箱读隔离生效：模型曾执行 `cd /Users/jiangfeng/000mycodes/auriga && grep ... handoff.md`，宿主仓库文件读取被 sandbox 拒绝（`grep: handoff.md: Operation not permitted`），未读到宿主工作区或 `evals/` 隐藏规格。

### 3.2 `usage-swallow` 复跑被上游配额打断的证据

- `usage-gaps` 在约 9.4 分钟内消耗约 2,006 万 prompt tokens（其中 1,976 万 cache read）后，`usage-swallow` 第 1 轮（1,247ms）正常返回，随后进入长等待。
- 直连上游探测（2026-12-30T17:02:51Z，即北京时间 2026-12-31 01:02:51）对 `https://api.agnes-ai.cn/v1/chat/completions`（模型 `agnes-3.0-flash`，`max_tokens=5`）返回 **HTTP 429**，`retry-after: 15`，正文错误码 `rate_limit_exceeded`，message 原文：

  > 今日文本额度已用完，当前处于限速模式：每 5 分钟可请求 1 次，请于 01:03:06 后重试。

- 子进程日志印证：第 2 次 `model_call` `elapsedMs=301,358`（301.4 秒，`ok:true`）——6 次尝试的 429 退避正好跨越 5 分钟限速窗口才挤进一次请求。在 20 分钟单例超时上限下，后续最多再跑 2～3 轮就会超时，得到的是限速造成的假失败。
- 因此在约 17:03:20Z 主动终止 runner 与子进程（进程组 SIGKILL），清理残留临时工作区 `/var/folders/.../auriga-eval-usage-swallow-ishr2u`；未生成 `usage-swallow.json` 报告。该次运行**不作为新的模型失败样本**。

## 4. 两轮综合结论与决策（2026-12-31 11:50 CST 更新，含第 7 节续验）

1. **最新全量基线仍是 2026-12-30 的 `agnes-flash` 4/6 PASS**；本轮只跑了单例复验，未重跑六例全量，但两个失败用例的稳定性画像已经明显清晰。
2. **`usage-swallow` 的失败不是稳定缺陷，而是单样本方差 + 上游不稳定**：12-30 失败是模型正则漏判 `4` 前缀导致的逻辑错误；第 7 节有效长窗口续验中，模型写出了明确判断 `status[0] === "4"` 的正确代码、跑通 `typecheck` 与 `build`，隐藏测试 **PASS**（报告 `passed: true`），只是随后第 14 次模型请求遇上游 HTTP 500 使 loop 以 `reason: "error"` 终止。**因此不为 `usage-swallow` 修改 harness。**
3. **`usage-gaps` 才是稳定瓶颈**：跨 12-30 与 12-31 有效样本 **2/2 FAIL**，但形态漂移（49 轮只读未改 vs 160 轮越界改 `src/cli/args.ts` 且零测试验证触顶）。已备好通用默认系统提示候选（见 7.4），本地验证门全绿，**但因端点仍处 1 次/5 分钟限速且间歇 500，暂不合并候选提示、待非限速端点恢复后做真实 A/B（跟踪 AU-151）**。
4. **AU-150（复验与本轮 harness 决策）收口为 `done`**；后续端点恢复后的 `usage-gaps` 候选 A/B 转交 AU-151。

## 5. 下一步（AU-151）

1. **等待 `agnes-flash` 退出限速与 500 抖动**（当前仍严格每 5 分钟放行 1 次，单次轻量探测返回 200 也会占用该窗口槽；跑 160 轮 `usage-gaps` 在该限速下需十几个小时，不现实）。
2. **恢复后做 `usage-gaps` 候选默认提示 A/B（已备好免重编译一键脚本）**：直接运行 `node .auriga/au151-ab/prompt-ab.mjs real usage-gaps 1200000 1`。脚本两侧跑**同一个** `dist/cli.js`，只通过 `EvalRunOptions.extraArgv` 分别传 `--prompt-file` 指向基线变体与候选变体（与 `--improve` 同一机制，含 argv 断言与变体回读校验），参数为 sandbox + loopback + read isolation、`caseTimeoutMs=1200000`、`retries=1`、`runs=1`。**不改源码、不重建 `dist/`、不污染工作树**。先看 `usage-gaps` 是否由 FAIL 转 PASS 且不越界、不退化轮数/token，再决定是否更新默认 `SYSTEM_PROMPT` 与全量基线。
3. 可选对照：若 model-hub 的 `deepseek-v4.1-flash`（StepFun 当前 402 `quota_exceeded`）或 Ark Plan（当前 400 `InvalidSubscription`）额度/订阅恢复，也可在非免费档上验证同一候选提示的跨模型泛化。

## 6. 产物与证据路径（均在 gitignored 的 `.auriga/`）

- 第一轮脚本与进度日志：`.auriga/recheck-20261231/run.sh`、`progress.log`
- 第一轮 `usage-gaps` JSON 报告：`.auriga/recheck-20261231/usage-gaps.json`
- 第一轮 `usage-gaps` 事件日志：`.auriga/eval-logs/auriga-eval-usage-gaps-VYA58X.jsonl`（哈希链完整，含 termination）
- 第一次 `usage-swallow` 中止日志：`.auriga/eval-logs/auriga-eval-usage-swallow-ishr2u.jsonl`（2 次已完成 model_call，无 termination）
- 第二次 `usage-swallow` 中止日志（10:09 CST 短跑）：`.auriga/eval-logs/auriga-eval-usage-swallow-V7zymY.jsonl`（1 次 model_call 后人工中止以让出窗口）
- 第三次 `usage-swallow` 长窗口完整跑完：`.auriga/long-window-20261231/usage-swallow.json` 与 `.auriga/eval-logs/auriga-eval-usage-swallow-e73bpV.jsonl`（14 次 model_call，含 termination `error`）
- 候选默认系统提示补丁（本地便捷副本，文本已固化在 7.4 节）：`.auriga/candidate-system-prompt-20261231.patch`（已 `git apply --check` 验证可干净应用）

## 7. 第二轮续验详细记录（2026-12-31 10:09～11:50 CST）

### 7.1 配额与备选模型探测

- 10:09:41 CST 轻量直连探测返回 HTTP 200（0.65s），一度看似额度恢复；但随后的 eval 第 1 轮 `model_call` 耗时 **290,910ms** 才在下一个 5 分钟边界成功——证明上游仍处于**严格每 5 分钟放行 1 次请求**的限速态，单次探测的 200 只是恰好消耗了一个窗口放行槽，**不能用单次 200 判断日额度已恢复**。
- model-hub `/pub/v1/models` 实时共 5 个模型；直连探测其他备选均不可用：
  - `deepseek-v4.1-flash`（StepFun）：HTTP 402 `quota_exceeded`；
  - `code`（`ark-code-latest`）与 `evolving`（`doubao-seed-evolving`）（Ark Plan）：HTTP 400 `InvalidSubscription`（AgentPlan 已过期）；
  - `code-payg` 为按量付费通道，本轮未擅自调用。
- 由此前例消耗额度后，10:09:49Z 启动的短跑（20 分钟超时）在第 1 轮完成后主动停止让出窗口；改用 `--eval-timeout 9000000`（2.5 小时本地参数覆盖，不改 `case.json`）单跑 `usage-swallow`，让它按 5 分钟/轮的节奏自然跑完以观察真实代码能力。

### 7.2 长窗口 `usage-swallow` 结果（02:15:56Z ～ 03:25:27Z）

| 指标 | 数值 |
|---|---|
| 判分结果 | **`passed: true`（`passRate: 1`），`timedOut: false`** |
| 终止原因 | `reason: "error"`（loop 第 14 次模型调用失败终止；`term.turns` 记为 13） |
| 耗时 | 报告 `elapsedMs = 4,164,384`（约 69.4 分钟，受 5 分钟限速拉长；12-30 未限速时仅 77,227ms） |
| Tokens | total **382,478**（prompt 381,140 / completion 1,338 / cacheReadTokens 359,040） |
| 模型调用 | 14 次 `model_call`：13 次 `ok:true`，1 次 `ok:false`（`elapsedMs=326,916`、请求 125,321 bytes、HTTP 500 `AgnesAI_error` / `do_request_failed`） |
| 工具调用 | `search_files` 1、`read_file` 3、`run_shell` 8、`edit_file` 1（合计 13） |

- **代码修改（1 次 `edit_file`，只改 `src/cli.ts`，未越界、未改测试）**：新增 `usageReportErrorObserver(reason)`，用 `/HTTP (\d{3})/` 提取状态码后显式判断 `status !== undefined && status[0] === "4"` 输出 `usage report REJECTED HTTP <status>`，否则输出 `usage report failed: <reason>`；并在 `adapterFor` 中接线 `kitConfig.onUsageReportError = usageReportErrorObserver`。与 12-30 失败的“匹配到任意 HTTP 状态码都输出 REJECTED”相比，这次补上了正确的 `4` 前缀判断。
- **验证**：编辑后运行 `npm run typecheck && npm run build 2>&1 | tail -5` 退出成功（无 tsc 报错）。随后第 14 次模型请求（让模型总结收尾）在上游重试约 327 秒后收到 HTTP 500，loop 以 `reason=error` 结束。
- **为什么 `reason: "error"` 仍 `passed: true`（已核对源码，非 bug）**：`src/eval/runner.ts:292` 的 `passed` 取 `check` 结论 `verdict.passed`；`:297` 的 `reason` 在通过时填 `run.term.reason`。runner 另提供 `isRetryableError`（`runner.ts:185-196`，正则含 `model request failed: (429|5\d\d)`）与 `--eval-retries`（默认 0，不重试；`:306` 只在 `r.retryable(run.term)` 且 `attempts <= r.retries` 时重跑）用于隔离基础设施失败。因此报告里 `passed: true` 表示**最终代码通过隐藏测试**，读报告时必须同时看 `reason`；以后真实 eval 建议带 `--eval-retries 1` 避免模型崩溃尾巴的半成品状态被直接判为通过。

### 7.3 跨轮稳定性对照

| 用例 | 12-30 全量样本 | 12-31 有效复跑样本 | 判断 |
|---|---|---|---|
| `usage-gaps` | FAIL：49 turns `completed`，0 编辑，隐藏测试 4/15 失败 | FAIL：160 turns `max_turns`，34 次编辑越界 `src/cli/args.ts`、0 次测试命令，范围检查短路 | **失败稳定（2/2），形态不稳定** → 值得做通用提示候选 A/B |
| `usage-swallow` | FAIL：16 turns，状态码正则未判 `4` 开头，隐藏测试 1/2 失败 | 代码 PASS：13 turns、1 次编辑正确判 `4` 开头、typecheck/build 过、隐藏测试全过；收尾遇上游 500（`reason: error`） | **失败不稳定（1/2 FAIL）** → 不改 harness |

### 7.4 候选默认系统提示（本地已开发、未合并）

为同时约束上述两类通用工程纪律问题（计划/只读收工、越界加参数、不跑验证、反复重读回滚），在临时 detached worktree（不在 `000mycodes` 下，避免仓注册表漂移；完成后已 `git worktree remove` 清理）开发：

- 改动文件：`src/session.ts`（`SYSTEM_PROMPT`）与 `tests/system-prompt.test.ts`（+4 项断言）。
- **改错即红**：先在未改提示词的 worktree 跑新测试，4 条新断言全部失败、原有 5 条通过；写入新提示后全绿。
- **全量本地门**：worktree 内 `npm run typecheck`、`npm test`（**134 文件 / 1433 项，1430 passed / 3 skipped**）、`npm run build` 全过。（注：worktree 的 `node_modules` 不能用软链指向主仓，否则 `eval-real-golden` / `eval-repo` 共 7 项会因 eval 工作区依赖解析失败；换 APFS 克隆真实目录后全部通过。）
- 候选 `SYSTEM_PROMPT` 全文：

```text
You are Auriga, a terminal coding agent. Complete the goal by reading files, editing files, and running shell commands. Stop as soon as the goal is done.

Work to completion, not just a plan: when the goal asks for code changes, apply them with editing tools. A plan or explanation alone is not completion.

Stay within the requested scope and constraints: make only the changes needed for the stated interface, and do not add unrequested CLI flags, options, or unrelated files.

Verify before finishing: after editing, run relevant tests or type checks and fix failures you introduced. When the goal specifies rules, ranges, or exact formats, verify boundary cases directly instead of assuming a loose pattern match is right.

Keep context and edits focused: read only relevant sections, avoid repeatedly re-reading unchanged files or rewriting code back and forth, and stop once the goal and its verification are complete.
```

- **未合并原因**：候选提示唯一针对性的未决用例是 `usage-gaps`，而当前 `agnes-flash` 限速 1 req/5min（160 轮最坏需约 13 小时）且伴随间歇 HTTP 500，无法做出可信的真实 A/B；未经真实 eval 验证不把默认提示改动推上 `dev`。主仓 `src/`、`tests/`、`dist/` 均未改动。

## 8. 第三轮尝试（13:00～13:20 CST）与免重编译 A/B 工具落地

1. **13:00 真实 A/B 尝试再次确认限速未解**：`usage-gaps` 基线首跑 `model_call` 仅用 1,803ms（再次撞上窗口空档），但紧接着第 2、3、4 次 `model_call` 分别耗时 **300,295ms / 300,500ms / 300,654ms**（每 5 分钟 1 次）。这种条件下 20 分钟单例超时必然在第 4 轮左右产生 timeout 假失败，因此在 05:18Z 左右干净停止 runner 与子进程、删除临时工作区，并校验 `git diff --quiet HEAD -- src/ tests/`、重建干净 `dist/` 后工作区完全干净（主仓 `git status` 无改动）。
2. **国际站与双探测确认**：
   - 直连国际站 `https://api.agnes-ai.com/v1/chat/completions` 两次（间隔 3s）均在 25s 报网络不可达 `No route to host`，不可用；
   - 13:18 CST 左右对 China 站 `api.agnes-ai.cn` 间隔 2s 连发两个 `max_tokens:5` 请求，均 **HTTP 429 `rate_limit_exceeded`**，响应给出下一窗口时刻（如 `请于 13:20:33 后重试`）与 `retry-after` 约 122～124s——双 429 可作为“仍在限速”的确证；日后判断“已恢复”必须要求**间隔 2s 的两个请求都 HTTP 200 且在数秒内返回**（单次 200 不足为凭）。
3. **落地免重编译 A/B 驱动脚本** `.auriga/au151-ab/prompt-ab.mjs`（本地 gitignored，无源码改动）：
   - 复用仓库现成的 `runEvalSuite`（`src/cli/eval.ts` 导出）、`writePromptVariant`（`src/improvement/prompt-store.ts` 导出，`--improve` 同款）与 `EvalRunOptions.extraArgv` 机制；
   - 两侧使用**同一个** `dist/cli.js`，仅靠 `--prompt-file` 加载各自变体 JSON（脚本内置 `loadPromptFile` 回读断言与 `evalChildArgv` 的 `--prompt-file` 位置断言，确认在 `--` 分隔符之前）；
   - 离线 `plumbing` 模式已实测通过：用 `--mock` 跑双提示臂微型 JSON 用例，两臂均 `PASS`（`passRate=1`，4 turns，`reason=completed`），报告分别写入 `.auriga/au151-ab/results/plumbing-1798694360808-baseline.json` 与 `plumbing-1798694360808-candidate.json`，`settings.promptVariant` 分别指向各自的变体文件，互不串扰。
   - 真实执行命令（端点双探测确认非限速后）：`node .auriga/au151-ab/prompt-ab.mjs real usage-gaps 1200000 1`。结果写入 `.auriga/au151-ab/results/real-usage-gaps-*-{baseline,candidate}.json` 与汇总 `.auriga/au151-ab/results/last-real-compare.json`。

## 9. 后续（2027-01-01）

守夜于 2027-01-01 00:04:51 双探针确认端点健康后自动启动 A/B，00:35:17 结束。baseline 126 turns 但越界修改 `docs/iteration/2026-12-07-usage-gaps.md` 判 FAIL；candidate 20 分钟 timeout（原始日志 113 次成功 `model_call`，尾部再次落入约 300s 限速等待，编辑均在 `allowPaths` 内但未收尾）。两臂均未 PASS，候选默认提示未合并，AU-151 仍 `open`；详见 `docs/iteration/2027-01-01-au151-ab-real-result.md`。
