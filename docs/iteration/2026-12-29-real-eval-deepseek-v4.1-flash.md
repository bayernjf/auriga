# 2026-12-29 deepseek-v4.1-flash 接入 model-hub 与 real eval 新基线

## 背景

- `credential-paths` / `usage-gaps` 两例的 goal 合同已于 2026-12-28 澄清并提交。
- 本轮将 StepFun 的 `deepseek-v4.1-flash` 纳入 model-hub 管理，并让 Auriga 通过 model-hub 别名调用；随后用该模型重跑 `usage-gaps` 单例与完整 `evals/real` 六例。

## model-hub 与 Auriga 配置

- model-hub 新增 provider `StepFun`（`https://api.stepfun.com/v1`，`openai-compatible`，`payg`，API Key 走 hub 加密存储）。
- 新增模型 `deepseek-v4.1-flash`（显示名 `DeepSeek V4.1 Flash`，text，已启用）；provider 连接测试成功（640ms），模型测试成功（377ms）。
- 分配给项目 `auriga`，alias `deepseek-v4.1-flash`，role `primary`；既有 `code`、`evolving`、`code-payg`、`agnes-flash` 分配保持不变；项目投影 revision 112。
- `~/.auriga/model.json` 的 `model` 从 `agnes-flash` 改为 `deepseek-v4.1-flash`，保持 `hubUrl=http://127.0.0.1:8791` 与 hub token，权限 `600`。
- 该配置保存在 model-hub 本地数据库与 `~/.auriga`，不进入仓库。

## 真实 eval 结果

运行设置：`--eval ... --eval-repo . --backend sandbox --sandbox-loopback --eval-timeout 1200000`；模型为 model-hub alias `deepseek-v4.1-flash`（`kind=hub`，`endpoint=http://127.0.0.1:8791`）；除 `usage-gaps` 用例级 `maxTurns=120` 外默认 50；单样本。

### usage-gaps 单例

`usage-gaps` 先用当前 goal 单例验证 **PASS**：120 turns / 662,212ms / 8,537,749 tokens（prompt 8,392,031 / completion 145,718 / cache read 8,110,336 / reasoning 124,354），`reason=max_turns`（隐藏测试全部通过）。报告：`.auriga/real-eval-20261229-usage-gaps-deepseek-20m.json`。

### 六例全量

| 用例 | 结果 | reason | turns | 耗时 | tokens |
|---|---|---|---:|---:|---:|
| credential-paths | PASS | completed | 26 | 222,505ms | 480,594 |
| package-model-kit | PASS | completed | 27 | 124,587ms | 424,230 |
| usage-drain | PASS | completed | 33 | 176,923ms | 713,245 |
| usage-gaps | PASS | max_turns | 120 | 1,076,955ms | 8,547,463 |
| usage-swallow | PASS | completed | 27 | 266,431ms | 670,599 |
| zip-bomb-bound | PASS | completed | 21 | 114,205ms | 393,478 |

总计：**6/6 PASS**，254 turns / 1,981,606ms（约 33 分钟）/ 11,229,609 tokens（prompt 10,917,419 / completion 312,190 / cache read 10,309,760 / reasoning 263,037）。报告：`.auriga/real-eval-20261229-all-deepseek.json`。

## 说明与后续

- 这是 `evals/real` 最新全量基线（优于 AU-120 的 `agnes-3.0-flash` 4/6）；历史基线继续保留在各自文档中。
- `usage-gaps` 隐藏测试全部通过，但触发了 120 轮上限（`reason=max_turns`），不是自然收敛；其余五例均为 `completed`。如需更严格的自然完成证据，可再提高该用例 `maxTurns` 后复验。
- 本轮没有修改 `evals/`、`src/` 或 `tests/` 下的受跟踪文件；仅更新文档记录。
- model-hub 未填写 `deepseek-v4.1-flash` 的定价，成本看板 `cost_micros` 为 0；需要成本核算时在 model-hub 补定价。

## 相关文件

- 新基线报告：`.auriga/real-eval-20261229-all-deepseek.json`
- 单例报告：`.auriga/real-eval-20261229-usage-gaps-deepseek-20m.json`
- 历史记录：`docs/iteration/2026-12-28-real-eval-goal-clarity.md`、`docs/iteration/2026-12-27-au-120.md`