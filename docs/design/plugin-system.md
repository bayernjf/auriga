# auriga 插件系统设计（Plugin System）

> 状态：**v0.1**。本文是 ADR-0005「插件化边界」的实现细则：薄内核 + 贡献点注册表的具体机制。
> 原则：**loop 内核一等公民，插件只"贡献"不改内核**；契约统一 **JSON Schema**（与 MCP 同构，ADR-0006）。

## 1. 分层总览（三层）

| 层 | 形态 | 阶段 | 隔离 |
|---|---|---|---|
| ① 进程内插件 | TS 模块，实现 `Plugin`，向宿主贡献扩展点 | M1 起 | 信任区内 |
| ② MCP 外部总线 | 外部工具/插件走 MCP server 子进程 | M2+ | 进程隔离 |
| ③ Skill 文件系统包 | `SKILL.md + 指令 + 脚本 + 资源`，渐进披露 | M2+ | 按需加载 |

关键：**三层共用同一个 `Tool` 抽象**（`inputSchema` 是 JSON Schema），进程内工具与 MCP 工具同构，未来切换注册来源不改内核。

## 2. 核心接口

```ts
// 插件入口：只声明贡献，不碰内核
interface Plugin {
  name: string;
  version: string;
  register(host: PluginHost): void;
}

// 宿主：收集贡献，装配进 registry（五类扩展点 = 五个注册方法）
interface PluginHost {
  registerTool(tool: Tool): void;        // M1 落地
  registerHook(hook: Hook): void;        // M1 落地
  // M2 起扩：registerModelAdapter / registerContextAssembler / registerStore
}

// 生命周期钩子（ADR-0005：run 前/后、每轮前/后）
interface Hook {
  name: string;
  beforeRun?(ctx: RunContext): Promise<void>;
  afterRun?(ctx: RunContext, term: Termination): Promise<void>;
  beforeTurn?(ctx: TurnContext): Promise<void>;
  afterTurn?(ctx: TurnContext): Promise<void>;
}
```

`Tool` 定义见 [`agent-loop.md`](./agent-loop.md)（`name / description / inputSchema / execute`）。

## 3. 贡献点模式与生命周期

```
发现/加载 → register(host)（声明贡献） → 内核装配（收集贡献建 registry） → 运行
              ↑ 插件抛错 = 隔离该插件，不影响内核启动（fail-closed）
```

内置 `read_file / write_file / run_shell` 本身也是"内置插件"，走同一 `registerTool` 接口——不搞两套机制。

## 4. 加载与发现

- **M1**：静态 `import` 内置插件（3 工具 + 基础 Hook）。
- **M2+**：动态 `import()` + 文件系统扫描 / npm 包发现（对齐 OpenCode / Claude Code 插件加载）。加载顺序、版本冲突、重复注册在 M2 再细化。

## 5. 安全边界

| 来源 | 信任级别 | 处理 |
|---|---|---|
| 内置插件 | 信任 | 进程内直接跑 |
| 本地/第三方插件 | 半信任 | 白名单 fail-closed；插件 register 抛错隔离 |
| 外部工具（MCP） | 不可信 | 子进程隔离，越界零调用 |

M1 只有进程内 + 白名单；M4 上权限分级 D0-D3 + 沙箱（`architecture.md` §2.7）。

## 6. 与 RSI 的关系

插件机制 = RSI 五层改进对象的**第 3 层「改工具」**。沉淀一个 Skill 的落地动作就是"生成一个新 `Tool` 注册进 `PluginHost`"。因此这套接口 M1 定好，RSI 闭环到 M5 时能直接往 `registerTool()` 写产出。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-30 | v0.1 首版：三层分层 + Plugin/PluginHost/Hook 接口 + 贡献点生命周期 + 加载发现 + 安全边界 + RSI 关系 |
