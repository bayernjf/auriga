# Handoff 归档 — auriga — 2026-12-25-k

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（v0.5.0 GitHub 发版完成，npm 待有效 token）：版本升 `0.5.0`（`9531a86`），CHANGELOG 整理出 `[0.5.0] - 2026-12-25`，README 中英文同步（`f0864c3`）；`dev → main` PR [#42](https://github.com/bayernjf/auriga/pull/42) CI（Node 22/24）全绿、冲突预检 CLEAN 后以 merge commit `652b088` 合入 `main`（未直推 main），`main` CI run `51762440891` 全绿；annotated tag `v0.5.0` 已推，GitHub Release 已建（https://github.com/bayernjf/auriga/releases/tag/v0.5.0 ，附件 `bayjf-auriga-0.5.0.tgz` + `.sha256`，SHA-256 `40bca755…b7b1b02`，tag 干净 worktree 构建 405 文件无死文件；从 Release 下载校验 sha256 + 安装后 `--version` = `0.5.0`、`doctor` 与 `doctor --acp` 退出 0）。npm `0.5.0` 待 owner 提供 `bayjf` 的 bypass-2FA granular token 后以显式参数发布；过程与续发步骤见 `docs/iteration/2026-12-25-release-v0.5.0.md`。
