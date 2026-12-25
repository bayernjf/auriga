# Handoff 归档 — auriga — 2026-12-25-f

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（v0.4.0 GitHub 发版完成，npm 待有效 token）：版本升 `0.4.0`（`17a6f3c`），CHANGELOG 整理出 `[0.4.0] - 2026-12-25`，README 中英文同步（`03ad148`）；`dev → main` PR [#41](https://github.com/bayernjf/auriga/pull/41) CI（Node 22/24）全绿、冲突预检 CLEAN 后以 merge commit `55e24f1` 合入 `main`（未直推 main），`main` CI run `51746100499` 全绿；annotated tag `v0.4.0` 已推，GitHub Release 已建（https://github.com/bayernjf/auriga/releases/tag/v0.4.0 ，附件 `bayjf-auriga-0.4.0.tgz` + `.sha256`，SHA-256 `b91633a2…2681c9`，tag 干净 worktree 构建 378 文件无死文件；从 Release 下载校验 sha256 + 安装 `--version` = `0.4.0` 通过）。npm `0.4.0` 随后经 owner 新给的 granular token（`auriga-publish-local`，`whoami` 为 `bayjf`）以显式参数发布成功（未写入 `.npmrc`），约 2 分钟后官方 `latest = 0.4.0`；从 registry 下载 tarball 的 SHA-256 与 Release 附件完全一致，干净 cache 安装冒烟 `--version`/`doctor`/`doctor --acp` 全过。过程与排障记录见 `docs/iteration/2026-12-25-release-v0.4.0.md`。