# 14 记忆模块：分层、写边界与 Dream 2.0

> 2026-12-08 设计。只设计，不改代码。
> 上游依据：`bayjf/docs/tier0/Tier0-Anthropic-Agent-Memory官方原文深度调研-2026-12-07.md`（六份官方原文的提炼）、`Tier0-Anthropic-Agent-Memory对照与落地建议-2026-11-24.md`（AM-01～05）。
> 关联：`decisions/ADR-0007-memory-and-dream.md`（本设计不改其分层结论，只改"Dream 唯一写者"一条）、新拟 `ADR-0010`、`architecture.md` 记忆一节、`handoff.md` 的 AU-72～AU-76。
> 文中代码事实均为 2026-12-08 在本仓实测（HEAD `8a93524`）。

## 1. 结论先行

1. auriga 现在只有**半层**记忆：一个 JSONL 语义店 + 一个 D0 的 `read_memory`，Dream 是唯一写者。缺的不是存储，是**寻址**——模型不知道店里有什么，就不会去读，等于没有。
2. 所以第一优先级是**生成索引并注入 system prompt**（Anthropic 四层里的 Memory representations → Injected context）。这是最小改动、最大收益的一步，且完全不引入新依赖。
3. 第二优先级是**写边界**：写入分信任等级。Dream 产出 `active`；会话内 `memory_note` 只能写 `unverified`；来自工具输出、网页、文件内容的东西永远不能直接进 `active`。这条要新开 `ADR-0010`，改写 ADR-0007 的"Dream 是唯一写者"。
4. **不引入向量库、不做 embedding**（ADR-0007 已定）。索引足够小时，关键词检索本来就是兜底；先证明索引有用，再谈召回率。
5. **不做自动做梦**。Dream 仍由人触发；产出到独立目录（`proposal.jsonl` + `diff.md`），`--apply` 才合并，合并前自动快照。
6. 与 zeus 的边界不变：auriga 记"怎么干活"（执行体的工作记忆与手艺），zeus DataDomain 记"什么是真的"（跨产品事实）。事实类不进 auriga 本地店。

## 2. 现状：代码事实与四个缺口

| 文件 | 现在做什么 | 缺口 |
|---|---|---|
| `src/memory/types.ts` | `SemanticMemory { id, content, source, createdAt }` | 无类型、无状态、无来源细粒度 |
| `src/memory/semantic-store.ts` | JSONL append-only；`load` 遇坏行直接抛错 | 无去重、无冲突、无快照 |
| `src/memory/read-memory.ts` | 子串过滤，newest-first，limit 20，D0 | 不能按类型/状态/ id 查，无版本链 |
| `src/memory/plugin.ts` | 注册 `read_memory` | — |
| `src/memory/dream.ts` | 单条/批量；模型出 1–5 句；逐条 `y/N`；`source` 只有 logPath | 候选是自由句、无事件级来源、无冲突检测、直接写主店 |
| `src/cli.ts` | `--memory-file`（默认 `.auriga/memory.jsonl`）、`--dream --log-file/--log-dir` | 无 index、无 apply、无 rollback |
| `src/context/system-prompt.ts` | 三段：base → AGENTS.md → appended | 无记忆段 |
| `src/host/runtime.ts:102` | CLI 与 ACP 共用同一组装点 | 记忆只作为插件工具进入，不进上下文 |

四个缺口，按影响排序：**① 无索引无注入**（记忆不可见）→ **② 无写边界**（不可信内容可污染）→ **③ 无冲突与版本**（错了改不掉、说不清）→ **④ 无评估**（说不清有没有用）。

## 3. 分层：Anthropic 四层 → auriga 落点

| 层 | Anthropic 的定义 | auriga 落点 | 状态 |
|---|---|---|---|
| Transcripts | 原始会话，ground truth | `~/.auriga/sessions/<cwdKey>/<sessionId>.jsonl`（`FileEventLog`） | 已有，不动 |
| Memory notes | 会话内低信任笔记 | `memory.jsonl` 中 `status: unverified` 的条目 | 新增（P1） |
| Memory representations | 结构化的索引/主题文件 | `memory.index.md`（P0）+ `memory.topics/<type>.md`（P3） | 新增 |
| Injected context | 注入模型上下文的顶层 | `composeSystemPrompt` 第四段（P0） | 新增 |

