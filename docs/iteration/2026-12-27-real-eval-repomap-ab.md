# 2026-12-27 真实 eval（直连 agnes-cn）与 repo-map 多任务 A/B

本轮用直连模型配置 `~/.auriga/model.agnes-cn.json`（`https://api.agnes-ai.cn/v1`，`agnes-3.0-flash`，未记录密钥）在 `dev`（AU-116 后）重跑 `evals/real` 六例，并补做 repo-map 两任务真实 A/B。**结论先说**：`evals/real` 从 0.8.0 的 0/6 提升到 **3/6（passRate 0.5）**，但三例失败与一例 PASS 都有环境/限流因素需要单独标注；repo-map A/B 首轮 2 任务没有观察到收益（带 map 多 1 轮、token +33.5%），样本小，不能外推。

## 1. 真实 eval 六例

命令（完整报告 `.auriga/real-eval-20261227.json`，未提交、已被 gitignore）：

```bash
node dist/cli.js --eval evals/real --eval-repo . --eval-timeout 600000 \
  --model-config "$HOME/.auriga/model.agnes-cn.json" \
  --eval-out .auriga/real-eval-20261227.json
```

报告汇总：`passRate: 0.5`（3/6），`totalTurns: 94`，`totalElapsedMs: 1430422`（约 23.8 分钟），`totalUsage: {promptTokens: 2978925, completionTokens: 26355, totalTokens: 3005280, cacheReadTokens: 2818560}`。settings：`maxTurns: 50`、`dangerLevel: 3`、`retries: 0`、`runs: 1`、`timeoutMs: 600000`、`backend: "sandbox"`、`sandboxReadIsolation: true`。

| 用例 | 结果 | reason | report turns | elapsed | tokens | 归因/备注 |
|---|---|---|---:|---:|---:|---|
| `credential-paths` | FAIL | `changed paths outside allowPaths: cred-check.mts` | 34 | 501,551ms | 768,541 | 改了允许的三个源文件，但在工作区留下自建验证文件 `cred-check.mts`，触发 allowPaths 越界检查（34 轮、33 次工具调用） |
| `package-model-kit` | PASS | `completed` | 13 | 16,845ms | 322,943 | 改动 package.json / package-lock，隐藏测试通过 |
| `usage-drain` | FAIL | `timeout` | 0（无 termination） | 600,000ms | — | 日志有 45 个 assistant、45 次 model_call、44 次 tool_settled；agent 在 `run_shell` 里跑 `npm test` 时遇到 127.0.0.1 端口绑定 EPERM（工作区沙箱禁 loopback），把 12 个测试失败归为环境问题，600 秒超时 |
| `usage-gaps` | FAIL | `no changes in the workspace; hidden test tests/kit-adapter.test.ts still fails` | 20 | 54,922ms | 451,590 | 第 21 次 model_call 返回 429 免费用户速率限制（request id `20261226194339927238915OsR62EQL`，约 122.7 KB/43 messages）；尚无任何编辑，隐藏测试 4 项失败 |
| `usage-swallow` | PASS | `error` | 0（无 termination） | 138,716ms | 797,104 | 日志有 26 个 assistant、26 次 tool_intent、25 次 tool_settled、1 次 edit_file；CLI 清理合成 HOME 时 Node 进程因 `ENOTEMPTY`（`node-compile-cache` rmdir）退出 1，但后续隐藏测试通过，故 result 为 passed=true + reason=error |
| `zip-bomb-bound` | PASS | `completed` | 27 | 118,388ms | 665,102 | 改动 zip 上限并过隐藏测试 |

逐例日志在 `.auriga/eval-logs/auriga-eval-*.jsonl`（本轮新增六个）。

### 1.1 三个失败与一个异常 PASS 的定性

1. **`credential-paths` 是判分规则真失败**：用例 goal 明确只改三个允许源文件，agent 留下临时验证脚本 `cred-check.mts`，`allowPaths` 拒绝成立；不是隐藏测试判错。是否放宽用例允许临时文件属于用例设计决策，本轮不擅自改尺子。
2. **`usage-drain` 受环境与预算共同影响**：agent 确实在推进实现并做了 7 次 edit_file，但工作区沙箱（`--eval` 默认 `sandbox + sandboxReadIsolation`）的 `run_shell` 拒绝 loopback 绑定，导致仓库自带 `npm test` 出现 12 个环境型失败；agent 花大量轮次确认这些失败与自身改动无关，600 秒超时。这是一个可评估的 harness 改进点（eval 下 `run_shell` 是否允许 loopback，与隐藏测试 `allowLoopbackNetwork` 对齐），尚未改代码。
3. **`usage-gaps` 是免费额度 429 限流**：同一轮全量后单独重试一次，仍在第 20 轮、约 50.8 万 token 后命中 429（request id `20261226195233859190081ZWaGbCmR`，约 127.1 KB/44 messages）。说明不是随机网络抖动，而是当前免费账号的 token/速率额度在连续长上下文调用下触顶；需等待额度/换端点/限流退避重试后再评能力。
4. **`usage-swallow` 的 PASS 有可信度但结果口径不干净**：隐藏测试确实通过，说明代码修复成立；但 CLI 因合成 HOME 清理竞态（Node compile-cache `ENOTEMPTY`）崩溃退出，`reason=error`。本轮已用 AU-117 将清理改为 best-effort + 重试；修复后单例重试 `usage-swallow` 仍 `passed=true`，但这次是第 20 轮遇 429 以 `reason=error` 结束（未再出现 `ENOTEMPTY`），即该次重试没有复现原崩溃，不能单独证明回归消失，靠 AU-117 单测覆盖清理失败路径。

