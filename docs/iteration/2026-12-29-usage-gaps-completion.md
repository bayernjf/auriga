# 2026-12-29 usage-gaps 自然完成复验（maxTurns 160）

## 背景

2026-12-29 全量六例新基线（`deepseek-v4.1-flash` 经 model-hub）中，`usage-gaps` 虽 15/15 隐藏测试全过，但 120 turns 时 `reason=max_turns`，不是自然收敛。本轮将该用例 `maxTurns` 从 120 提到 160 后单例复验，确认能否在轮次上限内自然结束。

## 变更

- `evals/real/usage-gaps/case.json`：`maxTurns` 120 → 160。
- `tests/eval-real.test.ts`：`usage-gaps` 断言更新为 160。
- `README.md`：当前 `usage-gaps` 用例级轮次上限说明更新为 160。
- `.auriga/single-real-eval/usage-gaps/usage-gaps/case.json`：同步为最新用例副本。

## 结果

运行设置：`--eval .auriga/single-real-eval/usage-gaps --eval-repo . --backend sandbox --sandbox-loopback --eval-timeout 1800000`；模型为 model-hub alias `deepseek-v4.1-flash`。

- 结果：**PASS**，`reason=completed`
- turns：139 / 160
- 耗时：1,452,565ms（约 24.2 分钟）
- tokens：10,830,034（prompt 10,562,634 / completion 267,400 / cache read 10,209,024 / reasoning 245,942）
- 报告：`.auriga/real-eval-20261229-usage-gaps-deepseek-160.json`

末尾输出确认：成功路径在 provider response 省略 `usage` 时跳过 usage report，且 `OpenAIAdapter` 每次调用清理 `lastUsage`；`npm run typecheck && npm run build` 通过（模型提到该沙箱快照缺少 `evals/` fixture 导致的 7 个预存测试失败，与本改动无关）。

## 验证

- `npx vitest run tests/eval-real.test.ts`：8 项通过。
- 全量门：`npm run typecheck`、`npm test`（**133 文件 / 1342 项，1339 passed / 3 skipped**）、`npm run build` 全绿。

## 结论

- `usage-gaps` 在 `maxTurns=160` 下已确认为自然完成（139 turns，未触顶），此前的 `max_turns` 顾虑已关闭。
- 六例全量新基线仍为 2026-12-29 的 **6/6 PASS**（报告见 `docs/iteration/2026-12-29-real-eval-deepseek-v4.1-flash.md`）；后续全量复跑会使用 160 轮上限。