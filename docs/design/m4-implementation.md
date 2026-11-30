# M4 实施方案 · 会话持久化与恢复

> 状态：进行中。
> 目标：把 M3 的内存事件日志变成可落盘、可恢复、可压缩的会话系统，为 RSI 的回滚/审计铺路。

## M4-1 日志落盘（已完成）

JSONL 持久化：一行一个 JSON 事件，append-only、人类可读、可审计。

- `src/log/file-event-log.ts`：`FileEventLog.create(path)`（覆盖写）/ `load(path)`（恢复，坏行带行号报错），内存镜像用于 replay/pending。
- CLI `--log-file PATH`：本次会话事件落盘。
- 决策：**M4 用 JSONL 而非 SQLite**——append-only 事件日志天然匹配 JSONL（零依赖、cat/git diff 友好）；SQLite 的 WAL/事务留到 compression rotation 需要原子重写时再评估。

## M4-2 compression rotation（已完成 · 上下文压缩层）

上下文压缩：会话变长后，把早期消息压缩成摘要，避免上下文膨胀（ADR-0001 预留的「压缩后置到上下文装配层」）。

- `ContextAssembler.build` 改为 async（摘要需模型调用）。
- 新增 `CompressingAssembler`：包装 `FullReplayAssembler`，超过阈值时把最早的 N 条消息交给 Summarizer 压成摘要，仅回喂「摘要 + 最近消息」。
- 日志 rotation（parent→child 文件 + `_compressed_from` 标记）后置，先做上下文压缩这一层。

## M4-3 resume reconcile（已完成）

进程中断后恢复：用 `EventLog.pendingEffects()` 重启未 settle 的 effect，reconcile 后再继续 loop。
