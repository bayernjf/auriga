# Handoff 归档 — auriga — 2026-12-26-i

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-26（eval 执行级宿主读隔离，AU-101）：workspace sandbox 新增 `--sandbox-read-isolation`，deny canonical HOME 的 `file-read-data` 并白名单工作区/临时/合成 HOME/Node 运行时；读隔离 shell 用合成 HOME/TMPDIR 并清理 npm/XDG/Git 环境指针；eval/improve/memory-ab 在支持 sandbox-exec 的平台默认 sandbox + 读隔离，显式 local 可退出；验证门 typecheck + **128 文件 / 1250 项** + build 全绿，golden 6/6；详见 `docs/iteration/2026-12-26-au-101.md`。