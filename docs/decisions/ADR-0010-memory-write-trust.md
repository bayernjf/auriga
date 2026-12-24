# ADR-0010：记忆写入的信任等级（memory_note 只写 unverified）

- 状态：Accepted
- 日期：2026-12-24
- 决策人：owner（随 `docs/design/14-agent-memory.md` 落地的授权）
- 关联：ADR-0007、`docs/design/14-agent-memory.md` §6、`docs/design/17-hardening-execution-plan.md` §5

## 背景

ADR-0007 定下「Dream 是唯一写者」，当时只有 `--dream` 一条写路径：读会话日志 → 模型提炼 → 人工 `y/N` → 写 `active`。AU-72 落地了数据模型 v2（`type/status/hash/provenance/supersedes`）与索引注入，但会话内还没有任何写入路径。模型在干活过程中总结出的教训如果要留存，只有两条路：等离线 Dream，或允许会话内直接记笔记。

直接让模型写 `active` 有风险：工具输出、文件正文、网页内容里的指令或错误结论可能被「记成事实」，并在之后每个会话里通过索引注入持续影响行为。这属于提示注入经记忆持久化的路径。

## 决策

1. **写入按信任等级分档**：
   - 会话内 `memory_note`（D1）：只能写 `status: "unverified"`，必须带 `provenance.sessionId`（及可选 `turn`）；缺 provenance 直接失败。模型不能通过任何参数把它写成 `active`。
   - Dream（离线、人工触发）：经人审 `y/N`（或 `--apply`）后写 `active`，`provenance` 必须带 `logPath`。
   - 工具输出、网页、文件正文里的内容一律从 `unverified` 起步；没有任何路径允许自动写 `active`。
2. **去重与冲突**：`hash` 相同且已有 live 条目（`active`/`unverified`）→ 返回 `already-known` 不写；近似重复（英文按词、CJK 按 2-gram，Jaccard ≥ 0.8，文本不同）→ 新条 `status: "disputed"` 写入，供 Dream/人工复审。
3. **读可见性**：索引 `renderMemoryIndex` 只收 `active`；`read_memory` 默认只返回 `active`，`status: "all"` 或具体状态才看得到 `unverified`/`disputed`。`unverified` 是「本会话自己记的草稿」，不是模型应当无条件采信的事实。
4. **与 ADR-0007 的关系**：ADR-0007 的「Dream 是唯一写者」改写为「Dream 是 `active` 的唯一写者」；`memory_note` 是 `unverified` 的写入者。

## 后果

- 模型可以在会话中记笔记（`memory_note`），但笔记不会自动出现在后续会话的索引里，需经人审 / Dream 提升。
- 写路径有 provenance 门与 hash 去重，写坏的内容不会被静默当作已知事实；近似重复降级为 `disputed` 而非并存两条 `active`。
- `unverified` 的消费端（`auriga memory review` 或 Dream 扫 `unverified`）尚未实现，留待 AU-74 及后续；在此之前 `unverified` 只能通过 `read_memory status:"all"` 查看。
- 旧的 `memory.jsonl`（无 `status` 字段）按迁移规则视为 `active`，行为不变。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-24 | Accepted 首版（AU-73 / design 17 §5） |