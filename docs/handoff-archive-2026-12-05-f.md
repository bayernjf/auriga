# auriga handoff 归档 — 2026-12-05（第六次滚出）

> 状态：frozen
> 最后核对：2026-12-05
> 事实源：[`../handoff.md`](../handoff.md)（活跃待办与最近变更）

本文件冻结只读，不再追加新结论。同日第六次滚出（第一次见 [`handoff-archive-2026-12-05.md`](handoff-archive-2026-12-05.md)，第二次见 [`handoff-archive-2026-12-05-b.md`](handoff-archive-2026-12-05-b.md)，第三次见 [`handoff-archive-2026-12-05-c.md`](handoff-archive-2026-12-05-c.md)，第四次见 [`handoff-archive-2026-12-05-d.md`](handoff-archive-2026-12-05-d.md)，第五次见 [`handoff-archive-2026-12-05-e.md`](handoff-archive-2026-12-05-e.md)）：登记 AU-54 后「最近变更」超过 5 条，滚出最旧的一条（AU-50），原文照搬。需要更正时在正文标注「历史记录，已被 X 取代」，不改写原文。

## 最近变更（滚出于 2026-12-05，AU-54）

- 2026-12-05（AU-50）：eval 可诊断 + 可对比——① 一轮多个 tool call 时其余调用逐个回 `tool_error`（此前静默丢弃，下一轮请求带无结果的 tool_calls）；② 模型失败带完整 cause 链、事件带 `at` 时间戳、每次模型调用记 `model_call`（耗时/请求体积）、请求显式超时 `requestTimeoutMs`（默认 600s）；③ `--eval-out` 落盘（报告带 `settings`）+ `--eval-compare` 读回基线给出 verdict 与逐例 delta。验证门：typecheck + 47 文件/323 项 + build 全绿。真实模型冒烟四场景全通。**观察：同一份代码连跑两次被判 `better`（token -22%、耗时 -35%），verdict 不能单独当结论**。详见 `docs/iteration/2026-12-05-au-50.md`。
