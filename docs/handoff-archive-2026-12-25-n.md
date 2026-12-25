# Handoff 归档 — auriga — 2026-12-25-n

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（AU-84 Plan mode 与 checkpoint）：新增动态 `PlanPermission` 只读门、结构化 `update_plan` 与 `PlanStore` 状态机；`auriga plan list|show|approve|execute` 按步执行，每步独立会话，中断续跑不重复已 settle 副作用，已完成计划幂等。新增工作区 checkpoint（文件 SHA-256/mode/计划状态），恢复前展示差异，只写工作区外新建或空目录，拒绝非空目录与符号链接绕回；CLI、交互式、ACP 启动期与 eval 已接线。验证门 typecheck + **118 文件 / 1114 项** + build 全绿；详见 `docs/iteration/2026-12-25-au-84.md`。
