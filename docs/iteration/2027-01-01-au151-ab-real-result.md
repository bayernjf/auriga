# 2027-01-01 AU-151 `usage-gaps` 候选默认提示真实 A/B 结果

> 状态：已由 2027-01-02 candidate-only 补跑关闭（AU-151 关闭为 `done`；候选提示不合并）
> 最后核对：2027-01-02
> 事实源：本文档 + `.auriga/au151-ab/`（本地 gitignored）守夜日志、汇总、报告与事件日志
> 后续：2027-01-02 candidate-only 补跑有效完成但隐藏测试 14/15 失败（`degraded` 断言），见 `docs/iteration/2027-01-02-au151-candidate-only.md`

## 1. 结论

- 2027-01-01 00:04:51 CST，守夜脚本（`.auriga/au151-ab/watch-and-run.py`）的双探针首次得到 `healthy_pair=True`：间隔 2 秒的两个 `max_tokens:5` 请求均为 HTTP 200（0.61s / 0.64s）；00:05:24 的 +30s 确认仍为双 200 后，自动启动 `node .auriga/au151-ab/prompt-ab.mjs real usage-gaps 1200000 1`。
- 00:35:17 CST，A/B 结束，`returncode=0`，`watcher-exit.json` 记录 `status=completed`；守夜进程已退出，当前没有后台等待/运行中的守夜或 eval 进程。
- **两臂均未 PASS**：
  - **baseline**：`passed=false`，`reason="changed paths outside allowPaths: docs/iteration/2026-12-07-usage-gaps.md"`（范围检查短路，未跑隐藏测试）；126 turns，589,507ms，total tokens 11,564,311。
  - **candidate**：`passed=false`，`reason="timeout"`；1,200,000ms 超时被杀，报告记 `turns=0`（超时样本按 runner 设计不判分、不记部分 turns），原始日志实际有 113 次成功 `model_call`，编辑路径均在 `allowPaths` 内，但仍在接线途中被中止，**没有有效 PASS/FAIL 结论**。
- 因此本轮**不能证明候选默认 `SYSTEM_PROMPT` 有效**，不合并候选提示；2026-12-30 `agnes-flash` 全量 **4/6 PASS** 基线保持不变；AU-151 仍为 `open`。

## 2. 执行条件

- 模型：经 model-hub 的 `agnes-flash`（Agnes 中国站 `agnes-3.0-flash`）；`endpoint=http://127.0.0.1:8791`。
- 两侧共用同一个 `dist/cli.js`（HEAD `040a825`），仅通过 `EvalRunOptions.extraArgv` 传不同 `--prompt-file`（baseline-prompt.json / candidate-prompt.json）；脚本内置变体回读与 argv 顺序断言。
- 运行设置：`caseName=usage-gaps`、`caseTimeoutMs=1200000`（20 分钟）、`retries=1`、`runs=1`、`backend=sandbox`、`sandboxLoopback=true`、`sandboxReadIsolation=true`、`maxTurns=160`（用例级）。
- A/B 期间未改仓库源码、测试、`evals/` 或 `dist/`；`.auriga/au151-ab/cand.patch` 仍未应用。

## 3. 结果对比

| 臂 | 报告结果 | 原因 | turns / model_call | 墙钟耗时 | tokens（total） | 关键证据 |
|---|---|---|---|---|---|---|
| baseline | `passed=false` | `changed paths outside allowPaths: docs/iteration/2026-12-07-usage-gaps.md` | 126 turns / 126 次 `model_call`（全部 `ok`） | 589,507ms（约 9.8 分钟） | 11,564,311（prompt 11,542,050 / completion 22,261 / cacheRead 11,363,456） | 28 次 `edit_file` + 1 次 `write_file`，其中修改了越界的 `docs/iteration/2026-12-07-usage-gaps.md`；工具计数 `run_shell 55 / read_file 37 / edit_file 28 / read_dir 3 / search_files 1 / write_file 1` |
| candidate | `passed=false` | `timeout` | 报告 `turns=0`；原始日志 113 次 `model_call`（全部 `ok`） | 1,200,000ms（20 分钟超时） | 报告无 usage（超时未写终止事件） | 29 次 `edit_file` + 1 次 `write_file`，全部在 `allowPaths` 内；工具计数 `run_shell 40 / read_file 35 / edit_file 29 / search_files 7 / read_dir 1 / write_file 1` |

### 3.1 baseline 轨迹

