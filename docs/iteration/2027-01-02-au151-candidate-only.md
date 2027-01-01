# 2027-01-02 AU-151 后续：candidate-only 补跑与候选提示拒绝

> 状态：已完成（AU-151 关闭；候选默认提示不合并）
> 最后核对：2027-01-02
> 事实源：本文档 + `.auriga/au151-ab/results/real-usage-gaps-1798819261694-*` + `.auriga/au151-ab/candidate-only-run.log`

## 1. 背景与执行条件

- 2027-01-01 00:05～00:35 的正式 A/B 中，baseline 126 turns 但越界改 `docs/iteration/2026-12-07-usage-gaps.md` 判 FAIL；candidate 20 分钟 timeout（同一额度窗口内 baseline + candidate 共用约 20.3M tokens 后进入限速模式）。详见 `docs/iteration/2027-01-01-au151-ab-real-result.md`。
- 2027-01-01 23:54 CST 探针仍为 `p1=200 / p2=429`；等到 2027-01-02 00:00 CST 双探针恢复 `p1=(200, 0.71s) / p2=(200, 0.59s)`，+30 秒复核仍双 200 后，改为单独补跑 candidate 臂（避免同日双臂再次撞额度）。
- 为支持单臂补跑，本地 gitignored 脚本 `.auriga/au151-ab/prompt-ab.mjs` 临时增加第 6 个参数 `arms`（默认 `both`，可传 `candidate`），单臂结果另写 `last-real-candidate.json`，不覆盖 2027-01-01 的双臂汇总。
- 执行命令：`node .auriga/au151-ab/prompt-ab.mjs real usage-gaps 1800000 1 candidate`；`caseTimeoutMs=1800000`（30 分钟）、`retries=1`、`runs=1`、模型 `agnes-flash`、`backend=sandbox`、`sandboxLoopback=true`、`sandboxReadIsolation=true`、`maxTurns=160`；同 `040a825` 的 `dist/cli.js`，未改仓库源码、测试、`evals/` 或 `dist/`。

## 2. 结果

| 项 | 结果 |
|---|---|
| 报告 | `.auriga/au151-ab/results/real-usage-gaps-1798819261694-candidate.json` |
| 终止原因 | `completed`（**不是 timeout**，attempts=1，turns=116） |
| 判分 | `passed=false`，`reason="hidden test failed: tests/kit-adapter.test.ts"` |
| 墙钟耗时 | 478,484ms（约 7.98 分钟） |
| usage | prompt 8,693,242 / completion 24,646 / total 8,717,888 / cacheRead 8,559,360 |
| 工具调用 | 115 次：`run_shell 37 / read_file 27 / edit_file 45 / search_files 3 / read_dir 2 / write_file 1`；1 次 `tool_error` |
| 修改范围 | 45 次 `edit_file` + 1 次 `write_file`，全部在 `allowPaths` 内（`src/types.ts` 2、`src/model/openai.ts` 9、`src/model/adapter.ts` 6、`src/model/kit.ts` 11、`src/analysis/model-proposal.ts` 5、`src/memory/dream.ts` 5、`src/cli.ts` 4、`src/cli/eval.ts` 3、`src/model/usage.ts` 1 次 write） |

### 2.1 隐藏测试失败点

- 隐藏测试 `tests/kit-adapter.test.ts` **14/15 通过，1 项失败**：
  - 用例：`ModelKitAdapter > reports a failed call with the real HTTP status (G1)`
  - 失败位置：`tests/kit-adapter.test.ts:227`，`expect(body.degraded).toBe(false)` 实际收到 `true`。
  - 原因：candidate 在 `ModelKitAdapter.report()` 的失败行上主动设置了 `degraded: true`；其收尾摘要也自述“sets `degraded: true` on failure rows”。
  - 与目标冲突：`evals/real/usage-gaps/case.json` 的目标明确写明“when cache tokens are present, also set cached=true on the report input; degraded stays false”，模型没有遵守这条已给出的字段约束。
- 其余行为（cache/reasoning 解析、失败状态分类、feature 传递、4xx/5xx/499/0 状态字段等）通过了 14 项隐藏测试；说明 candidate 已把工作收尾到可判分状态，但最终实现不符合契约。

## 3. 额度观察

- 2027-01-01 同日双臂：baseline（126 次 `model_call` / 11,564,311 tokens）+ candidate 片段（113 次成功 `model_call` / 8,793,919 tokens，含尾部限速等待）合计约 20.36M tokens、239 次成功模型调用，随后 429 进入“每 5 分钟 1 次”模式并导致 20 分钟超时。
- 2027-01-02 单独 candidate：116 次 `model_call` / 8,717,888 tokens 在约 8 分钟内完整走完，没有触发限速。
- 结论：免费档日额度未公开精确数字，但实际使用上**单日不宜同时跑 baseline + candidate 全量 A/B**；单臂约 8.7M tokens 可稳定跑完，双臂约 20M tokens 会撞限速。后续若重试 A/B，应拆日或先单跑 candidate。

## 4. 决策与后续

1. **拒绝候选默认 `SYSTEM_PROMPT`**：candidate 虽完成且不越界，但隐藏测试 14/15 失败，未 PASS；不合并提示、不刷新 2026-12-30 4/6 基线。
2. **AU-151 关闭为 `done`**：A/B 调查结束，结论为“候选提示未改善到 PASS，拒绝合并”；后续若重启提示实验，需要重新立项（不能沿用当前候选）。
3. **AU-160 已落地**（commit `c7b8d9b`）：针对本次暴露的日额度 429，将其分类为 `quota_exhausted` 快速失败并允许 fallback；详见 `docs/iteration/2027-01-02-au-160-daily-quota-fast-fail.md`。

## 5. 产物与证据

- 汇总：`.auriga/au151-ab/results/last-real-candidate.json`。
- 报告：`.auriga/au151-ab/results/real-usage-gaps-1798819261694-candidate.json`。
- 事件日志：`.auriga/au151-ab/results/real-usage-gaps-1798819261694-candidate-logs/auriga-eval-usage-gaps-uQy7DT.jsonl`。
- 运行日志：`.auriga/au151-ab/candidate-only-run.log`。
- 2027-01-01 双臂记录：`docs/iteration/2027-01-01-au151-ab-real-result.md`。
