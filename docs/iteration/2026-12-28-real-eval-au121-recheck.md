# 2026-12-28 Real Eval 单例复跑：credential-paths / usage-gaps

## 背景

AU-121 补齐 `usage-gaps` 的 `cached=true` goal 合同后，两个失败单例因免费端点长请求延迟与 429 限速未完成复验。2026-12-28 端点探测恢复（最小请求 HTTP 200，656ms），按原计划用 0.9.0 构建与直连 `agnes-3.0-flash` 重跑两个单例，确认 AU-121 修复与隐藏测试表现。

## 运行设置

- 命令（两个单例分别执行）：`node dist/cli.js --eval .auriga/single-real-eval/<case> --eval-repo . --backend sandbox --sandbox-loopback --eval-timeout 600000 --model-config ~/.auriga/model.agnes-cn.json --eval-out .auriga/real-eval-au121-<case>-20261228.json`
- 单例目录由 `evals/real/<case>/case.json` 复制而来，评测代码与隐藏测试未改动。
- `credential-paths`：默认 50 轮上限，timeoutSec 180s；`usage-gaps`：case 内 `maxTurns: 80`。

## 结果

| case | 结果 | turns | 耗时 | tokens | 隐藏测试 / 终止 |
|---|---|---:|---:|---:|---|
| `credential-paths` | FAIL | 32 | 186,248ms | 681,200（prompt 672,884 / completion 8,316 / cache 638,208） | `tests/tool-path.test.ts` 1/6 失败：`.git/config` 的 `credentialPathReason` 返回 null |
| `usage-gaps` | FAIL | 80 | 268,340ms | 4,198,138（prompt 4,186,925 / completion 11,213 / cache 4,115,456） | `max_turns` 终止；`tests/kit-adapter.test.ts` 4/15 失败：失败调用 report 为 null（2 项）、cache_read_tokens 0、feature 为 `chat` 而非 `dream` |

合计：112 turns / 454,588ms / 4,879,338 tokens。

## 分析

### credential-paths

- 模型这轮完整跑完 32 轮并提交了三个允许文件中的改动，不再出现之前的空响应/超时。
- 失败点集中在 `src/tools/path.ts`：模型按 `basename` 判断 `.git`，只拦住路径名恰为 `.git` 的路径，`.git/config` 仍返回 null；`.ssh` / `.aws` 也采用同样 basename 写法，只有 `id_*` 与 `.aws/credentials` 等特例通过。
- 这是实现层面的目录后代匹配缺失（goal 已明确要求 `.git` / `.ssh` / `.aws` 等凭据载体），不是端点或回合上限问题；后续若复跑仍可能复现，可考虑在 goal 中把目录类载体写成“`.git` 及其下文件”以消除歧义。
- 该单例从 AU-120 的 3 turns 空响应恢复为完整 32 turns，说明端点稳定性已恢复。

### usage-gaps

- 本轮没有在 80 轮内完成：第 80 轮仍在修改 `src/model/openai.ts` 的 deadline/abort 错误处理，其改动导致现有 `tests/openai-timeout.test.ts` 3 项断言失败，trace 显示模型正在围绕 `AbortSignal.timeout` / `reason` 调试，最终被 `max_turns` 截断。
- 隐藏测试 11/15 通过，失败项为失败调用 usage report（null）、cache/reasoning tokens 转发与 `feature` 标签；这些属于模型尚未完成的实现，不是上一轮已定位的 `cached=true` goal 合同。
- 结论：`usage-gaps` 的 AU-121 `cached=true` 合同仍未在真实模型运行中获得通过验证；80 轮预算在本次轨迹中不足，且模型在修改 `openai.ts` 时引入了既有测试回归。

## 结论与后续

- 最新可信全量基线仍为 AU-120 的 **4/6 PASS**；本轮两个单例均为 FAIL，不宣称新全量通过率。
- 端点额度已恢复（HTTP 200），不再是阻塞项；免费档额度是否足够后续长跑仍需逐次观察。
- 后续候选：
  1. 将 `usage-gaps` 的 `maxTurns` 从 80 提到 120（或先优化 eval prompt/任务拆分）后再跑单例，核对 `cached=true` 与隐藏测试是否通过；
  2. `credential-paths` 若继续失败，评估是否在 goal 中明确目录载体的后代路径合同后再复验；
  3. 在两者单例通过前，不重跑全量六例刷基线，避免消耗额度放大噪声。

## 相关文件

- `evals/real/credential-paths/case.json`、`evals/real/usage-gaps/case.json`
- `src/tools/path.ts`（hidden test 目标）、`tests/kit-adapter.test.ts`（hidden test 目标）
- `docs/iteration/2026-12-27-au-121.md`、`docs/iteration/2026-12-27-au-120.md`