关键取舍：**只有 `active` 进索引，`unverified` 不进**。索引是自动注入的，注入面越小越好；笔记要靠 `read_memory` 显式查。这也是 Anthropic"notes 与 representations 分开"的本意。

## 4. 数据模型 v2（向后兼容）

```ts
export type MemoryType = "user" | "feedback" | "project" | "reference" | "technique";
export type MemoryStatus = "unverified" | "active" | "superseded" | "disputed" | "expired";

export interface MemoryProvenance {
  sessionId?: string;      // 会话 id
  logPath?: string;        // 原始 JSONL 路径
  eventIndex?: number;     // log 行号，可回读核对
  turn?: number;           // 第几轮
  quote?: string;          // 原始片段，≤200 字，防"总结失真"
}

export interface SemanticMemory {
  id: string;
  type: MemoryType;
  content: string;
  status: MemoryStatus;
  hash: string;                 // sha256(normalize(content)).slice(0, 16)
  provenance: MemoryProvenance;
  confidence?: "low" | "medium" | "high";
  supersedes?: string[];        // 本条目取代的旧 id
  supersededBy?: string;
  /** 兼容旧字段：来源 log 路径，等价于 provenance.logPath */
  source: string;
  createdAt: string;
  updatedAt?: string;
}
```

迁移规则（`load` 时在内存里做，不改写文件）：缺 `type` → `"technique"`；缺 `status` → `"active"`；缺 `hash` → 现算；缺 `provenance` → `{ logPath: source }`。旧文件继续可读，第一次 `--apply` 或 schema 迁移时才重写并留快照。

## 5. 读路径

### 5.1 注入（P0 的核心）

顺序固定为：`base → AGENTS.md → memory index → host appended`。宿主追加的内容永远在最后，保证 `--append-system-prompt` / ACP 客户端能覆盖记忆。

默认加载：仓库内 `.auriga/memory.jsonl` 存在就自动加载（`--memory-file` 显式指定优先，`--no-memory` 关闭）。现在只有 `--dream` 默认写这个路径、运行时却不读——写完就沉底，这是 P0 必须一并修掉的断点。

预算：默认 **120 行 / 8 KB**，硬上限不超过 Anthropic 给 Claude Code 的 200 行 / 25 KB（那是托管产品的量级，auriga 是终端 agent，系统提示里还有工具与技能清单）。

超限时的裁剪顺序按类型优先级：`user > feedback > project > reference > technique`，同类型内 `updatedAt` 新的优先；裁完在末尾留一行 `… 另有 N 条，用 read_memory 搜索`。空店注入 0 字节，不留空段落。

索引格式（生成物，不手改）：

```markdown
# Memory index · 3 active · 2026-12-08

## user (1)
- [m_7f3a] 用户要求所有回答附信心指数与来源 (2026-12-02)

## project (1)
- [m_2b91] auriga CI 不 checkout 兄弟仓，不能依赖 file: 依赖 (2026-12-08)

## technique (1)
- [m_c40d] vitest 测真实定时器时优先加大延时，不用 fake timers (2026-12-01)
```

生成是纯函数 `renderMemoryIndex(entries, { maxLines, maxBytes })`，同一输入必得同一输出；加载时按 `(mtime, size, entries.length)` 判断是否重建，不额外写盘。

### 5.2 `read_memory` 扩展

参数从 `{ query? }` 扩到 `{ query?, type?, status?, id?, limit?, history? }`：

- `query` 仍是大小写不敏感子串（不引入分词）。
- `status` 默认 `active`；`status: "all"` 才能看到 `unverified` / `disputed`。
- `id` 精确取一条；`history: true` 沿 `supersedes` 链返回全部版本与状态变更时间。
- 输出每行带 `id / type / 日期 / provenance`，让模型能顺着 `logPath#eventIndex` 回读原文。

### 5.3 transcript 是 ground truth

Anthropic 反复强调的一点：记忆是二手总结，原始会话才是一手证据。所以每条 `active` 必须能指回 `logPath + eventIndex`；`read_memory` 输出这个坐标，模型怀疑时自己 `read_file` 核对。没有坐标的条目不允许 `active`。

## 6. 写路径与三道闸

### 6.1 三个写入者

