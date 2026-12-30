# 2026-12-31 agnes-flash real eval 单例复验（AU-150 阶段记录）

> 状态：active
> 最后核对：2026-12-31
> 事实源：本文档 + `.auriga/recheck-20261231/` 报告与 `.auriga/eval-logs/` 原始事件日志

## 1. 背景与前提核对

上一轮（2026-12-30）经 model-hub 当前默认模型 `agnes-flash`（Agnes 中国站 `agnes-3.0-flash`）跑 `evals/real` 全量为 **4/6 PASS**（`docs/iteration/2026-12-30-real-eval-agnes-flash.md`）：`usage-gaps` 49 turns 只读未改文件，`usage-swallow` 把 5xx 判为 REJECTED。本轮按建议先做 `usage-gaps`、`usage-swallow` 单例复跑，排除单次波动后再决定是否改 harness。

前提核对发现两点必须先澄清的事实：

1. **repo-map / LSP 默认开启不改变 `--eval` 基线**：v0.11.0 的 AU-144 / AU-145 只把默认开启应用在普通 CLI（`-p` / 交互）与 ACP；`src/cli/eval.ts` 的 `evalChildArgv()` 在未显式传 `--repo-map` / `--lsp` 时仍向 eval 子进程追加 `--no-repo-map` 与 `--no-lsp`。因此 2026-12-30 的 4/6 全量与当前 HEAD（`77cc0db`）在 eval 子进程配置上没有“默认开启前后”的差异，不需要为这一点重跑全量。
2. **本机缺少 `typescript-language-server`**：仓库 `node_modules/.bin` 与 `PATH` 中均未找到该可执行文件；即使显式传 `--lsp`，按 AU-145 设计也只会静默跳过诊断。

## 2. 复跑方法

- 基线代码：分支 `dev`，HEAD `77cc0db`；跑前执行 `npm run build` 与 `npm run typecheck` 通过。
- 不改受跟踪的 `evals/`：把两个用例的 `case.json` 原样复制到 gitignored 的 `.auriga/recheck-20261231/gaps-set/usage-gaps/` 与 `.auriga/recheck-20261231/swallow-set/usage-swallow/`，避免 `loadRealEvalSet` 扫描整个 `evals/real`。
- 与 2026-12-30 全量完全一致的运行参数，顺序执行（避免并发触发免费档 429）：

```bash
node dist/cli.js --eval .auriga/recheck-20261231/gaps-set --eval-repo . \
  --backend sandbox --sandbox-loopback --eval-timeout 1200000 \
  --eval-out .auriga/recheck-20261231/usage-gaps.json

node dist/cli.js --eval .auriga/recheck-20261231/swallow-set --eval-repo . \
  --backend sandbox --sandbox-loopback --eval-timeout 1200000 \
  --eval-out .auriga/recheck-20261231/usage-swallow.json
```

- 实际生效设置：`model={kind:"hub", model:"agnes-flash", endpoint:"http://127.0.0.1:8791"}`（默认读取 `~/.auriga/model.json`），全局 `maxTurns=50`（`usage-gaps` 用例覆盖 `160`），`dangerLevel=3`，`retries=0`，`runs=1`，`timeoutMs=1200000`，`backend=sandbox`，`sandboxLoopback=true`，`sandboxReadIsolation=true`，子进程 `--no-repo-map --no-lsp`。

## 3. 结果

| 用例 | 本轮状态 | 终止 / 判分原因 | turns / model_call | 耗时 | tokens | 与 12-30 对比 |
|---|---|---|---|---|---|---|
| `usage-gaps` | **FAIL（有效复跑）** | `term.reason=max_turns`；判分 `changed paths outside allowPaths: src/cli/args.ts`（范围检查短路，未跑隐藏测试） | 160 turns / 160 model_call（160 次全部 `ok:true`，平均约 3.5s，最大 63,332ms） | 562,270ms | total 20,057,554（prompt 20,040,814 / completion 16,740 / cacheReadTokens 19,764,992） | 12-30 为 49 turns `completed`、0 编辑；本轮开始实际编辑但越界 + 触顶。两次均 FAIL，但失败形态不同 |
| `usage-swallow` | **复跑无效（操作者中止，不计入模型基线）** | 无终止事件（上游额度耗尽进入限速后人工停止） | 仅 2 次 model_call 完成（第 1 次 1,247ms；第 2 次 301,358ms），第 3 次在途被中止 | 约 5.5 分钟（人工停止） | 第 1 轮 total 14,503（cacheRead 8,192） | 未测到模型完整执行，不能据此判 PASS 或 FAIL |

### 3.1 `usage-gaps` 轨迹细节

- 工具调用合计 160 次：`read_file` 61、`search_files` 51、`edit_file` 34、`read_dir` 8、`run_shell` 5、`update_plan` 1；`tool_error` 1 次（单轮发出多个工具调用，被运行器拒绝执行第 2 个）。
- 34 次 `edit_file` 分布在 9 个文件：`src/cli.ts` 11、`src/model/openai.ts` 7、`src/model/kit.ts` 6、`src/cli/args.ts` 5、`src/types.ts` / `src/model/usage.ts` / `src/cli/eval.ts` / `src/analysis/model-proposal.ts` / `src/memory/dream.ts` 各 1。
- 越界根因：模型自行增加 `--usage-feature` CLI 参数，5 次修改 `src/cli/args.ts`，而 `allowPaths` 不含该文件（goal 第 3 点要求的是 `ModelKitConfig.feature` 可配置，不要求新增 CLI flag）。最后一条 assistant 输出为 `"Wait, that's wrong — let me undo it and do it properly at the correct call sites.\n\n"`，说明 160 轮触顶时仍在撤销重做。
- **全程 0 次测试/类型检查命令**：5 次 `run_shell` 全是 `grep`/`sed`/`cat` 读取命令，没有任何 `vitest` / `tsc` / `npm test` / `npm run typecheck`，编辑后未做可执行验证并陷入反复改动。
- 沙箱读隔离生效：模型曾执行 `cd /Users/jiangfeng/000mycodes/auriga && grep ... handoff.md`，宿主仓库文件读取被 sandbox 拒绝（`grep: handoff.md: Operation not permitted`），未读到宿主工作区或 `evals/` 隐藏规格。

