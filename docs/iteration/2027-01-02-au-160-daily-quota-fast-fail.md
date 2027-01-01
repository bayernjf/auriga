# 2027-01-02 AU-160 每日额度耗尽 429 快速失败与 fallback

> 状态：done（commit `c7b8d9b`）
> 最后核对：2027-01-02
> 事实源：本文档 + `src/model/resilience.ts` + `src/model/openai.ts` + `src/eval/runner.ts` + `tests/{model-resilience,eval-runner-control}.test.ts`

## 1. 背景

- 2027-01-01 AU-151 真实 A/B 中，Agnes 中国站免费档日额度耗尽后返回 HTTP 429，`Retry-After` 约 298 秒，正文为 `今日文本额度已用完，当前处于限速模式：每 5 分钟可请求 1 次，请于 HH:MM:SS 后重试。`。
- AU-155 为跨越正常的 5 分钟限速窗口，把 `Retry-After` 上限从 60s 提高到 10 分钟并保持 6 次尝试。这对普通的 5 分钟窗口是正确的，但对“今日额度已用完”这种当天不可恢复的 429 会每轮睡约 300 秒，把清晰的额度错误变成长时间挂起，最终在 eval 里表现为 20 分钟 timeout。
- 需要区分普通 429 限速与日额度耗尽 429：后者立即失败，但仍允许 fallback 链切换到其他模型；eval 的 `--eval-retries` 也不应把它当可重试基础设施错误重跑。

## 2. 实现

- `src/model/resilience.ts`：
  - `ModelFailureKind` 新增 `quota_exhausted`。
  - 导出 `isDailyQuotaExhaustedMessage()`：识别 429 正文中的日额度耗尽措辞，覆盖 Agnes 中文“今日文本额度已用完”与英文 `daily quota ... exhausted/used/reached`、`insufficient_quota`、`quota ... exhausted/exceeded`；普通 `rate limited` / `rate_limit_exceeded` 不会匹配。
  - `classifyModelFailure()` 对匹配的 429 返回 `{ kind: "quota_exhausted", status: 429, retryable: false, fallbackEligible: true }`。`retryable=false` 让 OpenAIAdapter 不再退避重试；`fallbackEligible=true` 让 `FallbackModelAdapter` 可以切下一个模型。
  - `maxAttemptsFor()` 对 `quota_exhausted` 返回 1。
  - 普通 429 仍为 `rate_limit`、`retryable=true`、6 次尝试；AU-155 的 `Retry-After` 最长 10 分钟语义不变。
- `src/model/openai.ts`：只更新 `shouldRetry()` 注释，行为由 `isRetryableFailure()` 自动生效。
- `src/eval/runner.ts`：`isRetryableError()` 先排除 `isDailyQuotaExhaustedMessage(term.lastOutput)`，使 `--eval-retries` 不重跑注定额度耗尽的用例。
- 未改：5xx 三次尝试/1.5 秒退避（AU-156）、普通 429 六次尝试与 `Retry-After` 等待（AU-155）、fallback 粘性机制。

## 3. 测试与验证

- `tests/model-resilience.test.ts` 21 → 24 项：
  - 日额度 429 分类为 `quota_exhausted`（`retryable:false` / `fallbackEligible:true`），`maxAttemptsFor=1`；`insufficient_quota` 同样识别；普通 429 仍为 `rate_limit`。
  - `FallbackModelAdapter` 在 primary 日额度耗尽时切到 backup（primary 调用 1 次，切模型审计 1 条）。
  - `OpenAIAdapter` 对日额度 429 只发 1 次请求，不等待 298s `Retry-After`，保留 `status=429` 与 `retryAfterMs=298000`。
- `tests/eval-runner-control.test.ts`：普通 429 仍可重试，日额度 429 不重试。
- 验证门：`npm run typecheck` 通过；`npm test` **137 文件 / 1484 passed / 3 skipped（1487 项）** 全绿；`npm run build` 通过。
- 过程记录：全量测试曾有一次 `tests/mcp.test.ts` 的 150ms stdio `initialize` 超时偶发失败；单独重跑 `tests/mcp.test.ts` 52/52 通过，随后全量重跑 137/137、1484 passed 通过，判定为既有时序抖动，与本改动无关。

## 4. 限制

- 这是基于错误正文的分类：若上游改变“今日文本额度已用完”的措辞，会回落到普通 `rate_limit` 的六次退避重试；新增措辞需更新 `isDailyQuotaExhaustedMessage()` 与测试。
- 日额度耗尽后不再单次等待下一个 5 分钟窗口；若未来需要“单请求等到下一窗口”的模式，需要另行提供开关。
- 无 fallback 时，调用方会立即收到带原始 429 状态与正文的 `ModelRequestError`；评测报告会更快得到明确的 quota 错误，而不是拖到 timeout。
