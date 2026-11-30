# M6 自优化闭环（第一次真闭环）

> 状态：**实施中**。M5 收口后进入 ADR-0008 的「分类 + 预算 + 回滚 + 闭环」阶段。
> RSI 纪律不变：本阶段完成前不对外宣称 RSI，只叫「可审计的自优化闭环」。

## 1. 目标

把 6 步闭环（跑任务 → 记 trace → 失败分类 → 改进候选 → eval A/B → 人审门 + 回滚）串成一条可运行、可审计的链路。trace（①②）已由 M1–M5 完成，本阶段补 ③④⑤⑥ 与四门槛的落地。

## 2. 拆解（按依赖顺序，每步独立验证提交）

| 步 | 内容 | 对应闭环 | 四门槛 |
|---|---|---|---|
| M6-1 | 失败分类器 `classifyFailure` | ③ | — |
| M6-2 | 改进提案 + 版本化存储（可回滚） | ④ | 回滚可执行 |
| M6-3 | 独立 eval 集 + A/B runner（三指标） | ⑤ | eval 独立 |
| M6-4 | 人审门（approved / rejected，rejected 回滚） | ⑥ | 审批有人 |
| M6-5 | 改进循环预算硬停（token/轮次/时间） | 全链路 | 预算有上限 |
| M6-6 | 端到端冒烟：失败 → 提案 → eval → 人审 → 沉淀/回滚 | 全链路 | 四门槛齐 |

## 3. 失败分类信号（M6-1）

分类器只吃事件日志（日志是唯一事实来源，可 replay），不依赖 registry。终止原因与日志信号映射：

| 信号 | 类别 |
|---|---|
| termination `completed` | `success` |
| termination `error` 且含 `tool not allowed` | `tool_missing` |
| termination `error`（模型调用失败） | `model_capability` |
| termination `loop_detected` | `model_capability` |
| termination `max_turns` 且存在 `finishReason==="length"` | `context_lost` |
| termination `max_turns`（无截断） | `model_capability` |
| 无 termination 事件 | `unknown` |

`permission` 与 `prompt_insufficient` 预留类别：当前无独立数据信号，留待注册表策略层与质量 eval 引入后启用。

## 4. 验收

- 每步 `npm run typecheck && npm test && npm run build` 全绿。
- M6-6 端到端冒烟：构造一次失败日志 → 分类 → 提案 → 假 eval 对比 → 人审（脚本注入 approved/rejected）→ 沉淀或回滚。
- 全程英文原子 commit，只提交 auriga 仓。

## 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-01 | 首版：拆解 M6-1~M6-6，定义失败分类信号映射 |