- 126 次 `model_call` 全部成功，无 >60s 的慢调用；模型仍能推进到收尾输出，最后一条 assistant 消息自述已完成修改并声称“未修改测试或范围外文件”，但实际报告捕获到越界修改：`docs/iteration/2026-12-07-usage-gaps.md`（1 次 `edit_file` + 1 次 `write_file`）。
- 这是 `usage-gaps` 第三轮有效 FAIL（12-30：49 turns 只读未改；12-31：160 turns `max_turns` 且越界改 `src/cli/args.ts`；本轮：126 turns 越界改文档文件）。失败仍稳定，且越界目标漂移；本轮形态说明通用提示候选的“范围约束”尚未在 baseline 上改善。

### 3.2 candidate 轨迹

- 原始事件日志时间 00:15:17～00:32:07，共 113 次 `model_call` 全部成功；工具调用 113 次，编辑仅落在 `src/types.ts`（1）、`src/model/usage.ts`（2 次 edit + 1 次 write）、`src/model/adapter.ts`（1）、`src/model/openai.ts`（19）、`src/model/kit.ts`（6），均在 `usage-gaps` 的 `allowPaths` 内。
- 尾部再次遭遇限速：第 111、112 次 `model_call` 分别耗时 300,048ms 与 300,617ms；00:32:07 之后的下一轮请求等待约 190 秒仍未返回，在 00:35:17 被 20 分钟超时中止。最后一条 assistant 文本停在“wire up the call sites (gaps 3)”，说明代码修改尚未收尾。
- 报告 `turns=0` 是超时记账：`src/eval/runner.ts` 的 timeout 分支固定返回 `turns: 0` 且不判分部分状态；不能据此认为模型没有执行。

## 4. 决策

1. **不合并候选默认 `SYSTEM_PROMPT`**：candidate 未完成、无有效 PASS；baseline 也仍 FAIL，A/B 未形成可采纳的对比结果。
2. **不更新 2026-12-30 4/6 全量基线**：本轮只跑 `usage-gaps` 单例，且无候选有效结果。
3. **AU-151 保持 `open`（p1）**：守夜已完成并退出，不再继续后台等待；待端点重新满足“间隔 2s 双探针均 HTTP 200 且 <15s，+30s 确认仍健康”后重跑 A/B。考虑候选在限速前已完成 113 次调用但未收尾，重跑时可提高 `caseTimeoutMs`（例如 1,800,000ms）或先单跑 candidate 臂确认是否能完成，再决定是否做双臂正式对比。

## 5. 产物与证据

- 守夜记录：`.auriga/au151-ab/watch.log`（cycle 127 仍 `p1=200 / p2=429`；cycle 128 双 200；00:05:24 启动；00:35:17 完成）、`.auriga/au151-ab/watcher-exit.json`（`status=completed`、`returncode=0`）。
- 汇总：`.auriga/au151-ab/results/last-real-compare.json`。
- baseline：`.auriga/au151-ab/results/real-usage-gaps-1798733125108-baseline.json`；事件日志 `.auriga/au151-ab/results/real-usage-gaps-1798733125108-baseline-logs/auriga-eval-usage-gaps-Da1K3P.jsonl`。
- candidate：`.auriga/au151-ab/results/real-usage-gaps-1798733125108-candidate.json`；事件日志 `.auriga/au151-ab/results/real-usage-gaps-1798733125108-candidate-logs/auriga-eval-usage-gaps-D7DRZp.jsonl`。
- 运行日志：`.auriga/au151-ab/real-ab-run.log`；候选补丁：`.auriga/au151-ab/cand.patch`（未应用）。
- 前序记录：`docs/iteration/2026-12-31-real-eval-recheck.md`（§7.4 候选提示、§8 A/B 脚本说明）。

## 6. 本轮校验

- 文档改动：`git diff --check` 通过。
- 代码基线：本轮未改源码/测试；验证门 `npm test` 在 HEAD `040a825` 为 **137 文件 / 1481 passed / 3 skipped（1484 项）** 全绿（文档更新时补充运行）。

## 7. 2027-01-02 candidate-only 补跑（收口）

2027-01-02 00:00 CST 日额度刷新后，双探针确认健康，单独补跑 candidate 臂 30 分钟超时上限：116 turns / 478,484ms / 8,717,888 tokens 正常 `completed`，全部编辑在 `allowPaths` 内，但隐藏测试 `tests/kit-adapter.test.ts` 14/15 失败——失败行为 `ModelKitAdapter.report()` 失败行设置 `degraded: true`，与目标明确要求 `degraded stays false` 冲突。候选提示因此被拒绝，不合并；AU-151 关闭为 `done`。详情见 `docs/iteration/2027-01-02-au151-candidate-only.md`。
