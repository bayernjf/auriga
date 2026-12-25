# Handoff 归档 — auriga — 2026-12-25-h

> 状态：frozen
> 来源：`handoff.md` 最近变更为保持 5 条上限而滚出的 2 条历史记录。
> 本文件冻结只读；后续更正写入新的记录，不再修改本文。

- 2026-12-25（AU-83 执行可靠性与沙箱语义加固）：新增 `src/tools/process.ts`（有界头尾输出 + 进程树终止），`run_shell`/`--verify`/eval 子进程在 POSIX 上独立进程组运行，超时/取消先 TERM 后 KILL；`run_shell` 新增 `timeoutMs`，普通 eval 默认 10 分钟 case timeout；workspace sandbox 在非 macOS 或缺少 `sandbox-exec` 时 fail-closed，不再无隔离直通。新增真实子孙进程回归测试（超时、取消、eval abort）与输出限额测试。验证门 typecheck + **108 文件 / 1006 项** + build 全绿；过程与限制见 `docs/iteration/2026-12-25-au-83.md`。

- 2026-12-25（能力迭代优先级与计划书）：对照 Aider / Gemini CLI / Pi / Codex / DSH / Agnes / Hermes / OpenCode 的既有调研，新增 `docs/design/18-agent-capability-plan.md`（active），明确六道 `1.0` 能力门、P0–P2 排序、AU-83～AU-92 任务拆分与 `0.5.x～0.8.x` 发布航班。当前 AU-83（执行可靠性与沙箱语义）为 `open` P0，AU-92（真实 eval + `--improve` 预算）为下一项 P0；repo map、LSP、Plan mode、trace、Skill 2.0、会话与执行后端均已登记。同步 `docs/README.md`，并将溢出的一条旧变更滚入冻结归档 `docs/handoff-archive-2026-12-25-c.md`。本轮只改规划与治理文档，未改代码。
