# Handoff 归档 — auriga — 2026-12-27-e

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-27（沙箱策略可观测化，AU-109）：`sandboxBackendInfo()` 统一描述主机沙箱；`auriga doctor` 新增 `sandbox` 检查（缺失 warn+原因）；eval/improve/memory-ab 默认回落 local 时向 stderr 输出原因；新增 `--sandbox strict` 强制 sandbox + 读隔离、缺 wrapper 退出 2；验证门 typecheck + **128 文件 / 1264 项（1261 passed / 3 skipped）** + build 全绿；详见 `docs/iteration/2026-12-27-au-109.md`。
