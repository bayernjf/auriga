# auriga 参考研究：采纳借鉴点与 license 归属（2026-11-30）

> 本文件随代码走（`auriga/docs/references/`），记录"从哪些开源 harness 借鉴了什么设计，以及 license 义务"。
> 原则：**from scratch 全自研，参考设计、不 fork、不逐行搬运代码**（HR-04）。通用底层库（PTY/ANSI、模型 SDK、tree-sitter 等）正常依赖，单独列 license。

## 采纳借鉴点（设计思想，非代码复制）

| 借鉴点 | 来源 | 落地阶段 | 说明 |
|---|---|---|---|
| MAX_TURNS 硬上限 + 可配置 | Gemini CLI（`client.ts` `MAX_TURNS=100`） | M1 | 已固化 ADR-0003（auriga 取 50） |
| 重复内容检测器（loopDetector） | Gemini CLI | M1 补充 | 防"每轮不同但永不收敛"；建议并入 ADR-0003 护栏 |
| 串行 tool call + 协议预留并行 | pi（内层多 tool call）、Aider（串行） | M1 | 已固化 ADR-0002 |
| 工具输出截断留头尾 | Gemini CLI 快照 / 通用实践 | M1 | 已固化 ADR-0004 |
| repo map（tree-sitter 符号按相关性排序作上下文前缀） | Aider（`repomap.py`） | M2 | 上下文装配层，替换点与 ADR-0001 一致 |
| 编辑 → 自动 lint/test → 反思修复 | Aider（`base_coder.py` reflected_message） | M2 | 对应 M2 验收"给自己加功能跑通 test" |
| append-only evidence / effect ledger | Agnes Harness（`core-effects`/`core-ledger`） | M3 | 证据模型设计参考 |
| 沙箱策略一等公民 | Codex（`codex_thread.sandbox_policy`） | M4 | 权限分级设计参考 |
| 上下文压缩放装配层、不动 loop | Gemini CLI / Codex / Aider | M3+ | 与 ADR-0001"全量回喂 → 未来压缩"一致 |
| 截断 tool call 直接 fail | Pi（`agent-loop.ts` `stopReason==="length"`） | M2 | 模型输出截断时 fail 全部 tool call、不执行，防参数不完整 |
| steering/follow-up 消息队列 | Pi（`getSteeringMessages`/`getFollowUpMessages`）、DSH（inbox next-turn/next-step） | M2 | 交互式中途追加/转向 |
| effect sandwich（intent/settled 成对） | Agnes（`core-effects/src/effects/effect.ts`） | M3 | ToolResult 预留 effectId + 未完成副作用检测 |
| session-log 驱动 loop | DSH（`packages/core/agent-loop/src/agent.ts`） | M3 | 事件日志是唯一事实来源，loop 是无状态 driver |
| 压缩 rotation（parent→child session） | Hermes（`hermes_state_mutation_compress.py`） | M3+ | 事务内原子压缩 + 会话恢复 |
| tool schema 一次转换、注册后不可变 | OpenCode（`packages/core/src/tool.ts`） | M2 | 工具定义注册时固化，避免运行期漂移 |

**明确不采纳**：DeepSeek Harness 的"agent loop 本身插件化"——灵活但复杂度失控，auriga 保持 loop 为内核一等公民；Codex 的多 agent 树——多 agent 是 zeus/agent-ops 职责（A2A 不做）；OpenCode 的 Effect 框架——函数式 effect 系统过重，auriga 用薄接口 + 显式依赖注入。

## 依赖与 license 归属（预期，未锁定版本）

| 库 | license | 用途 | 备注 |
|---|---|---|---|
| 模型 SDK（待定：如 OpenAI/Anthropic/豆包 SDK） | 各 SDK 协议 | LLM 调用 | 选型时核对，禁 GPL/AGPL 传染 |
| node-pty（或等价） | MIT | PTY 终端 | 终端交互底层 |
| ansi-parser / strip-ansi 系 | MIT | ANSI 流式解析 | 流式输出 |
| tree-sitter（M2） | MIT | repo map 符号抽取 | 放 M2 |

> 参考仓自身 license（仅记录，不搬运代码）：pi=MIT、opencode=MIT、deepseek-harness=MIT、hermes-agent=MIT、gemini-cli=Apache-2.0、aider=Apache-2.0、openclaw=MIT、codex=Apache-2.0、agnes-harness=Apache-2.0（另有 NOTICE 第三方例外）。见 bayjf `docs/tier0/Tier0-auriga-参考项目清单-2026-11-30.md`。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-30 | 首版：采纳借鉴点 + 预期依赖 license 归属 |
| 2026-12-01 | 收口：补 Pi 截断 fail / steering、Agnes effect sandwich、DSH session-log 驱动、Hermes compression rotation、OpenCode tool schema 不可变 + provider 懒加载 |
