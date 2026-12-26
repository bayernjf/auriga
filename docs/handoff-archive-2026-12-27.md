# Handoff 归档 — auriga — 2026-12-27

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-26（判分前刷新可信依赖与拒绝符号链接注入，AU-105）：repo-based eval 上下文传 `trustedDeps`，`hiddenTest` 判分前从宿主检出重新复制依赖目录，封堵 gitignored `node_modules` 篡改；`runHiddenTest` 拒绝经符号链接逃逸工作区的注入路径；新增依赖篡改与符号链接逃逸回归测试；验证门 typecheck + **128 文件 / 1252 项** + build 全绿，golden 6/6；详见 `docs/iteration/2026-12-26-au-105.md`。
