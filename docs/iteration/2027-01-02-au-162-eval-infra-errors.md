# 2027-01-02 AU-162 eval 基础设施错误独立标记

> 状态：done（commit `ad2f895`）
> 最后核对：2027-01-02
> 事实源：本文档 + `src/eval/runner.ts` + `src/cli/eval.ts` + `tests/eval-runner-control.test.ts` + `tests/cli-eval.test.ts`

## 1. 背景

- `EvalSample.reason` 同时承担两种含义：检查失败的原因，以及通过时的运行终止原因。2026-12-31 对 `usage-swallow` 的复验就出现了 `passed: true` + `reason: "error"`：隐藏测试已经通过，但收尾第 14 次模型调用撞上游 HTTP 500，报告无法直接看出这是一次基础设施错误而不是干净通过。
- 反之，若基础设施错误导致检查失败，`reason` 被检查自己的失败原因覆盖，也看不出 run 本身在模型调用处报错。
- 期望：把「检查结论」与「运行如何结束、是否基础设施错误」分开记录并持久化到报告，同时不改变既有 `passed` / `passRate` 判定口径和旧报告的兼容性。

## 2. 实现

- `src/eval/runner.ts`：
  - `EvalSample` / `EvalResult` 新增 `terminationReason?: TerminationReason` 与 `infraError?: boolean`。
  - 新增 `isInfrastructureError(term)`：仅当 `term.reason === "error"` 时判断；`isRetryableError`、日额度耗尽措辞、`model request failed: <3位状态码>`（含 4xx/429/5xx）、模型超时、流中断、fallback 全失败、以及子进程无 termination / 日志不可读的合成错误返回 true；`tool not allowed`、hook 阻断 prompt、`max_turns` 等任务结果返回 false。
  - `sampleCase` 记录 `terminationReason: run.term.reason`，命中时写 `infraError: true`；`reason` 语义保持原样（检查失败且有自定义 reason 时用检查 reason，否则用终止原因）。
  - `aggregateSamples` 在结果上汇总 `infraError: true`（任一样本命中）与 `terminationReason`；通过但含基础设施错误时，聚合结果展示该错误样本的 `reason`/`lastOutput`。
  - `EvalSummary.infraErrors`：按样本计数（非按用例），仅大于 0 时出现。
- `src/cli/eval.ts`：
  - `formatEvalReport` 输出 `terminationReason`、`infraError`、顶层 `infraErrors`；`parseEvalReport` / `loadEvalReport` 校验并还原这些字段（非法 `terminationReason`、非布尔 `infraError`、`infraErrors` 非负整数均按位置报错）。
  - `CaseSide` 携带 `infraError`；对比状态加分注 `[infra error]`（如 `PASS→PASS [infra error]`）；进度行在命中时追加 `(infra error)`。
- 未改：`passed` / `passRate` 判定与退出码口径（检查通过仍 exit 0，但报告可见基础设施错误）；`--eval-retries` 的重试策略不变（AU-160 已排除日额度耗尽）。

## 3. 测试与验证

- `tests/eval-runner-control.test.ts`：覆盖 `isInfrastructureError` 的正反例（HTTP 500、429 日额度、超时、无 termination、日志不可读为 true；tool not allowed、hook 阻断、max_turns、completed 为 false）；覆盖「检查通过但 run 报 500」记录 `passed:true` + `terminationReason:error` + `infraError:true` + `summary.infraErrors:1`；任务失败不带 infra 标记；3 次采样中 1 次命中时聚合结果带 `infraError` 且 `infraErrors:1`。
- `tests/cli-eval.test.ts`：报告写入并往返 `terminationReason` / `infraError` / `infraErrors`；非法字段给出定位错误；对比输出标记 `[infra error]`。
- 验证门：`npm run typecheck` 通过；`npm test` **137 文件 / 1492 passed / 3 skipped（1495 项）** 全绿；`npm run build` 通过。

## 4. 限制

- 基础设施错误目前不改变 `passed` 与 `passRate`；消费方需读取 `infraError` / `infraErrors` 自行决定是否剔除该样本。若后续需要「基础设施错误不计入分母」的严格统计口径，可作为独立后续改动。
- 分类基于 termination 文本；新模型适配器若产生未覆盖的错误文案，需在 `INFRA_ERROR_TEXT` 或 `isRetryableError` 中补充。
