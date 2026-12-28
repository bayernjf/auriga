# 2026-12-28 Real Eval goal 澄清与 PR #60 合并收口

## 背景

1. AU-125 的 PR #60（`dev → main`）在 owner 授权后合并，需要确认 main CI 并回填 handoff。
2. 2026-12-28 首轮单例复跑暴露出两个 real eval 用例的 goal 合同不够明确：
   - `credential-paths`：模型按 basename 匹配 `.git`，漏掉 `.git/config` 等目录后代；补充目录后代提示后仍因错误文本未包含 `dotenv` 而失败。
   - `usage-gaps`：80 轮上限不足，且 goal 未说明 provider 未返回 usage 时不应发送 usage report。

本轮补齐两例 goal 合同、把 `usage-gaps` 的 `maxTurns` 提到 120，并重新跑真实单例。

## 变更

- `evals/real/credential-paths/case.json`
  - goal 明确 credential directories 包含“任意位于 `.git/`、`.ssh/`、`.aws/` 之上或之下的路径”，给出 `.git/config`、`.ssh/config`、`.aws/credentials` 示例。
  - 明确 read error 必须包含具体 carrier reason，`.env` 需要包含 `dotenv`（示例 `refused credential carrier (dotenv credentials)`）。
- `evals/real/usage-gaps/case.json`
  - `maxTurns` 从 80 改为 120。
  - goal 补充：成功调用的 provider 响应缺少 usage 时跳过 usage report，而不是上报全零。
- `tests/eval-real.test.ts`
  - 断言 `usage-gaps` `maxTurns` 为 120。
  - 断言两个 goal 新增的合同文本。定向 `npx vitest run tests/eval-real.test.ts`：8 项通过。

## 真实单例结果

运行设置：`node dist/cli.js --eval .auriga/single-real-eval/<case> --eval-repo . --backend sandbox --sandbox-loopback --eval-timeout 600000 --model-config ~/.auriga/model.agnes-cn.json`；直连 `agnes-3.0-flash`（`https://api.agnes-ai.cn/v1`）。

### credential-paths

隐藏测试目标 `tests/tool-path.test.ts`（6 项）。

| 轮次 | goal | 结果 | turns | 耗时 | tokens | 隐藏测试 |
|---|---|---|---:|---:|---:|---|
| 首轮（2026-12-28 复跑） | 原始 | FAIL | 32 | 186,248ms | 681,200 | 1/6 失败：`.git/config` 返回 null（按 basename 匹配 `.git`） |
| goal 澄清 1 | 目录后代合同 | FAIL | 9 | 41,861ms | 161,237 | 1/6 失败：错误文本 `refused credential carrier (credential file: .env)` 未包含 `dotenv` |
| goal 澄清 2 | 目录后代 + `dotenv` 文本合同 | **PASS** | 29 | 126,055ms | 723,477 | 6/6 通过，`reason=completed` |

报告：`.auriga/real-eval-20261228-credential-paths-goal.json`（澄清 1）、`.auriga/real-eval-20261228-credential-paths-goal2.json`（澄清 2 PASS）。首轮报告见 `.auriga/real-eval-au121-credential-paths-20261228.json`。

### usage-gaps

隐藏测试目标 `tests/kit-adapter.test.ts`（15 项）。

| 轮次 | goal / maxTurns | 结果 | turns | 耗时 | tokens | 隐藏测试 / 终止 |
|---|---|---|---:|---:|---:|---|
| 首轮（2026-12-28 复跑） | 原 goal / 80 | FAIL | 80 | 268,340ms | 4,198,138 | `max_turns`；11/15（失败调用 report null ×2、cache_read_tokens=0、feature `chat`≠`dream`） |
| 120 轮第 1 次 | 原 goal（仅 `maxTurns=120`） | FAIL | 120 | 417,171ms | 12,975,725 | `max_turns`；14/15，仅 `skips the usage report when the provider reported no usage`（期望 usageCalls=0 实际 1） |
| 120 轮第 2 次 | 补 no-usage 合同 / 120 | 未完成 | ~33（日志 assistant 计数） | 600,000ms | — | `timeout`：端点单次请求延迟约 3 分钟，600s 上限触发，无最终判分 |

报告：`.auriga/real-eval-au121-usage-gaps-20261228.json`（首轮 80 轮）、`.auriga/real-eval-20261228-usage-gaps-120.json`（120 轮 14/15）、`.auriga/real-eval-20261228-usage-gaps-120-goal2.json`（timeout）。

## PR #60 合并与 main CI

- 合并前确认 PR #60 `MERGEABLE` / `CLEAN`，四项检查全 SUCCESS。
- 已执行 `gh pr merge 60 --merge`；合并后 `main` merge commit `98dd91a5e558bb85b0a458a0d0c07de8953cba85`。
- 本地 `main` fast-forward 到该提交，`git diff --quiet origin/main origin/dev` 为真（合并后内容一致），随后切回 `dev`。
- `main` push CI run `52220341795` 结论 success。
- PR：https://github.com/bayernjf/auriga/pull/60

## 结论与后续

- `credential-paths` 经过两次 goal 合同澄清后已在真实单例验证 **PASS**（6/6 隐藏测试，29 turns）。
- `usage-gaps` 的 `maxTurns=120` 与 no-usage 合同已锁定；120 轮运行达到隐藏测试 14/15，唯一失败已定位为 goal 未告知合同。补合同后的复验因端点长请求延迟在 600s 超时，暂未得出 PASS/FAIL 结论。
- 最新可信全量基线仍为 AU-120 的 **4/6 PASS**；不宣称新的全量通过率。
- 后续：待免费端点延迟恢复稳定后，用当前 goal 重跑 `usage-gaps`（120 轮）单例；若 PASS，再决定是否重跑 `evals/real` 六例刷新全量基线。端点长请求延迟属于外部环境波动，不是仓库代码阻塞。

## 验证门

- `npm run typecheck` 通过。
- `npm test`：**133 文件 / 1342 项（1339 passed / 3 skipped）** 全通过。
- `npm run build` 通过。

## 提交与 CI

- 提交 `83b5203`（`test(eval): clarify goals and raise usage cap`）与 `376c863`（`docs(eval): record goal clarity and PR 60 merge`）已推 `dev`。
- `dev` CI run `52223294932`（head `376c863`）：Node 22 / 24 两项 `verify` 均 success；当前无 open PR。

## 相关文件

- `evals/real/credential-paths/case.json`、`evals/real/usage-gaps/case.json`、`tests/eval-real.test.ts`
- `tests/tool-path.test.ts`、`tests/kit-adapter.test.ts`（隐藏测试目标）
- `docs/iteration/2026-12-28-real-eval-au121-recheck.md`、`docs/iteration/2026-12-28-au-125.md`