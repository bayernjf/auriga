# auriga

自有 Harness 产品（Auriga）：通用 agent harness / 执行引擎。

## 定位

- 大模型 + 工具调用循环 + 终端 / 文件系统 / 浏览器执行的执行引擎（对标 Claude Code / Codex / OpenCode / 豆包 CLI）。
- 分类 Tier 0（自研）。
- 具体定位（HR-02）与技术栈起点（HR-04）待定，讨论底稿：
  `bayjf/docs/tier0/Tier0-自有Harness产品-讨论-2026-11-30.md`。

## 状态

- 已建仓（git init + 骨架 + 惯例），M1 未开工。

## 开发

```bash
npm run typecheck
npm test
npm run build
```

## 模型配置

解析顺序：`MODEL_HUB_URL` + `MODEL_HUB_TOKEN` → `MODEL_HUB_BASE_URL` + `MODEL_HUB_API_KEY` + `MODEL_NAME` → `--model-config` → `~/.auriga/model.json` → mock（`-p` 模式拒绝隐式 mock，演示需显式 `--mock`）。

本地默认走 model-hub：`~/.auriga/model.json` 为 hub 形态（`hubUrl=http://127.0.0.1:8791`，`model:"code"`），当前 alias `code` 投影到 Ark Plan 的 `ark-code-latest`，`evolving` 为 `doubao-seed-evolving`（fallback）。
