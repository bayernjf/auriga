# M5 实施方案 · 日志 compaction + rotation（atomic）

> 状态：**已落地**（对应 commit `a06b0ae` / `5114a0f` / `b308cff`）。
> 来源：M0 洞察 5（Hermes compression rotation）、M4 后置项。

## 一句话

把「压缩」从上下文装配层下沉到日志层：早期事件压成一条 compaction 事件（结果入日志、可审计），并支持把早期事件归档到 parent 文件后重写 child；重写走临时文件 + rename 原子落盘。

## 为什么下沉到日志层

M4 的 `CompressingAssembler` 只在「构建上下文」时做摘要，摘要不进日志、不可 replay、不可审计。RSI 的「可审计」要求压缩这个动作本身是日志里的一条事实：谁在何时把哪些事件压成了什么。

## 三个改动

### 1. 日志 compaction

- `LogEvent` 增加 `compaction` 类型：`{ type: "compaction"; summary; compactedCount; parent? }`。
- `compactLog(log, summary, keepCount)` 派生 child 日志：早期事件 → 一条 compaction 事件 + 保留最近 `keepCount` 条。
- replay 时把 compaction 还原为一条 system 摘要消息（与 `CompressingAssembler` 语义对齐，但结果是日志的一部分）。

### 2. FileEventLog rotation

- `FileEventLog.rotate(summary, keepCount, parentPath)`：早期事件归档进不可变的 parent 文件，当前文件重写为 compacted child，compaction 事件带 `parent` 标记（对齐 Hermes `_compressed_from` 语义）。

### 3. atomic rotation

- `writeAll()` 先写 `${path}.${randomUUID()}.tmp`，再 `renameSync` 原子替换；失败 `rmSync` 清理后 rethrow。
- rotate 的 parent 归档改为收集进 `parentMemory` 后一次 `writeAll()` 原子写。
- 目的：崩溃不留半写文件——parent 归档与 child 重写都 crash-safe。

## 分步（英文原子 commit）

1. **M5-1 日志 compaction**（`a06b0ae`）
2. **M5-2 FileEventLog rotation**（`5114a0f`）
3. **atomic rotation**（`b308cff`）

## 验收

- `npm run typecheck && npm test && npm run build` 全绿（41 测试）。
- 旋转后无 `.tmp` 残留；parent 与 child 文件内容正确。

## 后置（本次不做）

- SQLite/WAL：append-only 事件日志用 JSONL 已够，暂不引入。
- CLI 层接入 compact/rotate：当前是库能力，未挂到命令行选项。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-01 | 补记：compaction + rotation + atomic 已落地并提交（此前只落在 handoff/iteration，未单独立 design 文档） |
