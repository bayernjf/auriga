# 2026-12-25 eval 超时显式覆盖（`--eval-timeout`）

## 1. 问题

`--eval-timeout <ms>` 的帮助文字是「Per-case wall-clock cap」，但 runner 取值优先级为：

```ts
const timeoutMs = c.timeoutMs ?? r.caseTimeoutMs;
```

`evals/real/*/case.json` 自带 `timeoutSec: 180` 并转成 `c.timeoutMs`，因此 CLI 显式传入的 `--eval-timeout` 无法覆盖真实用例的 180 秒上限：既不能把它调小作为严格 cap，也不能在模型延迟时把它放宽。v0.8.0 真实 eval 复测中 5/6 超时，这个问题会直接影响后续复测。

## 2. 实现

- `src/eval/runner.ts`：`EvalSuiteOptions` / `CaseRunner` 新增 `caseTimeoutOverrideMs`；单例超时改为 `caseTimeoutOverrideMs ?? c.timeoutMs ?? caseTimeoutMs`。
- `src/cli/eval.ts`：`EvalCommandOptions` 透传 `caseTimeoutOverrideMs` 给 `runEvalSet`。
- `src/cli.ts`：`--eval` 与 `--improve` 仅在显式传入 `--eval-timeout` 时传递 `caseTimeoutOverrideMs`；`--improve` 的 worst-case 预算估算也使用显式覆盖值。
- `src/cli/regression.ts`：同样在显式传入时透传覆盖值。
- 不传 `--eval-timeout` 时行为保持原样：真实用例使用自己的 `timeoutSec`，其他用例默认 600000ms；`--eval-timeout` 现在在显式传入时覆盖所有用例的自带超时。
- 帮助文本同步为「overrides case.json timeout when set」。

用法：

```bash
# 放宽真实用例的 180 秒上限
node dist/cli.js --eval evals/real --eval-repo . --eval-timeout 600000 \
  --eval-retries 1 --model-config ~/.auriga/model.agnes-cn.json

# 或收紧为 60 秒快速失败
node dist/cli.js --eval evals/real --eval-repo . --eval-timeout 60000
```

## 3. 测试与验证

- `tests/eval-runner-control.test.ts` 新增 2 项：
  - 未提供 override 时仍使用用例自带 `timeoutMs`；
  - 提供 `caseTimeoutOverrideMs` 时覆盖更长的用例自带超时（20ms 超时路径）。
- 验证门：`npm run typecheck` 通过；`npm test` **125 文件 / 1215 项**全通过；`npm run build` 通过；`git diff --check` 通过。

## 4. 限制与后续

- 本次未重跑真实模型 eval（模型上游仍不稳定）；后续复测时可以结合 `--eval-timeout` 放宽单例上限。
- `evalRunSettings` 的 `timeoutMs` 仍记录 `--eval-timeout` 的值（未传时为默认 600000），不能单独反映真实用例自带的 180 秒；后续如需严格审计可以再补字段。
