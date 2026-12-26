# Handoff 归档 — auriga — 2026-12-26-l

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-26（读隔离默认拒绝宿主读，AU-104）：`isolateReads` 改为全局 `(deny file-read-data)` + 窄白名单（根字面量、系统运行时目录、存在时的 Xcode/Homebrew/`/usr/local`、工作区、合成 HOME、Node 运行时、显式 readableDirs）；宿主 HOME、全局 `/tmp`、`/Volumes`、`/Users/Shared` 等绝对路径不可读，`node`/`npm`/`git` 仍可用；sandbox 测试覆盖 `/Users/Shared` 读取拒绝；验证门 typecheck + **128 文件 / 1250 项** + build 全绿，golden 6/6；详见 `docs/iteration/2026-12-26-au-104.md`。