### 3.2 `usage-swallow` 复跑被上游配额打断的证据

- `usage-gaps` 在约 9.4 分钟内消耗约 2,006 万 prompt tokens（其中 1,976 万 cache read）后，`usage-swallow` 第 1 轮（1,247ms）正常返回，随后进入长等待。
- 直连上游探测（2026-12-30T17:02:51Z，即北京时间 2026-12-31 01:02:51）对 `https://api.agnes-ai.cn/v1/chat/completions`（模型 `agnes-3.0-flash`，`max_tokens=5`）返回 **HTTP 429**，`retry-after: 15`，正文错误码 `rate_limit_exceeded`，message 原文：

  > 今日文本额度已用完，当前处于限速模式：每 5 分钟可请求 1 次，请于 01:03:06 后重试。

- 子进程日志印证：第 2 次 `model_call` `elapsedMs=301,358`（301.4 秒，`ok:true`）——6 次尝试的 429 退避正好跨越 5 分钟限速窗口才挤进一次请求。在 20 分钟单例超时上限下，后续最多再跑 2～3 轮就会超时，得到的是限速造成的假失败。
- 因此在约 17:03:20Z 主动终止 runner 与子进程（进程组 SIGKILL），清理残留临时工作区 `/var/folders/.../auriga-eval-usage-swallow-ishr2u`；未生成 `usage-swallow.json` 报告。该次运行**不作为新的模型失败样本**。

## 4. 决策：本轮不改 harness、不更新全量基线

1. **最新可信全量基线仍是 2026-12-30 的 `agnes-flash` 4/6 PASS**；本轮没有覆盖全量，也没有有效的 `usage-swallow` 新样本。
2. **`usage-gaps` 的失败“稳定存在，但失败形态不稳定”**：12-30 与本轮两次均 FAIL（2/2），但一次是 49 轮纯只读后给设计方案自然结束，一次是 34 次编辑越界 `src/cli/args.ts` 且 0 次测试验证直到 160 轮触顶。针对单次轨迹写专门的 loop/prompt 补丁容易过拟合，应先在配额允许时做受控候选 A/B。
3. **`usage-swallow` 历史失败根因已在上一轮日志中定位**：模型写的 `reason.match(/usage report failed: HTTP (\d{3})/)?.[1]` 只判断“是否匹配到 HTTP 状态码”，未判断状态码是否以 `4` 开头，导致 kit 报出的 `HTTP 503` 也输出 `REJECTED`。这是模型的条件分支逻辑疏漏，尚缺本轮有效复验来确认它在默认模型上是否稳定复现。
4. **当前端点处于 1 次/5 分钟限速**：此时改 harness 后也无法用真实 eval 做有效验证，强行改代码只会留下未验证变更。

## 5. 下一步（AU-150 剩余动作）

1. **配额窗口恢复后先单独跑 `usage-swallow`**：不要先跑 `usage-gaps`（避免大上下文多轮消耗直接打光当日文本额度）。沿用本轮同参数（`--backend sandbox --sandbox-loopback --eval-timeout 1200000`），先跑 1 次；若 PASS 再补 1 次观察稳定性，若 FAIL 且仍是 5xx 误判，再针对“条件分支精确匹配（4xx vs 5xx/网络错误）先写聚焦验证再交付”的通用 prompt/loop 策略做候选 A/B。
2. **`usage-gaps` 的后续验证方向**：优先考虑通用 harness 改进点（实现类目标收尾前必须跑过相关测试/类型检查的验证纪律、严格按指定配置面而非擅自加 CLI flag 的范围纪律），候选改动用 `--prompt-file` 或小范围多采样 A/B 验证；不改隐藏测试断言。也可对照 model-hub 上其他模型（如额度恢复后的 `deepseek-v4.1-flash`）确认是模型能力上限还是 harness 上下文/提示问题。
3. 可选效率观察（非本轮任务）：本轮 20M prompt tokens 中 19.76M 为 cache read，61 次全文件 `read_file` 与 51 次 `search_files` 推高了上下文体积；上下文压缩 / 更聚焦的检索读取策略可在后续单独评估。

## 6. 产物与证据路径（均在 gitignored 的 `.auriga/`）

- 本轮脚本与进度日志：`.auriga/recheck-20261231/run.sh`、`progress.log`
- `usage-gaps` JSON 报告：`.auriga/recheck-20261231/usage-gaps.json`
- `usage-gaps` 事件日志：`.auriga/eval-logs/auriga-eval-usage-gaps-VYA58X.jsonl`（哈希链完整，含 termination）
- `usage-swallow` 中止前事件日志：`.auriga/eval-logs/auriga-eval-usage-swallow-ishr2u.jsonl`（2 次已完成 model_call，无 termination，属人工中止）