### 1.2 单例重试记录（AU-117 修复后）

| 用例 | 结果 | reason | turns | elapsed | tokens | 备注 |
|---|---|---|---:|---:|---:|---|
| `usage-gaps` | FAIL | hidden test 4 项失败 | 20 | 55,472ms | 507,640 | 再次 429（约 127.1 KB/44 messages） |
| `usage-swallow` | PASS | `error` | 20 | 58,739ms | 595,365 | 隐藏测试通过；第 20 轮 429（约 118.0 KB/43 messages），无 `ENOTEMPTY` |

报告文件：`.auriga/real-eval-retry-usage-gaps-20261227.json`、`.auriga/real-eval-retry-usage-swallow-20261227.json`。

### 1.3 端点状态

- `apihub.agnes-ai.com` 仍 6 秒超时（AU-116 时重探 http=000），本轮未恢复。
- `api.agnes-ai.cn` 直连配置可用，但免费账号有 429 速率限制（长上下文约 20 轮触发）。
- `typescript-language-server` 宿主仍未安装，LSP 真实 A/B 仍缺前置。

## 2. repo-map 多任务真实 A/B

设计：在 auriga 自身仓库上跑 2 个只读符号定位任务，同一模型/仓库/D0/最多 8 轮，每个任务各跑无 `--repo-map` 与带 `--repo-map` 一次，记录正确性、turns、工具调用与 token。脚本与日志：`.auriga/repomap-ab-20261227/`。

任务：

1. `repo-map-symbols`：定位 `RepositoryMap` 的 `index` 与 `render` 定义，只回文件路径和符号名。
2. `hidden-eval-symbols`：定位 `runHiddenTest` 与 `exportRepoSnapshot` 定义，只回文件路径和符号名。

| 任务 | 配置 | 正确 | turns（assistant） | model_call | 工具调用 | prompt tokens | completion | cache read | total tokens |
|---|---|---|---:|---:|---|---:|---:|---:|---:|
| `repo-map-symbols` | 无 map | 是 | 3 | 3 | `search_files` ×2 | 46,321 | 139 | 29,952 | 46,460 |
| `repo-map-symbols` | 有 map | 是 | 4 | 4 | `search_files` ×2 + `read_file` ×1 | 77,027 | 154 | 59,392 | 77,181 |
| `hidden-eval-symbols` | 无 map | 是 | 3 | 3 | `search_files` ×2 | 50,295 | 108 | 39,424 | 50,403 |
| `hidden-eval-symbols` | 有 map | 是 | 3 | 3 | `search_files` ×2 | 52,019 | 119 | 41,856 | 52,138 |
| **合计** | 无 map | 2/2 | **6** | 6 | 4 次搜索 | 96,616 | 247 | 69,376 | **96,863** |
| **合计** | 有 map | 2/2 | **7** | 7 | 4 次搜索 + 1 次读文件 | 129,046 | 273 | 101,248 | **129,319** |

结论：**这 2 个任务上没有观察到 repo-map 收益**；两侧都先做了两次 `search_files`，带 map 的任务一侧多读一次文件，合计 turns +1、token +32,456（+33.5%）。这与 AU-85 的单次冒烟（无 map 3 轮 → 有 map 2 轮）方向相反，说明当时的单次样本不稳定。当前证据不支持默认开启 `--repo-map`；如需评估价值，需要更多任务、每任务多次采样，并检查 map 是否实际被模型利用。不能据此宣称 repo-map 无用（样本仅 2 任务 × 1 次）。

## 3. 后续建议（未开工）

1. 评估 eval 下 `run_shell` 允许 loopback（与隐藏测试 `allowLoopbackNetwork` 对齐），减少 `usage-drain` 这类仓库自测的 EPERM 干扰。
2. 为模型调用增加 429 限流退避重试/等待提示，或在免费额度场景下控制单次 eval 轮数/上下文，然后重跑 `usage-gaps`、`credential-paths`、`usage-drain`。
3. 若要继续 repo-map 评估，扩大任务数与重复次数，并对比「map 是否实际进入上下文、是否减少搜索」。
4. 安装 `typescript-language-server` 后补 LSP 真实 A/B（需要网络安装，尚未做）。
5. AU-93～AU-117 均在 `[Unreleased]`，下一版本号与是否补发 npm `0.5.0` 仍待 owner 拍板；未授权不做 PR/合并/发布。