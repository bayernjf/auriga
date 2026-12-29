# 2026-12-30 agnes-flash real eval 全量基线（4/6）

## 背景

`0.10.0` 已完整发布（GitHub + npm）。本机 Auriga 当前默认模型为 model-hub 下发的 `agnes-flash`（provider `agnes`，上游 Agnes 中国站 `https://api.agnes-ai.cn/v1`，模型 `agnes-3.0-flash`）；StepFun 的 `deepseek-v4.1-flash` 仍受 402 quota_exceeded 影响。本轮用当前默认的 `agnes-flash` 重跑完整 `evals/real` 六例，刷新当前模型下的真实基线。

## 运行设置

命令：

```bash
node dist/cli.js --eval evals/real --eval-repo . \
  --backend sandbox --sandbox-loopback --eval-timeout 1200000 \
  --eval-out .auriga/real-eval-20261230-all-agnes.json
```

报告 `settings`：`model={kind:"hub", model:"agnes-flash", endpoint:"http://127.0.0.1:8791"}`（model-hub 别名解析到 Agnes 中国站 `agnes-3.0-flash`）、`maxTurns=50`（`usage-gaps` 用例级覆盖 160）、`dangerLevel=3`、`retries=0`、`runs=1`、`timeoutMs=1200000`、`backend=sandbox`、`sandboxLoopback=true`、`sandboxReadIsolation=true`。

## 六例结果

| 用例 | 结果 | reason | turns | 耗时 | tokens |
|---|---|---|---:|---:|---:|
| credential-paths | PASS | completed | 27 | 183,840ms | 661,628 |
| package-model-kit | PASS | completed | 16 | 52,574ms | 498,484 |
| usage-drain | PASS | completed | 22 | 69,076ms | 783,541 |
| usage-gaps | FAIL | no changes in the workspace; hidden test tests/kit-adapter.test.ts still fails | 49 | 164,154ms | 2,642,618 |
| usage-swallow | FAIL | hidden test failed: tests/cli-usage-report-failure.test.ts | 16 | 76,789ms | 487,202 |
| zip-bomb-bound | PASS | max_turns | 50 | 228,997ms | 1,596,692 |

汇总：**4/6 PASS（66.7%）**，180 turns / 775,430ms（约 12 分 55 秒）/ 6,670,165 tokens（prompt 6,625,801 / completion 44,364 / cache read 6,374,016）。

## 失败分析

- **usage-gaps**：`maxTurns=160` 未触顶，49 turns 后模型自然 `completed`，但整个运行只有 `read_file`×22、`search_files`×1、`run_shell`×24、`read_dir`×1，**没有任何写/改文件调用**，最终只输出实现设计说明；隐藏测试 `tests/kit-adapter.test.ts` 4/15 失败（G1 失败调用上报 http_status、transport 失败上报 status 0、G2/G3 cache/reasoning tokens 透传、feature label 使用调用方传入值）。这与 2026-12-29 `deepseek-v4.1-flash` 在同用例上的 PASS 形成差异，属于该模型在长任务上停在分析阶段未落地实现。
- **usage-swallow**：16 turns，修改了 `src/cli.ts`（typecheck/build 通过），但隐藏测试 2 项中 1 项失败——`keeps a 5xx as a transport failure, not a rejection`：实际 stderr 含 `usage report REJECTED ... HTTP 500`，期望是 `usage report failed`；即模型把所有非 2xx 归为 4xx 拒绝，未按 goal 只对 4xx 输出 `usage report REJECTED`、其他失败输出 `usage report failed`。
- **zip-bomb-bound**：隐藏测试全部通过，但 50 turns 触顶（`reason=max_turns`），与 2026-12-29 `deepseek-v4.1-flash` 的 21 turns `completed` 相比更慢；PASS 结果有效。

## 结论与限制

- 当前默认 `agnes-flash` 经 model-hub 的完整真实基线为 **4/6 PASS**；2026-12-27 AU-120 的 `agnes-3.0-flash` 直连基线同为 4/6，但失败用例不同（本轮 `credential-paths` 与 `package-model-kit` 通过，`usage-swallow` 失败）。
- 2026-12-29 `deepseek-v4.1-flash` 的 **6/6 PASS** 仍是目前最高全量基线；两轮是不同模型、不同端点的单次采样，不能据此做统计显著性判断，也不把 4/6 外推到 `agnes-3.0-flash` 以外的模型。
- 本轮未修改 `evals/`、`src/` 或 `tests/` 下受跟踪文件；只新增/更新文档与 handoff。
- 后续如 StepFun 配额恢复，可切回 `deepseek-v4.1-flash` 复跑对比；如继续使用 `agnes-flash`，可优先针对 `usage-gaps`、`usage-swallow` 单例复跑排查是否为单次波动。

## 相关文件

- 本次全量报告：`.auriga/real-eval-20261230-all-agnes.json`
- 失败用例日志：`.auriga/eval-logs/auriga-eval-usage-gaps-97LZRq.jsonl`、`.auriga/eval-logs/auriga-eval-usage-swallow-3teOxR.jsonl`
- 历史最高基线：`docs/iteration/2026-12-29-real-eval-deepseek-v4.1-flash.md`
- 历史 Agnes 基线：`docs/iteration/2026-12-27-au-120.md`