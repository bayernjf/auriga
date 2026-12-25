# Handoff 归档 — auriga — 2026-12-25-r

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（AU-89 会话 fork / search / verify）：新增共享 `src/host/session/integrity.ts`（`verifySessionFile`，复用 AU-87 `verifyLogChain`）；`src/host/session/fork.ts` 只读源日志、校验后复制到 `--at <1-based 物理行>`（默认全量）并用 `chainEvents` 从创世重链，`wx` 防覆盖，写 `<id>.fork.json` sidecar，删除会话同步删 sidecar；`src/host/session/search.ts` 支持多关键词全词 AND、`--project` 精确 cwd、`--since` 按文件 mtime、`--failure` 分类（permission/tool/model/verify/budget/termination/any，权限拒绝同时归入 tool+permission）；`src/host/session/tree.ts` 建父子森林并按最新 mtime 标 current 分支、完整性复用 verify；CLI `sessions search/tree/fork` 与 `--project/--failure/--at`，fork 后立即 verify。恢复复用 `resumeAgentLoop` pending effects：已 settle 不重跑、未 settle 只执行一次。验证门 typecheck + **123 文件 / 1186 项** + build 全绿；详见 `docs/iteration/2026-12-25-au-89.md`。