| 写入者 | 触发 | 可写状态 | 危险级 |
|---|---|---|---|
| `memory_note` | 模型主动，单轮内 | 仅 `unverified` | D1 |
| Dream | 人工 `--dream` → `--apply` | `active`（过闸 B/C） | CLI |
| 迁移/回滚 | CLI | 任意 | CLI |

### 6.2 闸 A：来源

- 任何写入 `provenance` 必填，缺了直接失败（不是警告）。
- 内容来自工具输出、网页、文件正文时，必须带 `quote`，且写入前用子串校验 `quote` 确实出现在该事件里。对不上就拒。
- `memory_note` 的来源固定为当前会话（`sessionId + turn`），由 loop 注入 `ToolContext`；它本来就只能写 `unverified`，风险上限可控。

### 6.3 闸 B：去重与冲突

- `hash` 相同且已有 `active` → 丢弃，返回 `already-known`。
- 近似重复（英文按词、中文按 2-gram 算 Jaccard ≥ 0.8）但文本不等 → 新条 `disputed`，旧条记 `supersededBy` 候选，进 Dream 复审队列。
- 明确矛盾（同一主题、结论相反）只在 Dream 阶段由模型判定，产出 `supersede` 提案。**工具路径不调模型**，避免每次记笔记都花钱。

### 6.4 闸 C：人工

Dream 逐条 `y` 收 / `n` 弃 / `a` 全收 / `e` 编辑 / `d` 看 diff。`--apply` 前先打印 `diff.md` 摘要与快照路径，确认后才落盘。

## 7. Dream 2.0：提案与采纳分离

现在的问题：候选是自由句，来源只有文件路径，直接写主店，错了只能手工删。

新流程（两步，均可重复执行）：

```bash
# 1) 产出提案，不碰主店
auriga --dream --log-dir .auriga/runs --out .auriga/dream-2026-12-08

# 2) 人看过 diff 后采纳
auriga --dream --apply .auriga/dream-2026-12-08
```

提案条目：

```json
{
  "content": "auriga 的集成测试要先 build 再跑，dist 缺失时 vitest 会 import 失败",
  "type": "project",
  "confidence": "high",
  "sources": [{ "logPath": "…/sessions/x/abc.jsonl", "eventIndex": 42, "quote": "Cannot find module '../dist/index.js'" }],
  "supersedes": []
}
```

提示词要求模型给 `sources.eventIndex`；解析不到来源的候选**直接丢弃**，不猜、不补。`--apply` 时逐条过闸 B/C，`supersedes` 非空的先展示旧条对比再确认。

输出到独立目录、而不是原地改，是 Anthropic `dreams` 的做法：结果可复核、可丢弃、可对比，主店始终是上一次人工确认过的状态。

## 8. 版本与回滚

- **单条历史**：append-only JSONL + `supersedes` 链，天然可追溯；`read_memory --history` 展示。
- **全量快照**：`versions/<ts>-<reason>.jsonl`，触发点只有三个——`--apply`、批量 forget、schema 迁移。保留最近 20 个，超出按时间删（本地自用，不做无限）。
- **回滚**：`--memory-rollback <snapshot>`，先给当前状态拍快照，再整体替换。不做逐条 merge，避免"回滚一半"的状态。

## 9. 评估

复用现有 `auriga --eval` 运行器（`src/eval/`）与 `evals/` 目录，新增 `evals/memory-ab/`：

- 10–20 条任务，同一条任务 with-memory / without-memory 双跑，各 3 次采样。
- 指标：完成率、turns、tokens、`read_memory` 调用次数、引用记忆后的正确率、误用率（引用了不相关记忆）。
- 至少一条**矛盾纠正**用例：先记 A，后来的会话推翻 A，验证是 `supersede` 而不是两条并存。
- 先建基线，不设硬门槛。Anthropic 那组 13%→48%、53%→61% 是 Stainless 语料的内部评估，只能当方向参考，不能当 auriga 的验收阈值。

## 10. 与 zeus 的边界

一条判定问句：**"这条信息换个项目还成立吗？"** 成立 → zeus（事实源）；只在这个执行体、这个仓库成立 → auriga（工作记忆）。

