# 2026-12-27 LSP 真实模型 A/B（补齐 AU-86 遗留证据）

AU-86 落地了编辑后 LSP diagnostics，但此前本机没有 `typescript-language-server`，只有假 LSP server 测试与构建冒烟。本轮在临时目录安装真实 server，并在专用测试仓 `git-e2e-test` 上做了两个小任务的真实模型 A/B。

## 1. 环境与夹具

- 临时依赖：`/tmp/auriga-lsp-20261227` 安装 `typescript-language-server@6.1.0` + `typescript@5.9.3`（不写入 auriga 依赖，不提交）。
- 直接模型配置：`~/.auriga/model.agnes-cn.json`（`agnes-3.0-flash`，`https://api.agnes-ai.cn/v1`，未记录密钥）。
- 夹具：`/Users/jiangfeng/000mycodes/git-e2e-test/lsp-ab/`（临时目录，跑完已删除，测试仓 git status 干净）。每个夹具含 `tsconfig.json`（strict、noEmit）与一个含类型错误的 `src/*.ts`，并软链 `node_modules` 到临时安装目录让 language server 找到 TypeScript。
- 运行参数：`-p --model-config ... -C <夹具> --danger-level 1 --max-turns 10`，带 `--lsp` 或不带；D1 允许 `read_file`/`edit_file`，不放开 shell。
- 外部判分：每轮结束后用 `tsc -p <夹具>/tsconfig.json --noEmit` 检查退出码，同时直接查看文件内容确认没有用 `as`/`any`/非空断言绕过。

初始踩坑：`typescript@latest` 当时解析到 7.1.2，没有 `tsserver.js`，language server 初始化报 `The TypeScript of the workspace (TypeScript 7.1.2 ...) provides no tsserver.js`；换成 `typescript@5.9.3` 后正常。正式使用时需保证 workspace 内的 TypeScript 版本带 `tsserver.js`（5.x）。

## 2. 两个任务

1. **task1 / `src/rounding.ts`**：`scaleRect` 中 `factor.toFixed(2)` 返回 string，`Rect.height` 要求 number。目标：修复类型错误，返回按 factor 缩放的数值宽高，不改导出接口、不用 cast/any。
2. **task2 / `src/inventory.ts`**：`firstItem` 返回类型声明为 `Item`，但 `items.find(...)` 返回 `Item | undefined`。目标：修复类型错误，使其返回首个 `qty > 0` 的 item 或 `undefined`，不用非空断言/any。

## 3. 结果

| 任务 | 配置 | tsc --noEmit | turns | model_call | 工具调用 | total tokens | diagnostics 事件 |
|---|---|---|---:|---:|---|---:|---|
| task1 | 无 LSP | exit 0 | 3 | 3 | `read_file` → `edit_file` | 41,189 | 0 |
| task1 | `--lsp` | exit 0 | 3 | 3 | `read_file` → `edit_file` | 41,337 | 1（`src/rounding.ts`, server `typescript`, total 0, 无 error） |
| task2 | 无 LSP | exit 0 | 3 | 3 | `read_file` → `edit_file` | 41,239 | 0 |
| task2 | `--lsp` | exit 0 | 3 | 3 | `read_file` → `edit_file` | 41,220 | 1（`src/inventory.ts`, server `typescript`, total 0, 无 error） |
| **合计** | 无 LSP | 2/2 | **6** | 6 | 2 次读 + 2 次编辑 | **82,428** | 0 |
| **合计** | `--lsp` | 2/2 | **6** | 6 | 2 次读 + 2 次编辑 | **82,557**（+129，+0.16%） | 2 |

两侧四个运行都是 `reason=completed`，模型均在首轮编辑就改对，因此本轮真实 LSP 返回的是空诊断（`total: 0`），没有观测到“模型写错 → LSP 报错 → 修复”的非空诊断轨迹；该路径仍由 AU-86 的假 LSP server 子进程测试覆盖。

## 4. 结论与限制

- **真实 `typescript-language-server` 端到端链路已跑通**：initialize/初始化握手、`didChange`、`publishDiagnostics`、`diagnostics` 事件回喂在真实模型运行中均发生，无 `error`/`timedOut`；两个任务本身均正确。
- **样本小**：2 个任务 × 每侧 1 次、均为简单的单文件类型修复且首次编辑即正确；没有观察到 LSP 对正确率/turns 的收益，也不能宣称无收益。token 差异在自然波动范围内（+0.16%）。
- **运维注意**：`typescript-language-server@6.1.0` 需要工作区内有带 `tsserver.js` 的 TypeScript（本轮用 5.9.3；7.1.2 无该文件会初始化失败）。临时安装在 `/tmp`，未改仓库 `package.json`/lock。
- 证据日志：`.auriga/lsp-ab-20261227/{task1,task2}-{nolsp,lsp}.{jsonl,out,err}`（gitignore，不提交）；测试仓夹具已清理。

## 5. 后续建议

1. 若要评估 LSP 对模型能力的真实收益，需更有区分度的任务（例如模型容易写错类型的多文件改动）并多次采样。
2. 可将 `typescript-language-server` + `typescript@5.x` 作为本地开发/评测可选工具文档化，避免下次再踩 TS 7 无 `tsserver.js` 的坑。