# Handoff 归档 — auriga — 2026-12-27-c

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 1 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-26（Linux bubblewrap 沙箱后端，AU-107）：新增 `bubblewrap` 执行沙箱与读隔离（只读根/空根 + 私有 tmpfs + 工作区/合成 HOME 绑定 + 可选共享网络）；`SandboxBackend` 与隐藏测试判分在 Linux 有 bwrap 时自动启用，缺失时 fail closed；新增 bwrap 参数单测与 Linux 集成测试；验证门 typecheck + **128 文件 / 1259 项（1257 passed / 2 skipped）** + build，Linux 容器（bubblewrap 0.8.0）**1256 passed / 3 skipped** 全绿，golden 6/6；详见 `docs/iteration/2026-12-26-au-107.md`。
