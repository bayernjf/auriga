# auriga

自有 Harness 产品（Auriga）：通用 agent harness / 执行引擎。

## 定位

- 大模型 + 工具调用循环 + 终端 / 文件系统 / 浏览器执行的执行引擎（对标 Claude Code / Codex / OpenCode / 豆包 CLI）。
- 分类 Tier 0（自研）。
- 具体定位（HR-02）与技术栈起点（HR-04）待定，讨论底稿：
  `bayjf/docs/tier0/Tier0-自有Harness产品-讨论-2026-11-30.md`。

## 状态

- 版本 0.1.0；主线 M0–M6 已闭环，RSI 的 L4/L5 两层 + 插件系统 + MCP client + Skill + 沙箱分级 D0–D3 + 流式输出 + Dream 记忆 + 接入 Runtime 均已落地。
- 验证：`npm run typecheck`、`npm test`（41 文件 / 245 项）、`npm run build` 全绿。
- 当前定位：通用终端 coding agent harness；长期目标为可审计的自优化闭环（严格 RSI 的 eval 与回滚门槛已具备；eval 判分器已升级为行为断言，当前主线是用例体量与歧义度扩充，见 handoff §迭代路线图 P0）。
- 详细进度与待办见 [`handoff.md`](./handoff.md)；讨论底稿见 `bayjf/docs/tier0/Tier0-自有Harness产品-讨论-2026-11-30.md`。

## 开发

```bash
npm run typecheck
npm test
npm run build
```

## 模型配置

解析顺序：`MODEL_HUB_URL` + `MODEL_HUB_TOKEN` → `MODEL_HUB_BASE_URL` + `MODEL_HUB_API_KEY` + `MODEL_NAME` → `--model-config` → `~/.auriga/model.json` → mock（`-p` 模式拒绝隐式 mock，演示需显式 `--mock`）。

本地默认走 model-hub：`~/.auriga/model.json` 为 hub 形态（`hubUrl=http://127.0.0.1:8791`，`model:"code"`），当前 alias `code` 投影到 Ark Plan 的 `ark-code-latest`，`evolving` 为 `doubao-seed-evolving`（fallback）。
