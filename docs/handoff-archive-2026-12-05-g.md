# auriga handoff 归档 — 2026-12-05（第七次滚出）

> 状态：frozen
> 最后核对：2026-12-05
> 事实源：[`../handoff.md`](../handoff.md)（活跃待办与最近变更）

本文件冻结只读，不再追加新结论。同日第七次滚出（第一次见 [`handoff-archive-2026-12-05.md`](handoff-archive-2026-12-05.md)，第二次见 [`handoff-archive-2026-12-05-b.md`](handoff-archive-2026-12-05-b.md)，第三次见 [`handoff-archive-2026-12-05-c.md`](handoff-archive-2026-12-05-c.md)，第四次见 [`handoff-archive-2026-12-05-d.md`](handoff-archive-2026-12-05-d.md)，第五次见 [`handoff-archive-2026-12-05-e.md`](handoff-archive-2026-12-05-e.md)，第六次见 [`handoff-archive-2026-12-05-f.md`](handoff-archive-2026-12-05-f.md)）：登记「合并推送」后「最近变更」超过 5 条，滚出最旧的一条（AU-51），原文照搬。需要更正时在正文标注「历史记录，已被 X 取代」，不改写原文。

## 最近变更（滚出于 2026-12-05，合并推送）

- 2026-12-05（AU-51）：eval 多次采样 + 噪声感知判据——`--eval-runs n` 让每个用例采样 n 次（按遍交错），判据只认同时超出容差和噪声带（每遍总量的 95% t 检验临界差）的成本差异；只采样一侧时门槛很宽，并在结论里点明。验证门：typecheck + 48 文件/364 项 + build 全绿。真实模型：小集与 hard 集（5 例）同一份代码两轮各 5 采样均判 `equal`，其中 hard 集耗时差 -12.6%（单次对单次会被判 `better`）。标定：耗时波动 15%～17%，5 次采样只能分辨 25% 级的耗时差异。详见 `docs/iteration/2026-12-05-au-51.md`。
