# Handoff 归档 — auriga — 2026-12-26-g

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-26（repo eval 隔离快照与 credential goal，AU-99）：repo-based eval 工作区从共享 `.git` 的 `git worktree add` 改为 `git archive` 单提交隔离快照（无宿主 refs/objects/remotes，`git log/show` 看不到未来提交），清理统一 `rmSync`；`credential-paths` goal 明确只改三个 allowPaths 源文件、不得改测试；`tests/eval-repo.test.ts` 新增隔离快照回归测试；验证门 typecheck + **128 文件 / 1245 项** + build 全绿；详见 `docs/iteration/2026-12-26-au-99.md`。