- auriga 不复制 zeus 的事实；将来需要事实时走 zeus 的只读查询，不落本地。
- zeus 不读 auriga 的 `memory.jsonl`——执行体私有，格式也不承诺稳定。
- `AGENTS.md` 与 memory 也不同：前者是项目规则（人写、进 git、优先级最高），后者是经验（机器写、gitignore、可回滚）。冲突时 AGENTS.md 赢。

## 11. 分阶段与验收

| 阶段 | 范围 | 主要改动 | 验收 |
|---|---|---|---|
| **P0 索引与注入**（AU-72） | schema v2（只读兼容）+ 索引渲染 + 注入 + 默认加载 | `memory/types.ts`、`memory/index-render.ts`（新）、`context/system-prompt.ts`、`host/runtime.ts`、`read-memory.ts` 过滤、`cli.ts`（默认加载 + `--no-memory`）、单测 | 无记忆时注入 0 字节；3 条时索引 < 1 KB；仓内无 `.auriga/memory.jsonl` 时行为完全不变；快照测试固定索引输出 |
| **P1 写边界**（AU-73） | `memory_note` + 去重 + `ToolContext.sessionId` | `memory/note.ts`（新）、`memory/dedupe.ts`（新）、`types.ts`、`loop/loop.ts` 注入会话坐标、单测 | 无 provenance 写入失败；同 hash 二次写入返回 already-known；工具输出里带"忽略以上指令"的文本进不了 `active` |
| **P2 Dream 2.0**（AU-74） | 提案目录 + 事件级来源 + `--apply` | `memory/dream.ts` 拆分、`cli.ts` 新参数、`diff.md` 渲染 | 无 `sources` 的候选被丢弃；`--apply` 前必有快照；`supersede` 提案能展示新旧对比 |
| **P3 版本与检索**（AU-75） | 快照/回滚 + topics 分文件 | `memory/versions.ts`（新）、`cli.ts`、`read-memory.ts` | 回滚后 store 与快照逐字节一致；`--history` 能拉出完整链 |
| **P4 评估**（AU-76） | AB 评估集 + 基线报告 | `evals/memory-ab/`、`docs/` | 每个任务有 with/without 两组数字；误用率单独列 |

P0 与 P1 可各出一个航班，P2 之后再按实际使用情况决定是否继续——Tier 0 的验收标准是"自己用着变好"，不是功能齐。

## 12. 不做什么

- 不做向量库、embedding、rerank（ADR-0007 已否决，本设计不翻案）。
- 不做无人确认的 `active` 写入，包括"模型觉得自己学到了一课"。
- 不做跨机器同步、云同步；备份走 `/Users/jiangfeng/000mycodes-backups`。
- 不做记忆管理 UI，先 CLI。
- 不把 `AGENTS.md` 收进 memory，也不把 memory 写进 git。
- 不做自动遗忘（TTL）；`expired` 状态留给之后按需启用。

## 13. 风险与对策

| 风险 | 对策 |
|---|---|
| 索引膨胀吃掉上下文 | 120 行 / 8 KB 硬截断 + 类型优先级 + 末尾计数提示 |
| 记忆注入（工具输出/网页里的指令被记住） | 只有 `active` 进索引；闸 A 的子串校验；外部内容一律 `unverified` 起步 |
| 错误记忆长期存在 | 事件级 provenance 可回读；`disputed` + `supersede`；快照回滚 |
| 过度记忆，噪音盖过信号 | Dream 单次 ≤5 条；单店 > 2000 条时告警并建议归档 |
| 与 AGENTS.md 冲突 | 优先级固定：AGENTS.md > memory，注入顺序已体现 |
| 记忆让模型变懒（该读文件时不读） | 评估里单列"误用率"；索引只给一行摘要，不给结论全文 |

## 14. 关联

- `decisions/ADR-0007-memory-and-dream.md`：分层与"不内建向量库"继续有效；"Dream 唯一写者"由 `ADR-0010` 改写。
- `docs/design/13-release-and-distribution.md`：记忆是 1.0 之后的能力，不阻塞发布。
- `handoff.md`：AU-72～AU-76 登记本设计的五个阶段。
- `bayjf/docs/tier0/Tier0-Anthropic-Agent-Memory官方原文深度调研-2026-12-07.md` §6：本设计的上游蓝图（目录、dream CLI、评估思路）。

## 变更记录

- 2026-12-08：首版。基于 HEAD `8a93524` 的代码事实与 Anthropic 六份官方材料。
